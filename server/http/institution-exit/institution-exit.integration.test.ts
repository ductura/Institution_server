import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { checkInstitutionExitManifestV1 } from "../../contracts/index.ts";
import {
  createInstitutionExitStore,
  type ActorTransaction,
  type WithActor,
} from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  createInstitutionExitRoutes,
  institutionExitStorage,
  type InstitutionExitJobResult,
} from "./index.ts";

// PRAVO-IZVOZ-USTANOVA (M10.6-P02). Step 8 is the real one: `server` lists
// every account as an operator with a confirmed second factor, `closed` has no
// operator list. The database is a fake that answers by the function a
// statement calls, as the database would for an operator; `coded` makes it
// refuse. The package goes to a temporary directory. All ids, rows and times
// are invented.
const EXITS = "/api/v1/ops/institution-exits";
const RUNS = "/api/v1/ops/institution-exits/runs";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "I".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const EXIT_ID = "1e000000-0000-4000-8000-000000000001";
const REQUESTED = new Date("2026-12-12T09:00:00.000Z");
const STARTED = new Date("2026-12-12T09:05:00.000Z");
const NOW = new Date("2026-12-12T09:06:00.000Z");
const REF = "KLASA: 602-04/26-01/7";
const RECIPIENT = "Fakultet A, referada (test)";

type Statement = { text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, work) => {
  expect(token).toBe(TOKEN);
  return work({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const coded = (code: string) => Object.assign(new Error(code), { code });
const called = (fn: string) => statements.filter((s) => s.text.includes(fn));

const exitRow = (over: Record<string, unknown> = {}) => ({
  exitId: EXIT_ID,
  institutionId: FAK_A,
  writtenRequestRef: REF,
  recipientLabel: RECIPIENT,
  state: "requested",
  requestedBy: OPERATOR,
  requestedAt: REQUESTED,
  startedAt: null,
  finishedAt: null,
  manifestSha256: null,
  failureCode: null,
  ...over,
});

/** Three sources: two of class 4 (one paged), one of class 27. */
const SOURCES = [
  { source: "institution.course", dataClass: 4 },
  { source: "institution.course_member", dataClass: 4 },
  { source: "evidence.receipt", dataClass: 27 },
];
const ROWS: Record<string, { key: string; json: string }[]> = {
  "institution.course": [
    { key: '["c1"]', json: '{"id": "c1", "name": "Kolegij A (test)", "institution_id": "x"}' },
    { key: '["c2"]', json: '{"id": "c2", "name": "Kolegij B (test)", "institution_id": "x"}' },
    { key: '["c3"]', json: '{"id": "c3", "name": "Kolegij Č (test)", "institution_id": "x"}' },
  ],
  "institution.course_member": [],
  "evidence.receipt": [{ key: '["r1", 2]', json: '{"id": "r1", "n": 2}' }],
};

type Refuse = Partial<Record<"request" | "list" | "start" | "finish" | "sources" | "rows", Error>>;

/** The operator's database; `refuse` makes one function throw. */
function database(refuse: Refuse = {}, list: unknown[] = [exitRow()]) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.operator_institution_exit_request("))
      return refuse.request ?? [exitRow()];
    if (text.includes("app.operator_institution_exits(")) return refuse.list ?? list;
    if (text.includes("app.operator_institution_exit_start(")) {
      return refuse.start ?? [exitRow({ state: "running", startedAt: STARTED })];
    }
    if (text.includes("app.operator_institution_exit_finish(")) {
      if (refuse.finish) return refuse.finish;
      const [, startedAt, sha, failure] = values ?? [];
      // Only the run that started at STARTED may finish, as the database checks.
      if (startedAt !== STARTED.toISOString()) return coded("ZD409");
      return [
        exitRow({
          state: sha === null ? "failed" : "ready",
          startedAt: STARTED,
          finishedAt: NOW,
          manifestSha256: sha,
          failureCode: failure,
        }),
      ];
    }
    if (text.includes("app.institution_exit_sources()")) return refuse.sources ?? SOURCES;
    if (text.includes("app.operator_institution_exit_rows(")) {
      if (refuse.rows) return refuse.rows;
      const [, source, after, limit] = values as [string, string, string | null, number];
      const all = ROWS[source] ?? [];
      const from = after === null ? 0 : all.findIndex((r) => r.key === after) + 1;
      return all.slice(from, from + limit);
    }
    return new Error(`unexpected statement: ${text}`);
  });
}

let directory: string;
let server: Running;
let closed: Running;
let noStorage: Running;
const jobs: Promise<InstitutionExitJobResult>[] = [];

async function start(layers: Parameters<typeof createLayers>[0], storage = true): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createInstitutionExitRoutes({
      store: createInstitutionExitStore(withActor),
      ...(storage ? { storage: institutionExitStorage(directory) } : {}),
      onJob: (job) => jobs.push(job),
      now: () => NOW,
      pageSize: 2,
    }),
  });
}

