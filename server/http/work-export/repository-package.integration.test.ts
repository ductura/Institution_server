// GET /api/v1/works/{documentId}/repository-package over a fake withActor: the
// package of a defended thesis (the Dublin Core metadata, the PDF), the 409
// before the defense, 404 for another's work and for a work that is not a
// thesis, the cookie and the id, the statements in order and every refusal as
// the contract's. Every person and value is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import {
  createRepositoryPackageReader,
  createRepositoryPackageSecondReader,
  type WithActor,
} from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createRepositoryPackageRoute,
  createRepositoryPackageSecondRoute,
} from "./repository-package.ts";

const TOKEN = "R".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "00000000-0000-4000-8000-0000000000e1";
const SAVED = new Date("2026-11-27T22:41:00.000Z");
const DEFENSE = new Date("2026-12-01T09:00:00.000Z");
const BODY = JSON.stringify({
  schemaVersion: 4,
  sources: [],
  nodes: [
    {
      type: "heading",
      id: "00000000-0000-4000-8000-000000000001",
      level: 1,
      children: [{ type: "text", text: "Izmišljeni rad", marks: [] }],
    },
    {
      type: "paragraph",
      id: "00000000-0000-4000-8000-000000000002",
      children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
    },
  ],
});

const OWNER = [
  {
    institution: "Izmišljeni fakultet",
    student: "Ivana Izmišljenović",
    title: "Završni rad",
    workType: "master_thesis",
    mentorGivenName: "Marko",
    mentorFamilyName: "Izmišljenić",
  },
];
const DEFENDED = [{ stage: "defended", defenseAt: DEFENSE, changedAt: SAVED }];
const TOPIC = [{ state: "approved", title: "Izmišljena tema", summary: "Izmišljeni sažetak." }];
const COMMITTEE = [
  {
    members: [
      { userId: "u1", name: { givenName: "Marko", familyName: "Izmišljenić" }, role: "chair" },
      { userId: "u2", name: null, role: "member" },
    ],
  },
];
const EXPORT = [{ outcome: "found", revision: "3", kind: "submitted", body: BODY, savedAt: SAVED }];
const PDF = Buffer.from("%PDF-1.7\nizmisljen\n", "latin1");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = object[] | Error;
type Convert = (docx: Buffer, mode: "plain" | "archive") => Promise<Buffer>;
async function serve(
  answers: Answer[],
  convert: Convert | null = async () => PDF,
  verify?: Parameters<typeof createRepositoryPackageRoute>[2],
) {
  const queue = [...answers];
  const spy = vi.fn(async (_sql: string, _values?: readonly unknown[]) => {
    const answer = queue.shift() ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [
      createRepositoryPackageRoute(
        createRepositoryPackageReader(withRefs(withActor)),
        convert ?? undefined,
        verify,
      ),
      createRepositoryPackageSecondRoute(
        createRepositoryPackageSecondReader(withRefs(withActor)),
        convert ?? undefined,
        verify,
      ),
    ],
  });
  const url = (id = DOCUMENT) =>
    `http://127.0.0.1:${running!.port}/api/v1/works/${id}/repository-package`;
  return { url, second: () => `${url()}/v2`, spy };
}

const get = (url: string, cookie: string | null = COOKIE) =>
  fetch(url, { headers: cookie === null ? {} : { cookie } });
const problem = async (response: Response) => [
  response.status,
  ((await response.json()) as { error?: unknown }).error,
];
const sqlError = (code: string) => Object.assign(new Error("refused"), { code });
const SUBMISSION = "00000000-0000-4000-8000-0000000000d1";
/** The submission of the text, the version it is printed under, then its style as the student who submitted it reads it, then its title and mentor. */
const styled = (style: string | null, printVersion = 1): Answer[] => [
  [
    {
      outcome: "submitted",
      submissionId: SUBMISSION,
      source: "click",
      release: null,
      profileId: null,
    },
  ],
  [{ printVersion }],
  [],
  [{ assignmentId: "00000000-0000-4000-8000-0000000000a1" }],
  [{ submissionId: SUBMISSION, style, printVersion }],
  [{ title: "Izmišljena tema", mentor: "Marko Izmišljenić" }],
];
const STYLE = styled("fpzg");
const full = [DEFENDED, OWNER, TOPIC, COMMITTEE, EXPORT, ...STYLE];

