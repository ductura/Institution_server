// PROC-KT-SRV kontrolne-tocke-uvoz-verzije: work.milestone-versions.* on a real server with the
// real readers over a scripted transaction: the answers, the order of the checks before the
// database and the closed refusals, the negative cases of the order (another's work, a version
// the teacher was not sent, a wrong milestone, a file too large) included. The database itself
// is db/main/tests/326-milestone-version.sql and milestone-versions.pg.integration.test.ts. Every
// value is invented.
import { createHash } from "node:crypto";

import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createMilestoneVersionRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const AT = new Date("2026-12-08T20:21:37.512Z");
const MILESTONE = "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e";
const V1 = "6e2f3a4b-5c6d-4e7f-8a81-92ab3c4d5e6f";
const V2 = "7f3a4b5c-6d7e-4f80-9b92-a3bc4d5e6f70";
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const ODT_MIMETYPE = "application/vnd.oasis.opendocument.text";

function docx(text: string): string {
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(
        `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
      "_rels/.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(
        `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    }),
  ).toString("base64");
}

/** An ODT whose meta names an invented author: it must never reach the database. */
function odt(text: string): string {
  const ns =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/"';
  return Buffer.from(
    zipSync(
      {
        mimetype: [strToU8(ODT_MIMETYPE), { level: 0 }],
        "content.xml": strToU8(
          `${HEAD}<office:document-content ${ns} office:version="1.3"><office:body><office:text><text:p>${text}</text:p></office:text></office:body></office:document-content>`,
        ),
        "meta.xml": strToU8(
          `${HEAD}<office:document-meta ${ns}><office:meta><dc:creator>Izmisljena Autorica</dc:creator></office:meta></office:document-meta>`,
        ),
        "META-INF/manifest.xml": strToU8(
          `${HEAD}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${ODT_MIMETYPE}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
        ),
      },
      { level: 6 },
    ),
  ).toString("base64");
}

const doc = (text: string) =>
  `{"nodes":[{"children":[{"marks":[],"text":"${text}","type":"text"}],"id":"0a1b2c3d-4e5f-4a6b-8c7d-8e9fa0b1c2d3","type":"paragraph"}],"schemaVersion":2,"sources":[]}`;

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
let server: Running;

beforeEach(async () => {
  query.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createMilestoneVersionRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
});
afterEach(() => server.close());

const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
const refused = (code: string) => Object.assign(new Error("refused"), { code });
const work = () => `http://127.0.0.1:${server.port}/api/v1/works/izmisljeni-rad`;
const versions = (milestone = MILESTONE) => `${work()}/milestones/${milestone}/versions`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookie, ...headers },
    body,
  });
const get = (url: string, headers: Record<string, string> = cookie) => fetch(url, { headers });
const sqlOf = (call: number) => String(query.mock.calls[call]![0]);
const paramsOf = (call: number) => query.mock.calls[call]![1]!;
const errorOf = async (response: Response) => ((await response.json()) as { code: string }).code;

it("reads a DOCX, keeps only its content against the milestone and answers an import preview", async () => {
  query
    .mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]))
    .mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: AT }]));
  const file = docx("Izmisljena prva verzija.");
  const response = await post(
    versions(MILESTONE.toUpperCase()),
    JSON.stringify({ fileBase64: file }),
  );
  expect(response.status).toBe(201);
  const preview = (await response.json()) as Record<string, unknown>;
  expect(preview).toMatchObject({
    milestoneId: MILESTONE,
    source: "import",
    evidenceKind: "imported",
    fileFormat: "docx",
    rawByteLength: Buffer.from(file, "base64").length,
    content: { schemaVersion: 2, nodes: [{ children: [{ text: "Izmisljena prva verzija." }] }] },
    expiresAt: "2026-12-08T21:21:37.512Z",
  });
  // The import gate decides only that the caller owns the work; "Dopušten uvoz" off does not refuse.
  expect(sqlOf(0)).toContain("collaboration.import_gate");
  expect(sqlOf(1)).toContain("collaboration.prepare_milestone_version");
  const [documentId, milestoneId, versionId, format, length, content, sha] = paramsOf(1);
  expect([documentId, milestoneId, versionId, format, length]).toEqual([
    "izmisljeni-rad",
    MILESTONE,
    preview.versionId,
    "docx",
    preview.rawByteLength,
  ]);
  expect(sha).toBe(createHash("sha256").update(String(content)).digest("hex"));
  expect(sha).toBe(preview.contentSha256);
  expect(JSON.parse(String(content))).toEqual(preview.content);
});

