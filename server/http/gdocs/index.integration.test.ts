// The gdocs routes (SRV-GDOCS) on a real server, beside the cloud import that
// shares their in-memory store: the switch, the consent that returns through
// cloud-imports.callback.get, the order of the checks, the export of a saved
// version as a Google document and the refusals. The provider is the fake of
// test-support/cloud-drive-fake; Drive's upload is a scripted fetch. All
// values are invented.
import { V5_RELEASE_BODY, V5_RELEASE_TOKENS } from "../../../test-support/v5-release/index.ts";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeCloudProvider,
  FAKE_ACCESS_TOKEN,
  FAKE_CODE,
  FAKE_SECRETS,
} from "../../../test-support/cloud-drive-fake/index.ts";
import {
  createImports,
  GDOCS_UPLOAD_URL,
  type ActorTransaction,
  type WithActor,
  type WorkExportFormatReader,
  type WorkExportReader,
} from "../../database/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  institutionImportSourcesOf,
  type CloudDriveFetch,
} from "../../external/cloud-drive/index.ts";
import { createCloudImportRoutes, createCloudSessionStore } from "../cloud-import/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import {
  createGdocsRoutes,
  createGdocsRoutesFor,
  createGdocsUpload,
  type GdocsUpload,
} from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const OTHER = "B".repeat(43);
const ENDED = "C".repeat(43);
/** A session of an institution without the Google source turned on. */
const OFF = "D".repeat(43);
const FILE_ID = "izmisljeniDokument0001";
const GOOGLE_DOC = "application/vnd.google-apps.document";
const BODY = JSON.stringify({
  schemaVersion: 1,
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      type: "paragraph",
      children: [{ type: "text", text: "Izmisljeni odlomak za Google Docs.", marks: [] }],
    },
  ],
});
const SAVED = "2026-11-21T09:00:00.000Z";
const ENV = {
  ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google-klijent",
  ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: FAKE_SECRETS.google,
};
const actors = {
  currentActor: async (token: string) =>
    token === ENDED
      ? { userId: null, institutionId: null }
      : { userId: `izmisljeni-${token[0]}`, institutionId: "izmisljena-ustanova" },
  currentActorWithInstitution: async (token: string) => ({
    ...(await actors.currentActor(token)),
    institutionSlug: token === OFF ? "izmisljena-ustanova-b" : "izmisljena-ustanova",
  }),
};
const sources = institutionImportSourcesOf(
  new Map([["izmisljena-ustanova", { google: true, microsoft: false }]]),
);

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
const read = vi.fn<WorkExportReader>();
const formatOf = vi.fn<Awaited<ReturnType<WorkExportFormatReader>>>();
const format = vi.fn<WorkExportFormatReader>();
const upload = vi.fn<GdocsUpload>();
let server: Running;
let secrets: number;

async function start(options: { enabled?: boolean; env?: Record<string, string> } = {}) {
  const fake = createFakeCloudProvider({ files: {} });
  const drive = createCloudDrive(cloudDriveConfigOf(options.env ?? ENV), fake.fetch);
  const store = createCloudSessionStore();
  secrets = 0;
  const secret = () => `izmisljena-tajna-${String(++secrets).padStart(4, "0")}`;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      ...createCloudImportRoutes({
        imports: createImports(withActor),
        actors,
        sources,
        drive,
        store,
        appOrigin: ORIGIN,
        secret,
      }),
      ...createGdocsRoutes({
        enabled: options.enabled ?? true,
        actors,
        sources,
        drive,
        store,
        read,
        format,
        upload,
        appOrigin: ORIGIN,
        secret,
      }),
    ],
  });
}

beforeEach(async () => {
  query.mockReset();
  read.mockReset();
  upload.mockReset();
  format.mockReset().mockResolvedValue(formatOf);
  formatOf.mockReset().mockResolvedValue({
    faculty: null,
    citationStyle: "fpzg",
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
    workCitationStyle: { id: null, family: null, confirmed: false },
  });
  read.mockResolvedValue({
    status: "found",
    revision: 3,
    kind: "saved",
    body: BODY,
    savedAt: SAVED,
  });
  upload.mockResolvedValue({
    ok: true,
    fileId: FILE_ID,
    documentUrl: `https://docs.google.com/document/d/${FILE_ID}/edit`,
  });
  await start();
});
afterEach(() => server.close());

const url = (path: string) => `http://127.0.0.1:${server.port}/api/v1${path}`;
const cookieOf = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });
const post = (path: string, body: unknown, token = TOKEN) =>
  fetch(url(path), {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookieOf(token) },
    body: JSON.stringify(body),
  });
const get = (path: string, token = TOKEN) =>
  fetch(url(path), { headers: cookieOf(token), redirect: "manual" });