it("answers the package of a defended thesis and it matches the contract", async () => {
  const { url, spy } = await serve(full);
  const response = await get(url());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as {
    standard: string;
    metadata: unknown;
    licence: unknown;
    gaps: string[];
    pdf: { pdfBase64: string };
  };
  const contract = ROUTES.find((route) => route.id === "work.repository-package.get")!;
  expect(Value.Check(contract.responses[0]!.body!, body)).toBe(true);
  expect(body.standard).toBe("dublin-core");
  expect(body.metadata).toEqual({
    title: "Izmišljena tema",
    creator: "Ivana Izmišljenović",
    advisor: "Marko Izmišljenić",
    committee: [
      { name: { givenName: "Marko", familyName: "Izmišljenić" }, role: "chair" },
      { name: null, role: "member" },
    ],
    date: DEFENSE.toISOString(),
    type: "master_thesis",
    publisher: "Izmišljeni fakultet",
    language: null,
    subject: [],
    description: "Izmišljeni sažetak.",
  });
  // No verifier is wired: a plain PDF, and the package says what it lacks.
  expect(body.pdf).toMatchObject({
    filename: "rad.pdf",
    revision: 3,
    format: "pdf",
    reportHash: null,
  });
  expect(Buffer.from(body.pdf.pdfBase64, "base64").equals(PDF)).toBe(true);
  expect(body.licence).toBeNull();
  expect(body.gaps).toEqual(["keywords", "language", "licence", "pdfa"]);
  // The text of the submitted revision and nothing about who wrote it.
  expect(JSON.stringify(body)).not.toMatch(/author|autor|provenance|podrijetlo/iu);
  expect(spy.mock.calls.slice(0, 5).map((call) => call[1])).toEqual(
    Array.from({ length: 5 }, () => [DOCUMENT]),
  );
  // The style is asked for the submission of the very revision that is printed.
  expect(spy.mock.calls[5]![0]).toContain("app.work_export_rules");
  expect(spy.mock.calls[5]![1]).toEqual([DOCUMENT, 3]);
  // The title and the mentor are those of that submission, read once and last.
  const reads = spy.mock.calls.filter(([sql]) => sql.includes("app.work_export_print_fields"));
  expect(reads.map(([, values]) => values)).toEqual([[DOCUMENT, SUBMISSION]]);
  expect(spy).toHaveBeenCalledTimes(full.length);
});

it.each([0, 4])(
  "makes no package of a work submitted under version %i of the printing (DAN-1684)",
  async (version) => {
    const convert = vi.fn<Convert>(async () => PDF);
    const answers = [DEFENDED, OWNER, TOPIC, COMMITTEE, EXPORT, ...styled("fpzg", version)];
    const { url } = await serve(answers, convert);
    expect((await get(url())).status).toBe(503);
    expect(convert).not.toHaveBeenCalled();
  },
);

it("prints the citations in the style of the submission, and is 503 without one", async () => {
  const { cases } = JSON.parse(
    readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
  ) as { cases: { document: { schemaVersion: number } }[] };
  const { document } = cases.find((item) => item.document.schemaVersion === 4)!;
  const exported = [{ ...EXPORT[0], body: JSON.stringify(document) }];
  const converted: string[] = [];
  const convert: Convert = async (docx) => (converted.push(docx.toString("utf8")), PDF);
  for (const style of ["ieee", "fusnote"]) {
    const { url } = await serve(
      [DEFENDED, OWNER, TOPIC, COMMITTEE, exported, ...styled(style)],
      convert,
    );
    expect((await get(url())).status).toBe(200);
    await running?.close();
    running = undefined;
  }
  expect(converted.map((xml) => xml.includes("[1]"))).toEqual([true, false]);
  expect(converted.map((xml) => xml.includes("<w:footnoteReference"))).toEqual([false, true]);

  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const answers of [styled(null), [[{ outcome: "none" }]]]) {
    const { url } = await serve([DEFENDED, OWNER, TOPIC, COMMITTEE, exported, ...answers], convert);
    expect(await problem(await get(url()))).toEqual([503, "unavailable"]);
    await running?.close();
    running = undefined;
  }
  expect(converted).toHaveLength(2);
  quiet.mockRestore();
});

it("takes the title of the work when the application holds no topic", async () => {
  const { url } = await serve([
    DEFENDED,
    OWNER,
    [{ state: "none", title: null, summary: null }],
    COMMITTEE,
    EXPORT,
    ...STYLE,
  ]);
  const body = (await (await get(url())).json()) as {
    metadata: { title: string; description: string };
  };
  expect(body.metadata.title).toBe("Završni rad");
  expect(body.metadata.description).toBe("");
});