const OPERATOR_LAYERS = {
  expectedOrigin: ORIGIN,
  operators: async () => "listed" as const,
  secondFactor: async () => "confirmed" as const,
};

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "institution-exit-"));
  server = await start(OPERATOR_LAYERS);
  closed = await start({ expectedOrigin: ORIGIN });
  noStorage = await start(OPERATOR_LAYERS, false);
});
afterAll(async () => {
  await server.close();
  await closed.close();
  await noStorage.close();
  await rm(directory, { recursive: true, force: true });
});
beforeEach(async () => {
  answer.mockReset();
  statements.length = 0;
  jobs.length = 0;
  await rm(join(directory, EXIT_ID), { recursive: true, force: true });
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }, at = server) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, { headers });
}

function post(path: string, body: unknown, at = server, cookie = COOKIE) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, {
    method: "POST",
    headers: {
      ...(cookie === "" ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const REQUEST = { institutionId: FAK_A, writtenRequestRef: REF, recipientLabel: RECIPIENT };
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

it("records the written request and answers the requested exit", async () => {
  database();
  const response = await post(EXITS, REQUEST);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    exit: {
      exitId: EXIT_ID,
      institutionId: FAK_A,
      writtenRequestRef: REF,
      recipientLabel: RECIPIENT,
      state: "requested",
      requestedBy: OPERATOR,
      requestedAt: REQUESTED.toISOString(),
      startedAt: null,
      finishedAt: null,
      manifestSha256: null,
      failureCode: null,
    },
  });
  expect(called("app.operator_institution_exit_request(").map((s) => s.values)).toEqual([
    [FAK_A, REF, RECIPIENT],
  ]);
});

it.each([
  ["an institution that is no id", { ...REQUEST, institutionId: "fak-a" }],
  ["the letter itself", { ...REQUEST, letter: "Molimo izvoz svih podataka." }],
  ["a reference over two lines", { ...REQUEST, writtenRequestRef: "KLASA\n7" }],
  ["a reference of 121 characters", { ...REQUEST, writtenRequestRef: "K".repeat(121) }],
  ["a blank recipient", { ...REQUEST, recipientLabel: "   " }],
  ["a recipient with a bidi override", { ...REQUEST, recipientLabel: "Prima‮telj" }],
  ["no recipient", { institutionId: FAK_A, writtenRequestRef: REF }],
])("refuses %s with 422 before the database", async (_name, body) => {
  database();
  const response = await post(EXITS, body);
  expect(response.status).toBe(422);
  expect(statements).toEqual([]);
});

it.each([
  ["ZD401", 401],
  ["ZD403", 403],
  ["ZD404", 404],
  ["ZD409", 409],
  ["ZD422", 422],
  ["XX000", 503],
])("maps the database's %s on a request to %i", async (code, status) => {
  database({ request: coded(code) });
  expect((await post(EXITS, REQUEST)).status).toBe(status);
});

it("keeps an account that is not an operator out before the route", async () => {
  database();
  for (const response of [
    await post(EXITS, REQUEST, closed),
    await post(RUNS, { exitId: EXIT_ID }, closed),
    await get(EXITS, { cookie: COOKIE }, closed),
  ]) {
    expect(response.status).toBe(403);
  }
  expect(statements).toEqual([]);
});

it("lists the exits, newest first as the database gives them, and says when more exist", async () => {
  const rows = Array.from({ length: 101 }, (_, n) =>
    exitRow({ exitId: `1e000000-0000-4000-8000-${String(n).padStart(12, "0")}` }),
  );
  database({}, rows);
  const response = await get(EXITS);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { exits: { exitId: string }[]; truncated: boolean };
  expect(body.exits).toHaveLength(100);
  expect(body.exits[0]!.exitId).toBe("1e000000-0000-4000-8000-000000000000");
  expect(body.truncated).toBe(true);
  expect(called("app.operator_institution_exits(")[0]!.values).toEqual([101]);
});

it("refuses a query, a cross-site read and a row outside its class", async () => {
  database();
  expect((await get(`${EXITS}?ustanova=fak-a`)).status).toBe(422);
  expect((await get(EXITS, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  database({}, [exitRow({ state: "deleted" })]);
  expect((await get(EXITS)).status).toBe(503);
});

it("runs the export: 202 at once, then the package with all 30 classes and a ready exit", async () => {
  database();
  const response = await post(RUNS, { exitId: EXIT_ID });
  expect(response.status).toBe(202);
  expect(((await response.json()) as { exit: { state: string } }).exit.state).toBe("running");
  expect(jobs).toHaveLength(1);
  const done = await jobs[0]!;
  expect(done.outcome).toBe("ready");

  // The only entry of the exit's directory is the package, named by its manifest's hash.
  const [only, ...more] = await readdir(join(directory, EXIT_ID));
  expect(more).toEqual([]);
  const root = join(directory, EXIT_ID, only!);
  const manifestText = await readFile(join(root, "manifest.json"), "utf8");
  const manifestSha = sha256(manifestText);
  expect(only).toBe(manifestSha);
  expect(await readFile(join(root, "manifest.json.sha256"), "utf8")).toBe(`${manifestSha}\n`);
  expect(done).toEqual({ outcome: "ready", manifestSha256: manifestSha });
  // The database got the hash of the manifest as written, and nothing else was finished.
  expect(called("app.operator_institution_exit_finish(").map((s) => s.values)).toEqual([
    [EXIT_ID, STARTED.toISOString(), manifestSha, null],
  ]);
  const manifest = JSON.parse(manifestText);
  expect(checkInstitutionExitManifestV1(manifest).ok).toBe(true);
  expect(manifest).toMatchObject({
    manifestSchema: "ductura-institution-exit-v1",
    exitId: EXIT_ID,
    institutionId: FAK_A,
    writtenRequestRef: REF,
    recipientLabel: RECIPIENT,
    startedBy: "operator",
    generatedAt: NOW.toISOString(),
    deletesNothing: true,
  });
  expect(manifest.files).toHaveLength(30);
  expect((await readdir(join(root, "data"))).sort()).toEqual(
    Array.from({ length: 30 }, (_, n) => `class-${String(n + 1).padStart(2, "0")}.jsonl`),
  );
  // Class 4: the rows of both sources, in source order, each line the database's JSON as it came.
  const class4 = await readFile(join(root, "data", "class-04.jsonl"));
  expect(class4.toString("utf8")).toBe(
    ROWS["institution.course"]!.map(
      (r) => `{"source":"institution.course","row":${r.json}}\n`,
    ).join(""),
  );
  const file4 = manifest.files.find((f: { dataClass: number }) => f.dataClass === 4);
  expect(file4).toEqual({
    path: "data/class-04.jsonl",
    dataClass: 4,
    rowCount: 3,
    byteLength: class4.length,
    sha256: sha256(class4),
  });
  // A class without a source is an empty file: "none", not "left out".
  const file1 = manifest.files.find((f: { dataClass: number }) => f.dataClass === 1);
  expect(file1).toEqual({
    path: "data/class-01.jsonl",
    dataClass: 1,
    rowCount: 0,
    byteLength: 0,
    sha256: sha256(""),
  });
  // Paging: two rows per page, the second page after the key of the second row.
  expect(
    called("app.operator_institution_exit_rows(")
      .filter((s) => s.values?.[1] === "institution.course")
      .map((s) => s.values?.[2]),
  ).toEqual([null, '["c2"]']);
});

it("fails a run whose reader refuses: read_failed, and no package or partial is left", async () => {
  database({ rows: coded("ZD409") });
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect(await jobs[0]!).toEqual({ outcome: "failed", failureCode: "read_failed" });
  expect(called("app.operator_institution_exit_finish(").map((s) => s.values)).toEqual([
    [EXIT_ID, STARTED.toISOString(), null, "read_failed"],
  ]);
  expect(await readdir(join(directory, EXIT_ID))).toEqual([]);
});

it("finishes with the whole package a crashed run left, without reading again (thread 4896194314)", async () => {
  // A first run writes the package, then its finish fails (as after a crash).
  database({ finish: coded("XX000") });
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect(await jobs[0]!).toEqual({ outcome: "unfinished" });
  const [written] = await readdir(join(directory, EXIT_ID));
  // The run that takes over finds it and finishes the exit with its hash.
  statements.length = 0;
  jobs.length = 0;
  database();
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect(await jobs[0]!).toEqual({ outcome: "ready", manifestSha256: written });
  expect(called("app.operator_institution_exit_rows(")).toEqual([]);
  expect(called("app.operator_institution_exit_finish(").map((s) => s.values)).toEqual([
    [EXIT_ID, STARTED.toISOString(), written, null],
  ]);
});

it("does not take a leftover whose manifest does not hash to its name; it exports again", async () => {
  database();
  const fake = "0".repeat(64);
  await mkdir(join(directory, EXIT_ID, fake), { recursive: true });
  await writeFile(join(directory, EXIT_ID, fake, "manifest.json"), "{}");
  await writeFile(join(directory, EXIT_ID, fake, "manifest.json.sha256"), `${fake}\n`);
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  const done = await jobs[0]!;
  expect(done.outcome).toBe("ready");
  expect(done).not.toEqual({ outcome: "ready", manifestSha256: fake });
  expect(called("app.operator_institution_exit_rows(").length).toBeGreaterThan(0);
});

it.each([
  ["short", (file: string) => writeFile(file, "")],
  ["missing", (file: string) => rm(file)],
  [
    "changed",
    (file: string) => writeFile(file, '{"source":"institution.course","row":{"id":"cX"}}\n'),
  ],
])(
  "does not take a whole manifest whose data file is %s; it exports again (thread 4899108733)",
  async (_kind, spoil) => {
    // A first run writes the package, then its finish fails (as after a crash).
    database({ finish: coded("XX000") });
    expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
    expect(await jobs[0]!).toEqual({ outcome: "unfinished" });
    const [written] = await readdir(join(directory, EXIT_ID));
    // The crash lost a data file the manifest lists.
    await spoil(join(directory, EXIT_ID, written!, "data", "class-04.jsonl"));
    statements.length = 0;
    jobs.length = 0;
    database();
    expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
    const done = await jobs[0]!;
    expect(done.outcome).toBe("ready");
    // The rows are read again and the exit is not finished with the spoiled package.
    expect(called("app.operator_institution_exit_rows(").length).toBeGreaterThan(0);
    expect(called("app.operator_institution_exit_finish(").map((s) => s.values?.[2])).toEqual([
      (done as { manifestSha256: string }).manifestSha256,
    ]);
    const root = join(directory, EXIT_ID, (done as { manifestSha256: string }).manifestSha256);
    const class4 = await readFile(join(root, "data", "class-04.jsonl"));
    const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
    const file4 = manifest.files.find((f: { dataClass: number }) => f.dataClass === 4);
    expect(file4).toMatchObject({ byteLength: class4.length, sha256: sha256(class4), rowCount: 3 });
  },
);

it("does not take a whole manifest with a data file it does not list; it exports again", async () => {
  database({ finish: coded("XX000") });
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect(await jobs[0]!).toEqual({ outcome: "unfinished" });
  const [written] = await readdir(join(directory, EXIT_ID));
  await writeFile(join(directory, EXIT_ID, written!, "data", "extra.jsonl"), "{}\n");
  statements.length = 0;
  jobs.length = 0;
  database();
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect((await jobs[0]!).outcome).toBe("ready");
  expect(called("app.operator_institution_exit_rows(").length).toBeGreaterThan(0);
});

it("keeps two runs of one exit apart: the one left behind cannot touch the new run's files (thread 4896194321)", async () => {
  const storage = institutionExitStorage(directory);
  const old = await storage.open(EXIT_ID);
  const fresh = await storage.open(EXIT_ID);
  await old.create("data/class-01.jsonl");
  await fresh.create("data/class-01.jsonl");
  await old.append("data/class-01.jsonl", "stara\n");
  await fresh.append("data/class-01.jsonl", "nova\n");
  await old.abort();
  const manifestJson = "{}\n";
  await fresh.commit(manifestJson, sha256(manifestJson));
  const [only, ...more] = await readdir(join(directory, EXIT_ID));
  expect(more).toEqual([]);
  expect(await readFile(join(directory, EXIT_ID, only!, "data", "class-01.jsonl"), "utf8")).toBe(
    "nova\n",
  );
});

it("leaves the exit running when the finish itself is refused", async () => {
  database({ finish: coded("ZD409") });
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(202);
  expect(await jobs[0]!).toEqual({ outcome: "unfinished" });
});

it.each([
  ["ZD404", 404],
  ["ZD409", 409],
  ["ZD403", 403],
])("starts nothing when the database answers the start with %s (%i)", async (code, status) => {
  database({ start: coded(code) });
  expect((await post(RUNS, { exitId: EXIT_ID })).status).toBe(status);
  expect(jobs).toEqual([]);
  expect(called("app.institution_exit_sources()")).toEqual([]);
});

it("refuses an exit id that is no id, and starts nothing without an exit directory", async () => {
  database();
  expect((await post(RUNS, { exitId: "izlaz-1" })).status).toBe(422);
  expect((await post(RUNS, { exitId: EXIT_ID, institutionId: FAK_A })).status).toBe(422);
  expect((await post(RUNS, { exitId: EXIT_ID }, noStorage)).status).toBe(503);
  expect(statements).toEqual([]);
});