it("reads an ODT and never passes its author or a file name to the database", async () => {
  query
    .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
    .mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: AT }]));
  const response = await post(
    versions(),
    JSON.stringify({ fileBase64: odt("Izmisljeni odlomak.") }),
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ fileFormat: "odt" });
  const sent = JSON.stringify(query.mock.calls);
  expect(sent).not.toContain("Izmisljena Autorica");
  expect(sent).not.toMatch(/\.odt|fileName/u);
});

it("ARH-S9b: the same request key keeps the same version again, and its facts are no failure", async () => {
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  const file = docx("Izmisljena prva verzija.");
  const failures = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let prepares = 0;
  query.mockImplementation((sql) => {
    const text = String(sql);
    if (text.includes("import_gate")) return Promise.resolve(rows([{ outcome: "allowed" }]));
    if (text.includes("prepare_milestone_version")) {
      prepares += 1;
      return Promise.resolve(
        rows([{ outcome: "prepared", preparedAt: AT, replayed: prepares === 2 }]),
      );
    }
    if (text.includes("file_facts_enabled")) return Promise.resolve(rows([{ enabled: true }]));
    // The facts of this version are already there.
    return Promise.reject(refused("ZD409"));
  });
  const send = async (requestKey?: string) => {
    const response = await post(versions(), JSON.stringify({ fileBase64: file, requestKey }));
    expect(response.status).toBe(201);
    return (await response.json()) as { versionId: string };
  };
  try {
    const first = await send(KEY);
    // For a new version a conflict of its facts is reported, never answered.
    expect(failures).toHaveBeenCalledTimes(1);
    expect(await send(KEY.toLowerCase())).toEqual(first);
    expect(failures).toHaveBeenCalledTimes(1);
    const kept = query.mock.calls.filter(([sql]) => String(sql).includes("prepare_milestone"));
    expect(kept[0]![0]).toContain("collaboration.prepare_milestone_version_once($1");
    // Id, content and hash: the database compares them with the stored row.
    expect(kept[1]![1]).toEqual(kept[0]![1]);
    expect((await send("0f0f0f0f-0000-4000-8000-0000000000ac")).versionId).not.toBe(
      first.versionId,
    );
    expect((await send()).versionId).not.toBe(first.versionId);
  } finally {
    failures.mockRestore();
  }
});