it("is 409 before the defense and reads nothing further", async () => {
  for (const stage of ["none", "submitted_to_office", "defense_scheduled"]) {
    const { url, spy } = await serve([[{ stage, defenseAt: null, changedAt: null }], OWNER]);
    expect(await problem(await get(url()))).toEqual([409, "conflict"]);
    expect(spy).toHaveBeenCalledTimes(2);
  }
});

it("is 404 for another's work, a mentor and a faculty (no owner row), after the stage read that gives 401 or 404 first", async () => {
  const { url, spy } = await serve([DEFENDED, []]);
  expect(await problem(await get(url()))).toEqual([404, "not_found"]);
  expect(spy).toHaveBeenCalledTimes(2);
});

it("is 404 for a work that is not a thesis (ZD404 from the stage) and for a missing text", async () => {
  const refused = await serve([sqlError("ZD404")]);
  expect(await problem(await get(refused.url()))).toEqual([404, "not_found"]);
  const empty = await serve([DEFENDED, OWNER, TOPIC, COMMITTEE, [{ outcome: "not_found" }]]);
  expect(await problem(await get(empty.url()))).toEqual([404, "not_found"]);
});

it("is 401 without a cookie and when the session is gone, 404 for a bad id", async () => {
  const { url, spy } = await serve([sqlError("ZD401")]);
  expect(await problem(await get(url(), null))).toEqual([401, "unauthorized"]);
  expect(await problem(await get(url()))).toEqual([401, "unauthorized"]);
  expect(await problem(await get(url("%E0%A4%A")))).toEqual([404, "not_found"]);
  expect(spy).toHaveBeenCalledTimes(1);
});

it("is 503 for a malformed row, a database failure, no converter and a failing converter", async () => {
  const cases: [Answer[], Convert | null | undefined][] = [
    [[DEFENDED, [{ institution: "", student: "x", title: "y" }]], undefined],
    [[[{ stage: "defended", defenseAt: null, changedAt: null }], OWNER], undefined],
    [[DEFENDED, OWNER, TOPIC, [{ members: "x" }]], undefined],
    [[new Error("down")], undefined],
    [full, null],
    [full, () => Promise.reject(new Error("converter"))],
  ];
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [answers, convert] of cases) {
    const { url } = await serve(answers, convert);
    expect(await problem(await get(url()))).toEqual([503, "unavailable"]);
  }
  quiet.mockRestore();
});

it("takes the date of the stage when the defense kept none", async () => {
  const { url } = await serve([
    [{ stage: "defended", defenseAt: null, changedAt: SAVED }],
    OWNER,
    TOPIC,
    COMMITTEE,
    EXPORT,
    ...STYLE,
  ]);
  const body = (await (await get(url())).json()) as { metadata: { date: string } };
  expect(body.metadata.date).toBe(SAVED.toISOString());
});

it("is 409 when the defense is set but the newest saved text is not the submitted one", async () => {
  const saved = [{ ...EXPORT[0], kind: "saved" }];
  const { url } = await serve([DEFENDED, OWNER, TOPIC, COMMITTEE, saved]);
  expect(await problem(await get(url()))).toEqual([409, "conflict"]);
});

it("does not take a topic that is only proposed or returned for the title or the abstract", async () => {
  for (const state of ["proposed", "returned"]) {
    const { url } = await serve([
      DEFENDED,
      OWNER,
      [{ state, title: "Predložena tema", summary: "Predloženi sažetak." }],
      COMMITTEE,
      EXPORT,
      ...STYLE,
    ]);
    const body = (await (await get(url())).json()) as {
      metadata: { title: string; description: string };
    };
    expect(body.metadata.title).toBe("Završni rad");
    expect(body.metadata.description).toBe("");
  }
});

it("leaves the mentor and the kind empty when the institution holds no name or the kind is unknown", async () => {
  const unnamed = [
    { ...OWNER[0], mentorGivenName: null, mentorFamilyName: null, workType: "essay" },
  ];
  const { url } = await serve([DEFENDED, unnamed, TOPIC, COMMITTEE, EXPORT, ...STYLE]);
  const body = (await (await get(url())).json()) as {
    metadata: { advisor: unknown; type: unknown };
  };
  expect(body.metadata.advisor).toBeNull();
  expect(body.metadata.type).toBeNull();
});

it("is 503 for half a mentor name", async () => {
  const half = [{ ...OWNER[0], mentorGivenName: "Marko", mentorFamilyName: null }];
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { url } = await serve([DEFENDED, half, TOPIC, COMMITTEE, EXPORT]);
  expect(await problem(await get(url()))).toEqual([503, "unavailable"]);
  quiet.mockRestore();
});

