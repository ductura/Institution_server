// PROC-META-SRV cinjenice-metapodataka-uvoza: the file facts of an uploaded version on a real
// server with the real readers over a scripted transaction. The upload reads and keeps the
// facts only when the database says the institution's switch is on; nothing of a person
// (dc:creator, cp:lastModifiedBy, w:author), an e-mail or an rsid value ever reaches the
// database or an answer; a failure to keep them never fails the upload. The read route
// answers the closed record, and 404 for another's work, a version without facts and a
// switch that is off. The database itself is db/main/tests/332-milestone-file-facts.sql.
// Every value is invented.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import {
  EMAIL,
  factsDocx,
  factsOdt,
  PERSON,
  RSID_VALUES,
} from "../../../test-support/file-facts/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createMilestoneVersionRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const AT = new Date("2026-12-08T20:21:37.512Z");
const MILESTONE = "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e";
const V1 = "6e2f3a4b-5c6d-4e7f-8a81-92ab3c4d5e6f";
const LEAKS = [PERSON, "Lorem", EMAIL, "@", "Seminar", ...RSID_VALUES];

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
const work = (id = "izmisljeni-rad") => `http://127.0.0.1:${server.port}/api/v1/works/${id}`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const upload = (bytes: Uint8Array) =>
  fetch(`${work()}/milestones/${MILESTONE}/versions`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookie },
    body: JSON.stringify({ fileBase64: Buffer.from(bytes).toString("base64") }),
  });
const factsUrl = (version = V1, id = "izmisljeni-rad") =>
  `${work(id)}/milestone-versions/${version}/file-facts`;
const sqlOf = (call: number) => String(query.mock.calls[call]![0]);
const everything = () => JSON.stringify(query.mock.calls);

const DOCX_FACTS = {
  createdAt: "2026-11-02T08:15Z",
  modifiedAt: "2026-11-20T20:03Z",
  editingMinutes: 134,
  revisionCount: 7,
  application: "Microsoft Word",
  applicationVersion: "16.0000",
  trackedChangeCount: 3,
  rsidCount: 3,
};

/** gate, prepare, then the switch. */
function preparedWithSwitch(on: boolean) {
  query
    .mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]))
    .mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: AT }]))
    .mockResolvedValueOnce(rows([{ enabled: on }]));
}

it("with the switch on, keeps exactly the facts the DOCX states, nothing of a person", async () => {
  preparedWithSwitch(true);
  query.mockResolvedValueOnce(rows([{ outcome: "recorded" }]));
  const response = await upload(factsDocx());
  expect(response.status).toBe(201);
  const preview = (await response.json()) as { versionId: string };
  expect(query).toHaveBeenCalledTimes(4);
  expect(sqlOf(2)).toContain("collaboration.milestone_file_facts_enabled($1)");
  expect(sqlOf(3)).toContain("collaboration.record_milestone_version_file_facts(");
  expect(query.mock.calls[3]![1]).toEqual([
    "izmisljeni-rad",
    preview.versionId,
    "2026-11-02T08:15Z",
    "2026-11-20T20:03Z",
    134,
    7,
    "Microsoft Word",
    "16.0000",
    3,
    3,
  ]);
  for (const leak of LEAKS) expect(everything()).not.toContain(leak);
});

it("with the switch on, an ODT keeps its facts; a change author and meta creator never pass", async () => {
  preparedWithSwitch(true);
  query.mockResolvedValueOnce(rows([{ outcome: "recorded" }]));
  expect((await upload(factsOdt())).status).toBe(201);
  expect(query.mock.calls[3]![1]!.slice(2)).toEqual([
    "2026-10-30T09:12",
    "2026-11-21T18:40",
    1563,
    12,
    "LibreOffice",
    "7.6.4.1",
    2,
    null,
  ]);
  for (const leak of LEAKS) expect(everything()).not.toContain(leak);
});

it("with the switch off (the default), reads and keeps no fact", async () => {
  preparedWithSwitch(false);
  expect((await upload(factsDocx())).status).toBe(201);
  expect(query).toHaveBeenCalledTimes(3);
  expect(everything()).not.toContain("record_milestone_version_file_facts");
});

it("a failure to ask or to keep the facts never fails the upload", async () => {
  query
    .mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]))
    .mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: AT }]))
    .mockRejectedValueOnce(new Error("down"));
  expect((await upload(factsDocx())).status).toBe(201);
  preparedWithSwitch(true);
  query.mockRejectedValueOnce(refused("ZD409"));
  expect((await upload(factsDocx())).status).toBe(201);
});

it("another's work stops at the gate: no fact is asked for or read", async () => {
  query.mockRejectedValueOnce(refused("ZD403"));
  expect((await upload(factsDocx())).status).toBe(404);
  expect(query).toHaveBeenCalledTimes(1);
});

it("the read route answers the closed record the file stated", async () => {
  query.mockResolvedValueOnce(rows([DOCX_FACTS]));
  const response = await fetch(factsUrl(), { headers: cookie });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    versionId: V1,
    source: "import",
    statedBy: "file",
    facts: DOCX_FACTS,
  });
  expect(sqlOf(0)).toContain("collaboration.read_milestone_version_file_facts($1, $2)");
  expect(query.mock.calls[0]![1]).toEqual(["izmisljeni-rad", V1]);
});

it("another's work, a version without facts and a switch that is off are the same 404", async () => {
  query.mockRejectedValueOnce(refused("ZD403"));
  const another = await fetch(factsUrl(), { headers: cookie });
  query.mockResolvedValueOnce(rows([]));
  const none = await fetch(factsUrl(), { headers: cookie });
  expect(another.status).toBe(404);
  expect(none.status).toBe(404);
  expect(await another.json()).toMatchObject({ code: "not_found" });
  expect(await none.json()).toMatchObject({ code: "not_found" });
});

it("no session is 401; a malformed version or work is 404 without the database", async () => {
  expect((await fetch(factsUrl())).status).toBe(401);
  expect((await fetch(factsUrl("nije-uuid"), { headers: cookie })).status).toBe(404);
  expect(
    (await fetch(factsUrl(V1.toUpperCase().replace("4", "1")), { headers: cookie })).status,
  ).toBe(404);
  expect((await fetch(factsUrl(V1, "%00"), { headers: cookie })).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(refused("ZD401"));
  expect((await fetch(factsUrl(), { headers: cookie })).status).toBe(401);
});

it("a row outside the contract (a name where a program is) is 503, never sent", async () => {
  query.mockResolvedValueOnce(rows([{ ...DOCX_FACTS, application: PERSON }]));
  const response = await fetch(factsUrl(), { headers: cookie });
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("Lorem");
  query.mockResolvedValueOnce(rows([{ ...DOCX_FACTS, author: PERSON }]));
  expect((await fetch(factsUrl(), { headers: cookie })).status).toBe(503);
});