const status = async (token = TOKEN) => (await get("/gdocs", token)).json();
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { code: string }).code,
];
const exportWork = (body: unknown = {}, token = TOKEN, id = "izmisljeni-rad") =>
  post(`/works/${id}/gdocs-export`, body, token);

/** The gdocs consent and the cloud import's callback; gives the callback's answer. */
async function connect(token = TOKEN) {
  const started = await post("/gdocs/connect", { returnPath: "/rad/izmisljeni-rad" }, token);
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const consent = new URL(authorizationUrl);
  const back = await get(
    `/cloud-imports/google/callback?code=${FAKE_CODE}&state=${consent.searchParams.get("state")}`,
    token,
  );
  return { consent, back };
}

it("connects once through the cloud import's callback and exports a version as a Google document", async () => {
  expect(await status()).toEqual({ enabled: true, connected: false });
  const { consent, back } = await connect();
  expect(consent.searchParams.get("redirect_uri")).toBe(
    `${ORIGIN}/api/v1/cloud-imports/google/callback`,
  );
  expect(consent.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
  expect(back.status).toBe(303);
  expect(back.headers.get("location")).toBe("/rad/izmisljeni-rad?cloudImport=connected");
  expect(await status()).toEqual({ enabled: true, connected: true });
  // The connection is the session's, not another's.
  expect(await status(OTHER)).toEqual({ enabled: true, connected: false });

  const response = await exportWork({ versionId: "3" });
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({
    fileId: FILE_ID,
    documentUrl: `https://docs.google.com/document/d/${FILE_ID}/edit`,
    revision: 3,
  });
  expect(text).not.toContain(FAKE_ACCESS_TOKEN);
  expect(read).toHaveBeenCalledWith(TOKEN, "izmisljeni-rad", 3);
  const [accessToken, name, docx] = upload.mock.calls[0]!;
  expect(accessToken).toBe(FAKE_ACCESS_TOKEN);
  expect(name).toBe("Ductura (v3)");
  expect([...docx.slice(0, 2)]).toEqual([0x50, 0x4b]);
});

it("exports the newest saved version for {}", async () => {
  await connect();
  read.mockResolvedValue({
    status: "found",
    revision: 7,
    kind: "submitted",
    body: BODY,
    savedAt: SAVED,
  });
  const response = await exportWork({});
  expect(response.status).toBe(200);
  expect(read).toHaveBeenCalledWith(TOKEN, "izmisljeni-rad", null);
  expect(((await response.json()) as { revision: number }).revision).toBe(7);
});

it("prints the citations in the style of the submission the export follows, as Word does", async () => {
  const { cases } = JSON.parse(
    readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
  ) as { cases: { document: { schemaVersion: number } }[] };
  const { document } = cases.find((item) => item.document.schemaVersion === 4)!;
  await connect();
  read.mockResolvedValue({
    status: "found",
    revision: 3,
    kind: "submitted",
    body: JSON.stringify(document),
    savedAt: SAVED,
  });
  formatOf.mockResolvedValue({
    faculty: null,
    citationStyle: "ieee",
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
    workCitationStyle: { id: null, family: null, confirmed: false },
  });
  expect((await exportWork({ versionId: "3" })).status).toBe(200);
  expect(format).toHaveBeenCalledWith(TOKEN, "izmisljeni-rad", 3);
  expect(format.mock.invocationCallOrder[0]!).toBeLessThan(read.mock.invocationCallOrder[0]!);
  expect(formatOf).toHaveBeenCalledWith("submitted");
  expect(Buffer.from(upload.mock.calls[0]![2]).toString("utf8")).toContain("[1]");

  // FAK-4-SRV: the faculty's spec writes the literature of the Google document too.
  const sent = () => Buffer.from(upload.mock.calls.at(-1)![2]).toString("utf8");
  const spec = async (citationSpec?: string) => {
    formatOf.mockResolvedValue({
      faculty: null,
      citationStyle: "apa",
      workCitationStyle: { id: citationSpec ?? null, family: "apa", confirmed: true },
      fields: { title: "Demo", mentor: null },
      ...(citationSpec && { citationSpec }),
      printVersion: 1,
    });
    expect((await exportWork()).status).toBe(200);
    return sent()
      .split(/<[^>]*>/u)
      .join("");
  };
  expect(await spec("hr:efos")).not.toBe(await spec());
  upload.mockClear();

  // Another submission meanwhile, or one without its style: nothing leaves.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  formatOf.mockRejectedValue(new Error("work export rules: another submission meanwhile"));
  expect(await problem(await exportWork())).toEqual([503, "unavailable"]);
  expect(upload).not.toHaveBeenCalled();
  quiet.mockRestore();
});

it("gives the Google document the page of the faculty, as Word has it", async () => {
  await connect();
  const page = async () => {
    expect((await exportWork({ versionId: "3" })).status).toBe(200);
    return Buffer.from(upload.mock.calls.at(-1)![2]).toString("utf8");
  };
  const plain = await page();
  type Faculty = NonNullable<Awaited<ReturnType<typeof formatOf>>["faculty"]>;
  const rule = (name: string, value: Faculty["rules"][number]["value"]) =>
    ({
      ruleId: `demo-profil--${name}`,
      label: name,
      category: "format",
      value,
      status: "verified",
    }) as Faculty["rules"][number];
  const shaped = {
    faculty: {
      profileId: "demo-profil",
      packageVersion: "1",
      font: "Arial",
      size: 11,
      spacing: 1.5,
      citationStyle: null,
      titlePageTemplateId: null,
      declarationId: null,
      tableLines: "grid" as const,
      tableWhole: null,
      rules: [
        rule("margins", { top: 2.5, right: 2, bottom: 2.5, left: 3.5 }),
        rule("page-numbers", true),
        rule("justify", true),
      ],
    },
    citationStyle: "fpzg" as const,
    workCitationStyle: { id: null, family: null, confirmed: false },
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
  };
  formatOf.mockResolvedValue(shaped);
  const faculty = await page();
  // 3.5 cm, 11 pt and a page number; a work without a faculty keeps the page it had.
  for (const part of ['w:left="1984"', 'w:ascii="Arial"', '<w:sz w:val="22"/>', "footer1.xml"]) {
    expect(faculty).toContain(part);
    expect(plain).not.toContain(part);
  }
  // Justified text only for a submission of version 2 of our printing.
  expect(faculty).not.toContain('<w:jc w:val="both"/>');
  formatOf.mockResolvedValue({ ...shaped, printVersion: 2 });
  expect(await page()).toContain('<w:jc w:val="both"/>');
});

describe("feature off", () => {
  it.each([
    ["the switch is off", { enabled: false }],
    ["no Google client", { env: {} }],
  ])("%s: status says so and every route is 503 gdocs_disabled", async (_n, options) => {
    await server.close();
    await start(options);
    expect(await status()).toEqual({ enabled: false, connected: false });
    expect(await problem(await post("/gdocs/connect", { returnPath: "/" }))).toEqual([
      503,
      "gdocs_disabled",
    ]);
    expect(await problem(await exportWork())).toEqual([503, "gdocs_disabled"]);
    expect(read).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("is off for an institution that did not turn the Google source on", async () => {
    expect(await status(OFF)).toEqual({ enabled: false, connected: false });
    expect(await problem(await exportWork({}, OFF))).toEqual([503, "gdocs_disabled"]);
  });

  it("the production factory keeps the switch off", async () => {
    await server.close();
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createGdocsRoutesFor({ withActor }, ENV, {
        fetch: vi.fn<CloudDriveFetch>(),
        appOrigin: ORIGIN,
        store: createCloudSessionStore(),
        sources,
      }),
    });
    const row = Object.fromEntries([
      ["user_id", "izmisljeni-A"],
      ["institution_id", "izmisljena-ustanova"],
      ["institution_slug", "izmisljena-ustanova"],
    ]);
    query.mockResolvedValue({ rows: [row], rowCount: 1 } as never);
    expect(await status()).toEqual({ enabled: false, connected: false });
  });
});

describe("refusals", () => {
  it("401 without a cookie or for an ended session", async () => {
    const bare = await fetch(url("/gdocs"));
    expect(bare.status).toBe(401);
    expect(await problem(await get("/gdocs", ENDED))).toEqual([401, "unauthorized"]);
    expect(await problem(await exportWork({}, ENDED))).toEqual([401, "unauthorized"]);
    expect(await problem(await post("/gdocs/connect", { returnPath: "/" }, ENDED))).toEqual([
      401,
      "unauthorized",
    ]);
  });

  it("409 cloud_not_connected before the work is read", async () => {
    expect(await problem(await exportWork())).toEqual([409, "cloud_not_connected"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("another's or an unknown work is 404, and Drive is never called", async () => {
    await connect();
    read.mockResolvedValue({ status: "not_found" });
    expect(await problem(await exportWork({ versionId: "3" }))).toEqual([404, "not_found"]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("another session's connection does not export this session's work", async () => {
    await connect(OTHER);
    expect(await problem(await exportWork({}, TOKEN))).toEqual([409, "cloud_not_connected"]);
  });

  it.each([
    ["version 0", { versionId: "0" }],
    ["a number, not a string", { versionId: 3 }],
    ["an extra field", { versionId: "3", fileId: FILE_ID }],
  ])("422 for %s", async (_n, body) => {
    expect(await problem(await exportWork(body))).toEqual([422, "invalid_input"]);
  });

  it("a return path that leaves the application is 422", async () => {
    expect(
      await problem(await post("/gdocs/connect", { returnPath: "/a/..//evil.example.invalid" })),
    ).toEqual([422, "invalid_input"]);
  });

  it("a work that has no DOCX is 503 and nothing is uploaded", async () => {
    await connect();
    read.mockResolvedValue({
      status: "found",
      revision: 3,
      kind: "saved",
      body: "nije json",
      savedAt: SAVED,
    });
    expect(await problem(await exportWork())).toEqual([503, "unavailable"]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("a token Drive refuses is forgotten and answers 409", async () => {
    await connect();
    upload.mockResolvedValue({ ok: false, reason: "not_connected" });
    expect(await problem(await exportWork())).toEqual([409, "cloud_not_connected"]);
    expect(await status()).toEqual({ enabled: true, connected: false });
  });

  it("a failed upload is 503 and the token is kept", async () => {
    await connect();
    upload.mockResolvedValue({ ok: false, reason: "unavailable" });
    expect(await problem(await exportWork())).toEqual([503, "unavailable"]);
    expect(await status()).toEqual({ enabled: true, connected: true });
  });

  it("the cloud import's disconnect ends the export's connection too", async () => {
    await connect();
    const out = await post("/cloud-imports/google/disconnect", undefined);
    expect(out.status).toBe(204);
    expect(await problem(await exportWork())).toEqual([409, "cloud_not_connected"]);
  });
});

describe("createGdocsUpload", () => {
  const answer = (status: number, body: unknown) =>
    vi.fn<CloudDriveFetch>().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

  it("sends one multipart request with the bearer token to Drive's upload", async () => {
    const fetch = answer(200, { id: FILE_ID, mimeType: GOOGLE_DOC });
    expect(await createGdocsUpload(fetch)("izmisljeni-pristup", "Ductura (v1)", DOCX)).toEqual({
      ok: true,
      fileId: FILE_ID,
      documentUrl: `https://docs.google.com/document/d/${FILE_ID}/edit`,
    });
    const [target, init] = fetch.mock.calls[0]!;
    expect(target).toBe(GDOCS_UPLOAD_URL);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer izmisljeni-pristup");
    expect(headers["content-type"]).toMatch(
      /^multipart\/related; boundary=ductura-[A-Za-z0-9_-]{24}$/u,
    );
  });

  it.each([
    [401, {}, "not_connected"],
    [403, { error: "quota" }, "unavailable"],
    [200, { id: FILE_ID, mimeType: "text/plain" }, "unavailable"],
  ])("%i is %s", async (code, body, reason) => {
    expect(await createGdocsUpload(answer(code, body))("t", "n", DOCX)).toEqual({
      ok: false,
      reason,
    });
  });

  it("an answer over 64 KiB is unavailable and its stream is cancelled, declared or not", async () => {
    const big = `{"id":"${FILE_ID}","mimeType":"${GOOGLE_DOC}","x":"${"a".repeat(70_000)}"}`;
    const declared = vi.fn<CloudDriveFetch>().mockResolvedValue(new Response(big, { status: 200 }));
    expect(await createGdocsUpload(declared)("t", "n", DOCX)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    let cancelled = false;
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(16 * 1024).fill(0x61));
      },
      cancel() {
        cancelled = true;
      },
    });
    const streamed = vi
      .fn<CloudDriveFetch>()
      .mockResolvedValue(new Response(endless, { status: 200 }));
    expect(await createGdocsUpload(streamed)("t", "n", DOCX)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(8);
  });

  it("a network failure or a body that is not JSON is unavailable", async () => {
    const thrown = vi.fn<CloudDriveFetch>().mockRejectedValue(new Error("mreza"));
    expect(await createGdocsUpload(thrown)("t", "n", DOCX)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const garbage = vi
      .fn<CloudDriveFetch>()
      .mockResolvedValue(new Response("<html>", { status: 200 }));
    expect(await createGdocsUpload(garbage)("t", "n", DOCX)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

it("exports a saved v5 document through the fake Google upload without text loss", async () => {
  await connect();
  read.mockResolvedValue({
    status: "found",
    revision: 7,
    kind: "submitted",
    body: V5_RELEASE_BODY,
    savedAt: SAVED,
  });
  expect((await exportWork({})).status).toBe(200);
  expect(upload).toHaveBeenCalledTimes(1);
  const docx = Buffer.from(upload.mock.calls[0]![2]).toString("utf8");
  for (const token of V5_RELEASE_TOKENS) expect(docx).toContain(token);
  expect(docx).toContain("<w:strike/>");
  expect(docx).toContain('w:jc w:val="both"');
});