it("is 503 when the title of the submission is not known", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { url } = await serve([...full.slice(0, -1), [{ title: null, mentor: null }]]);
  expect(await problem(await get(url()))).toEqual([503, "unavailable"]);
  quiet.mockRestore();
});

it("is 503 for a PDF over the bound of the contract", async () => {
  const { url } = await serve(full, async () => Buffer.alloc(32 * 1024 * 1024 + 1, 0x41));
  expect(await problem(await get(url()))).toEqual([503, "unavailable"]);
});

it("takes an abstract of 1000 code points outside the BMP and refuses one of 1001", async () => {
  const ok = await serve([
    DEFENDED,
    OWNER,
    [{ ...TOPIC[0], summary: "𝑥".repeat(1000) }],
    COMMITTEE,
    EXPORT,
    ...STYLE,
  ]);
  const response = await get(ok.url());
  expect(response.status).toBe(200);
  const body = (await response.json()) as { metadata: { description: string } };
  expect([...body.metadata.description]).toHaveLength(1000);
  expect(body.metadata.description.length).toBe(2000);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const over = await serve([
    DEFENDED,
    OWNER,
    [{ ...TOPIC[0], summary: "𝑥".repeat(1001) }],
    COMMITTEE,
    EXPORT,
    ...STYLE,
  ]);
  expect(await problem(await get(over.url()))).toEqual([503, "unavailable"]);
  quiet.mockRestore();
});

it("reports PDF/A and its report hash, and no gap pdfa, only when a verifier confirmed the bytes", async () => {
  const candidate = Buffer.from(
    "%PDF-1.7\n<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>\n%%EOF",
  );
  const report =
    '<report><jobs><job><validationReport jobEndStatus="normal" profileName="PDF/A-2U validation profile" isCompliant="true"><details failedRules="0"/></validationReport></job></jobs></report>';
  const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
  const { url } = await serve(
    full,
    async (_docx, mode) => (mode === "plain" ? PDF : candidate),
    async (pdf) => ({ outputSha256: sha(pdf), xml: report }),
  );
  const body = (await (await get(url())).json()) as {
    gaps: string[];
    pdf: { format: string; reportHash: string; outputSha256: string; pdfBase64: string };
  };
  expect(body.pdf.format).toBe("pdfa-2u");
  expect(body.pdf.reportHash).toBe(sha(report));
  expect(body.pdf.outputSha256).toBe(sha(Buffer.from(body.pdf.pdfBase64, "base64")));
  expect(body.gaps).toEqual(["keywords", "language", "licence"]);
});

// ED-NOV-02-SRV: the second version, with the record of the student and the files handed in.
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const KEPT = {
  language: "hr",
  titles: [
    { language: "en", text: "An invented title" },
    { language: "hr", text: "Izmišljeni naslov" },
  ],
  abstracts: [{ language: "hr", text: "Prvi odlomak sažetka.\nDrugi odlomak." }],
  keywords: [{ language: "hr", words: ["izmišljeno", "ogledno"] }],
  funding: null,
  statement: null,
  access: { kind: "embargo", until: "2028-02-29", licence: null },
};
const EMPTY = {
  language: null,
  titles: [],
  abstracts: [],
  keywords: [],
  funding: null,
  statement: null,
  access: null,
};
const FILE = {
  id: "00000000-0000-4000-8000-0000000000f1",
  kind: "dataset",
  fileName: "odgovori.csv",
  mediaType: "text/csv",
  byteSize: 2048,
  sha256: "c".repeat(64),
  version: 2,
  title: "Izmišljeni odgovori",
  authors: ["Ivana Izmišljenović"],
  year: 2026,
  versionLabel: null,
  description: "Izmišljeni opis.",
  license: "CC BY 4.0",
};
const record = (details: object | null): Answer => [
  { assignmentId: ASSIGNMENT, details, version: details === null ? "0" : "3" },
];
const handedIn = (attachments: object[]): Answer => [
  { state: "potvrdeno", requestedAt: SAVED, attachments },
];
type Second = {
  metadata: { title: string; language: unknown; subject: string[]; description: string };
  details: unknown;
  attachments: object[];
  gaps: string[];
};
async function secondOf(details: object | null, files: object[] = [], topic: Answer = TOPIC) {
  const answers = [DEFENDED, OWNER, topic, COMMITTEE, EXPORT, ...STYLE];
  const { second, spy } = await serve([...answers, record(details), handedIn(files)]);
  const response = await get(second());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as Second;
  const contract = ROUTES.find((route) => route.id === "work.repository-package-second.get")!;
  expect(Value.Check(contract.responses[0]!.body!, body)).toBe(true);
  return { body, spy };
}