it("ARH-S9b: another file under a used key is 422, a malformed key stops before the database", async () => {
  const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
  query
    .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
    .mockRejectedValueOnce(refused("ZD409"));
  const other = await post(versions(), JSON.stringify({ fileBase64: docx("x"), requestKey }));
  expect(other.status).toBe(422);
  query.mockClear();
  const malformed = await post(
    versions(),
    JSON.stringify({ fileBase64: docx("x"), requestKey: "nije-uuid" }),
  );
  expect(malformed.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("refuses a file name in the body, before the database (the route never reads one)", async () => {
  const response = await post(
    versions(),
    JSON.stringify({ fileBase64: docx("x"), fileName: "Seminar.docx" }),
  );
  expect(response.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("another's work, a teacher or a missing work: 404 before any read of the file", async () => {
  query.mockRejectedValueOnce(refused("ZD403"));
  const response = await post(versions(), JSON.stringify({ fileBase64: docx("x") }));
  expect(response.status).toBe(404);
  expect(await errorOf(response)).toBe("not_found");
  expect(query).toHaveBeenCalledTimes(1);
});

it("a milestone of another assignment is the same 404 as a missing work", async () => {
  query
    .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
    .mockRejectedValueOnce(refused("ZD403"));
  const response = await post(versions(), JSON.stringify({ fileBase64: docx("x") }));
  expect(response.status).toBe(404);
  expect(await errorOf(response)).toBe("not_found");
});

it("a malformed milestone id is 404 without the database", async () => {
  const response = await post(versions("nije-etapa"), JSON.stringify({ fileBase64: docx("x") }));
  expect(response.status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

it("a file above 2 MiB is 413 and nothing is stored", async () => {
  const big = Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64");
  const response = await post(versions(), JSON.stringify({ fileBase64: big }));
  expect(response.status).toBe(413);
  expect(await errorOf(response)).toBe("body_too_large");
  expect(query).not.toHaveBeenCalled();
});

it("a PDF or a broken file is 422 invalid_document and nothing is stored", async () => {
  query.mockResolvedValue(rows([{ outcome: "allowed" }]));
  for (const file of [
    Buffer.from("%PDF-1.7\nizmisljeno").toString("base64"),
    Buffer.from("nije dokument").toString("base64"),
  ]) {
    const response = await post(versions(), JSON.stringify({ fileBase64: file }));
    expect(response.status).toBe(422);
    expect(await errorOf(response)).toBe("invalid_document");
  }
  expect(query.mock.calls.every(([sql]) => String(sql).includes("import_gate"))).toBe(true);
});

it("a submitted work is 403 import_not_allowed", async () => {
  query
    .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
    .mockResolvedValueOnce(rows([{ outcome: "not_allowed", preparedAt: null }]));
  const response = await post(versions(), JSON.stringify({ fileBase64: docx("x") }));
  expect(response.status).toBe(403);
  expect(await errorOf(response)).toBe("import_not_allowed");
});

it("confirms a reviewed version and answers the whole minute; every rejection is the import's code", async () => {
  const confirm = (hash = "4f".repeat(32)) =>
    post(`${versions()}/${V1}/confirm`, JSON.stringify({ contentSha256: hash }));
  query.mockResolvedValueOnce(rows([{ outcome: "confirmed", confirmedAt: AT }]));
  const confirmed = await confirm();
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toEqual({
    versionId: V1,
    confirmedMinute: "2026-12-08T20:21:00.000Z",
  });
  expect(paramsOf(0)).toEqual(["izmisljeni-rad", MILESTONE, V1, "4f".repeat(32)]);
  for (const [outcome, status, code] of [
    ["NOT_FOUND", 404, "import_not_found"],
    ["MANIFEST_MISMATCH", 409, "import_manifest_mismatch"],
    ["EXPIRED", 410, "import_expired"],
    ["IMPORT_NOT_ALLOWED", 403, "import_not_allowed"],
  ] as const) {
    query.mockResolvedValueOnce(rows([{ outcome, confirmedAt: null }]));
    const response = await confirm();
    expect(response.status).toBe(status);
    expect(await errorOf(response)).toBe(code);
  }
  query.mockReset();
  expect((await confirm("4F".repeat(32))).status).toBe(422);
  const malformed = await post(
    `${versions()}/nije-verzija/confirm`,
    JSON.stringify({ contentSha256: "4f".repeat(32) }),
  );
  expect(malformed.status).toBe(404);
  expect(await errorOf(malformed)).toBe("import_not_found");
  expect(query).not.toHaveBeenCalled();
});

it("sends a confirmed version for review; anything else is 404 and the body is exactly {}", async () => {
  query.mockResolvedValueOnce(rows([{ outcome: "shared", sharedAt: AT }]));
  const shared = await post(`${versions()}/${V1}/share`, "{}");
  expect(shared.status).toBe(200);
  expect(await shared.json()).toEqual({ versionId: V1, sharedMinute: "2026-12-08T20:21:00.000Z" });
  query.mockResolvedValueOnce(rows([{ outcome: "NOT_FOUND", sharedAt: null }]));
  expect((await post(`${versions()}/${V1}/share`, "{}")).status).toBe(404);
  query.mockReset();
  expect((await post(`${versions()}/${V1}/share`, JSON.stringify({ versionId: V1 }))).status).toBe(
    422,
  );
  expect(query).not.toHaveBeenCalled();
});

it("lists versions as imports in whole minutes; a work the caller may not read is 404", async () => {
  query.mockResolvedValueOnce(
    rows([
      {
        versionId: V2,
        milestoneId: MILESTONE,
        fileFormat: "odt",
        rawByteLength: 3907,
        confirmedAt: AT,
        sharedAt: null,
      },
      {
        versionId: V1,
        milestoneId: MILESTONE,
        fileFormat: "docx",
        rawByteLength: 4821,
        confirmedAt: AT,
        sharedAt: AT,
      },
    ]),
  );
  const listed = await get(`${work()}/milestone-versions`);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({
    versions: [
      {
        versionId: V2,
        milestoneId: MILESTONE,
        source: "import",
        evidenceKind: "imported",
        fileFormat: "odt",
        rawByteLength: 3907,
        confirmedMinute: "2026-12-08T20:21:00.000Z",
        sharedMinute: null,
      },
      {
        versionId: V1,
        milestoneId: MILESTONE,
        source: "import",
        evidenceKind: "imported",
        fileFormat: "docx",
        rawByteLength: 4821,
        confirmedMinute: "2026-12-08T20:21:00.000Z",
        sharedMinute: "2026-12-08T20:21:00.000Z",
      },
    ],
  });
  query.mockRejectedValueOnce(refused("ZD403"));
  expect((await get(`${work()}/milestone-versions`)).status).toBe(404);
  query.mockResolvedValueOnce(rows([{ versionId: V1, milestoneId: MILESTONE, fileFormat: "pdf" }]));
  expect((await get(`${work()}/milestone-versions`)).status).toBe(503);
  expect((await get(`${work()}/milestone-versions`, {})).status).toBe(401);
});

it("compares two versions by blocks; a version the caller may not see is 404", async () => {
  const compare = (from: string, to: string) =>
    get(`${work()}/milestone-versions/compare?from=${from}&to=${to}`);
  query.mockResolvedValueOnce(
    rows([
      { versionId: V1, content: doc("Prva") },
      { versionId: V2, content: doc("Druga") },
    ]),
  );
  const diff = await compare(V1, V2);
  expect(diff.status).toBe(200);
  expect(await diff.json()).toEqual({
    from: V1,
    to: V2,
    blocks: [
      { kind: "paragraph", change: "removed", text: "Prva" },
      { kind: "paragraph", change: "added", text: "Druga" },
    ],
  });
  expect(paramsOf(0)).toEqual(["izmisljeni-rad", V1, V2]);
  // The teacher was sent only V1: the database returns only that row, the route answers 404.
  query.mockResolvedValueOnce(rows([{ versionId: V1, content: doc("Prva") }]));
  const unsent = await compare(V1, V2);
  expect(unsent.status).toBe(404);
  expect(await errorOf(unsent)).toBe("not_found");
  query.mockRejectedValueOnce(refused("ZD403"));
  expect((await compare(V1, V2)).status).toBe(404);
  query.mockReset();
  expect((await compare(V1, V1)).status).toBe(422);
  expect((await compare(V1, "nije-verzija")).status).toBe(422);
  expect((await get(`${work()}/milestone-versions/compare?from=${V1}`)).status).toBe(422);
  expect((await get(`${work()}/milestone-versions/compare?from=${V1}&to=${V2}`, {})).status).toBe(
    401,
  );
  expect(query).not.toHaveBeenCalled();
});