it("v2 describes the thesis in the words the student kept and lists the files handed in", async () => {
  const { body, spy } = await secondOf(KEPT, [FILE]);
  expect(body.metadata).toMatchObject({
    title: "Izmišljeni naslov",
    creator: "Ivana Izmišljenović",
    language: "hr",
    subject: ["izmišljeno", "ogledno"],
    description: "Prvi odlomak sažetka.\nDrugi odlomak.",
  });
  expect(body.details).toEqual(KEPT);
  expect(body.attachments).toEqual([
    {
      attachmentId: FILE.id,
      kind: "dataset",
      fileName: "odgovori.csv",
      mediaType: "text/csv",
      byteSize: 2048,
      sha256: FILE.sha256,
      title: "Izmišljeni odgovori",
      authors: ["Ivana Izmišljenović"],
      license: "CC BY 4.0",
    },
  ]);
  // An embargo whose licence waits is a choice, not a gap; only PDF/A is missing.
  expect(body.gaps).toEqual(["pdfa"]);
  // The record and the files are asked for last, and only for the work of the caller.
  const calls = spy.mock.calls.slice(-2);
  expect(calls[0]![0]).toContain("app.read_repository_details");
  expect(calls[0]![1]).toEqual([DOCUMENT]);
  expect(calls[1]![0]).toContain("institution.research_attachment_package");
  expect(calls[1]![1]).toEqual([ASSIGNMENT, null]);
});

it("v2 falls back to the topic and names every gap while the student kept nothing", async () => {
  const { body } = await secondOf(null);
  expect(body.metadata).toMatchObject({
    title: "Izmišljena tema",
    language: null,
    subject: [],
    description: "Izmišljeni sažetak.",
  });
  expect(body.details).toEqual(EMPTY);
  expect(body.attachments).toEqual([]);
  expect(body.gaps).toEqual(["abstract", "keywords", "language", "licence", "pdfa"]);
});

it.each([
  // Filled in, but not in the language of the work: the description would lack them.
  [{ ...KEPT, language: "en" }, ["abstract", "keywords", "pdfa"], "An invented title"],
  // No language chosen yet: the language is missing, not the entries.
  [{ ...KEPT, language: null }, ["language", "pdfa"], "Izmišljena tema"],
  [{ ...KEPT, access: null }, ["licence", "pdfa"], "Izmišljeni naslov"],
  [{ ...KEPT, access: { kind: "open", licence: "cc-by" } }, ["pdfa"], "Izmišljeni naslov"],
])("v2 names only what is missing (%#)", async (details, gaps, title) => {
  const { body } = await secondOf(details);
  expect(body.gaps).toEqual(gaps);
  expect(body.metadata.title).toBe(title);
});

it("v2 takes an abstract of 5000 code points outside the BMP", async () => {
  const text = "𝑥".repeat(5000);
  const { body } = await secondOf({ ...KEPT, abstracts: [{ language: "hr", text }] });
  expect(body.metadata.description).toBe(text);
});

it("v2 refuses as v1, and is 404 when the record is not the caller's any more", async () => {
  const before = await serve([[{ stage: "none", defenseAt: null, changedAt: null }], OWNER]);
  expect(await problem(await get(before.second(), null))).toEqual([401, "unauthorized"]);
  expect(await problem(await get(before.second()))).toEqual([409, "conflict"]);
  for (const answers of [
    [DEFENDED, []],
    [...full, sqlError("ZD404")],
    [...full, record(KEPT), sqlError("ZD403")],
  ]) {
    const refused = await serve(answers);
    expect(await problem(await get(refused.second()))).toEqual([404, "not_found"]);
  }
});

it("v2 is 503 for a row it cannot vouch for, and v1 never asks for the record", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const answers of [
    [...full, []],
    [...full, record(KEPT), handedIn([{ ...FILE, byteSize: 0 }])],
  ]) {
    const broken = await serve(answers);
    expect(await problem(await get(broken.second()))).toEqual([503, "unavailable"]);
  }
  quiet.mockRestore();
  const first = await serve(full);
  expect((await get(first.url())).status).toBe(200);
  expect(first.spy).toHaveBeenCalledTimes(full.length);
});
