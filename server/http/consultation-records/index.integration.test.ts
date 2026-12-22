// The consultation record routes over a fake withActor: the cookie, the work
// id, the checked body, the statements and every outcome as the contract's
// status and body. Every value is invented.
import { afterEach, expect, it } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createConsultationRecordRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const TOKEN = "V".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "izmisljeni-rad-0001";
const RECORD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const ADDITION = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const MINUTE = new Date("2026-11-19T09:30:00.000Z");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Statement = { sql: string; values: readonly unknown[] | undefined };

/** `answer` for every statement but the read of the answers, which gets `confirmations`. */
async function serve(answer: object[] | Error, confirmations: object[] = []) {
  const statements: Statement[] = [];
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        statements.push({ sql, values });
        if (answer instanceof Error) throw answer;
        const rows = sql.includes("list_consultation_confirmations") ? confirmations : answer;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createConsultationRecordRoutesFor({ withActor: withRefs(withActor) }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/works`;
  return { base, statements };
}

const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });
const write = (url: string, body: unknown, cookie: string | null = COOKIE) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...(cookie === null ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });
const row = (additionId: string | null) => ({
  recordId: RECORD,
  heldOn: "2026-11-18",
  revision: "3",
  topic: "Izmišljena tema",
  agreement: "Dogovor.",
  additionId,
  additionBody: additionId === null ? null : "Dopuna nastavnika.",
  additionMinute: additionId === null ? null : MINUTE,
});
const RECORD_BODY = {
  heldOn: "2026-11-18",
  revision: 3,
  topic: "Izmišljena tema",
  agreement: "Dogovor.",
};

it("lists the records with their additions for whoever may read the work", async () => {
  const { base, statements } = await serve([row(ADDITION)]);
  const response = await fetch(`${base}/${DOCUMENT}/consultation-records`, {
    headers: { cookie: COOKIE },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    records: [
      {
        id: RECORD,
        heldOn: "2026-11-18",
        revision: 3,
        topic: "Izmišljena tema",
        agreement: "Dogovor.",
        additions: [
          { id: ADDITION, text: "Dopuna nastavnika.", createdAt: "2026-11-19T09:30:00.000Z" },
        ],
        heldAt: null,
        confirmation: null,
      },
    ],
  });
  expect(statements[0]?.values).toEqual([DOCUMENT]);
});

it("lists the time a meeting was held as its whole minute (F4 wave 2 #2)", async () => {
  const { base } = await serve([{ ...row(null), heldAt: new Date("2026-11-18T10:15:00.000Z") }]);
  const response = await fetch(`${base}/${DOCUMENT}/consultation-records`, {
    headers: { cookie: COOKIE },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { records: { heldAt: unknown }[] };
  expect(body.records.map((r) => r.heldAt)).toEqual(["2026-11-18T10:15:00.000Z"]);
});

it("answers 401 without a session and 404 for a work id that is not one or a refused work", async () => {
  const { base } = await serve(coded("ZD403"));
  expect((await fetch(`${base}/${DOCUMENT}/consultation-records`)).status).toBe(401);
  expect(
    (await fetch(`${base}/%20x/consultation-records`, { headers: { cookie: COOKIE } })).status,
  ).toBe(404);
  expect(
    (await fetch(`${base}/${DOCUMENT}/consultation-records`, { headers: { cookie: COOKIE } }))
      .status,
  ).toBe(404);
});

it("creates a record: 201 with the record and no additions", async () => {
  const { base, statements } = await serve([{ id: RECORD }]);
  const response = await write(`${base}/${DOCUMENT}/consultation-records`, RECORD_BODY);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    id: RECORD,
    ...RECORD_BODY,
    additions: [],
    heldAt: null,
    confirmation: null,
  });
  expect(statements[0]?.values).toEqual([
    DOCUMENT,
    "2026-11-18",
    3,
    "Izmišljena tema",
    "Dogovor.",
    null,
  ]);
  expect(statements[0]?.sql).toContain("create_consultation_record_v2(");
});

it("sends the request key of a record and of an addition in lowercase (ARH-S9b)", async () => {
  const { base, statements } = await serve([{ id: RECORD, createdAt: MINUTE }]);
  const url = `${base}/${DOCUMENT}/consultation-records`;
  const requestKey = REQUEST_KEY;
  expect((await write(url, { ...RECORD_BODY, requestKey })).status).toBe(201);
  const addition = await write(`${url}/${RECORD}/additions`, { text: "Dopuna.", requestKey });
  expect(addition.status).toBe(201);
  expect(statements.map((s) => s.values?.at(-1))).toEqual([
    REQUEST_KEY.toLowerCase(),
    REQUEST_KEY.toLowerCase(),
  ]);
  expect(statements[0]?.sql).toContain("create_consultation_record_with_key(");
  expect(statements[1]?.sql).toContain("add_consultation_addition_with_key(");
});

it("answers 422 for the key of a record or of an addition with other content (ARH-S9b)", async () => {
  const { base } = await serve(coded("ZD409"));
  const url = `${base}/${DOCUMENT}/consultation-records`;
  const requestKey = REQUEST_KEY;
  for (const response of [
    await write(url, { ...RECORD_BODY, requestKey }),
    await write(`${url}/${RECORD}/additions`, { text: "Dopuna.", requestKey }),
  ]) {
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "invalid_input" });
  }
});

it("refuses a request key that is not a UUID before the database (ARH-S9b)", async () => {
  const { base, statements } = await serve([{ id: RECORD }]);
  const url = `${base}/${DOCUMENT}/consultation-records`;
  const requestKey = "nije-uuid";
  const record = await write(url, { ...RECORD_BODY, requestKey });
  const addition = await write(`${url}/${RECORD}/additions`, { text: "Dopuna.", requestKey });
  expect([record.status, addition.status]).toEqual([422, 422]);
  expect(statements).toEqual([]);
});

it("creates a record with the time it was held: sent as given, answered as its whole minute", async () => {
  const { base, statements } = await serve([{ id: RECORD }]);
  const url = `${base}/${DOCUMENT}/consultation-records`;
  const response = await write(url, { ...RECORD_BODY, heldAt: "2026-11-18T10:15:42.123Z" });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    id: RECORD,
    ...RECORD_BODY,
    additions: [],
    heldAt: "2026-11-18T10:15:00.000Z",
    confirmation: null,
  });
  expect(statements[0]?.values?.[5]).toBe("2026-11-18T10:15:42.123Z");
  const bare = await write(url, { ...RECORD_BODY, heldAt: null });
  expect(bare.status).toBe(201);
  expect(((await bare.json()) as { heldAt: unknown }).heldAt).toBeNull();
  expect(statements[1]?.values?.[5]).toBeNull();
});

it("refuses a heldAt that is not an ISO UTC instant with 422, before the database", async () => {
  const { base, statements } = await serve([{ id: RECORD }]);
  const url = `${base}/${DOCUMENT}/consultation-records`;
  for (const heldAt of [
    "2026-11-18",
    "2026-11-18T10:15:00+01:00",
    "2026-11-18 10:15Z",
    "2026-13-18T10:15Z",
    "2026-02-30T10:15Z",
    "2026-11-18T24:15Z",
    "2026-11-18T10:60Z",
    "2026-11-18T10:15:61Z",
    "",
    1_763_460_900_000,
  ]) {
    expect((await write(url, { ...RECORD_BODY, heldAt })).status).toBe(422);
  }
  expect(statements).toEqual([]);
});

it("refuses an empty topic, a date that does not exist, an extra field and a control character with 422, before the database", async () => {
  const { base, statements } = await serve([{ id: RECORD }]);
  const url = `${base}/${DOCUMENT}/consultation-records`;
  for (const body of [
    { ...RECORD_BODY, topic: "" },
    { ...RECORD_BODY, topic: "   " },
    { ...RECORD_BODY, heldOn: "2026-02-30" },
    { ...RECORD_BODY, extra: 1 },
    { ...RECORD_BODY, topic: "a\u0007b" },
    { ...RECORD_BODY, revision: 0 },
  ]) {
    expect((await write(url, body)).status).toBe(422);
  }
  expect(statements).toEqual([]);
});

it("maps a refusal of the database: ZD422 to 422 (a revision of another work), ZD403 to 404, ZD401 to 401", async () => {
  const url = (base: string) => `${base}/${DOCUMENT}/consultation-records`;
  for (const [code, status] of [
    ["ZD422", 422],
    ["ZD403", 404],
    ["ZD401", 401],
  ] as const) {
    const { base } = await serve(coded(code));
    expect((await write(url(base), RECORD_BODY)).status).toBe(status);
    await running?.close();
    running = undefined;
  }
});

it("adds an addition: 201 with the id, the text and a whole minute; blank text is 422", async () => {
  const { base, statements } = await serve([{ id: ADDITION, createdAt: MINUTE }]);
  const url = `${base}/${DOCUMENT}/consultation-records/${RECORD}/additions`;
  const response = await write(url, { text: "Dopuna nastavnika." });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    id: ADDITION,
    text: "Dopuna nastavnika.",
    createdAt: "2026-11-19T09:30:00.000Z",
  });
  expect(statements[0]?.values).toEqual([DOCUMENT, RECORD, "Dopuna nastavnika."]);
  for (const text of ["", "  \n "]) expect((await write(url, { text })).status).toBe(422);
  expect(statements).toHaveLength(1);
  expect((await write(url, { text: "x" }, null)).status).toBe(401);
});

it("answers 404 for a record id that is not one and 503 for a failing database", async () => {
  const { base } = await serve(new Error("izmišljeno"));
  expect(
    (await write(`${base}/${DOCUMENT}/consultation-records/nije-id/additions`, { text: "x" }))
      .status,
  ).toBe(404);
  expect((await write(`${base}/${DOCUMENT}/consultation-records`, RECORD_BODY)).status).toBe(503);
});

// SRV-ED-ZAPISNIK-POTVRDA (D17): the owning student confirms a record or objects to it, once.
it("lists the answer of the student on its record", async () => {
  const { base, statements } = await serve(
    [row(null)],
    [{ recordId: RECORD, state: "objected", objection: "Ne slažem se.", answeredAt: MINUTE }],
  );
  const response = await fetch(`${base}/${DOCUMENT}/consultation-records`, {
    headers: { cookie: COOKIE },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { records: { confirmation: unknown }[] };
  expect(body.records.map((r) => r.confirmation)).toEqual([
    { state: "objected", objection: "Ne slažem se.", answeredAt: "2026-11-19T09:30:00.000Z" },
  ]);
  expect(statements.map((s) => s.values)).toEqual([[DOCUMENT], [DOCUMENT]]);
});

it("answers a record: 201 with the state, the objection and a whole minute", async () => {
  const { base, statements } = await serve([{ answeredAt: MINUTE }]);
  const url = `${base}/${DOCUMENT}/consultation-records/${RECORD}/confirmation`;
  const confirmed = await write(url, { state: "confirmed" });
  expect(confirmed.status).toBe(201);
  expect(await confirmed.json()).toEqual({
    state: "confirmed",
    objection: null,
    answeredAt: "2026-11-19T09:30:00.000Z",
  });
  const objected = await write(url, { state: "objected", objection: "Rok je bio drugi." });
  expect(objected.status).toBe(201);
  expect(((await objected.json()) as { objection: unknown }).objection).toBe("Rok je bio drugi.");
  expect(statements.map((s) => s.values)).toEqual([
    [DOCUMENT, RECORD, "confirmed", null],
    [DOCUMENT, RECORD, "objected", "Rok je bio drugi."],
  ]);
  expect(statements[0]?.sql).toContain("answer_consultation_record(");
});

it("refuses a confirmation with a text, an objection without a clean one, another state or an extra field with 422, before the database", async () => {
  const { base, statements } = await serve([{ answeredAt: MINUTE }]);
  const url = `${base}/${DOCUMENT}/consultation-records/${RECORD}/confirmation`;
  for (const body of [
    { state: "confirmed", objection: "Slažem se." },
    { state: "objected" },
    { state: "objected", objection: "" },
    { state: "objected", objection: "   " },
    { state: "objected", objection: "a\u0007b" },
    { state: "objected", objection: "a\u202eb" },
    { state: "accepted" },
    { state: "confirmed", extra: 1 },
    {},
  ]) {
    expect((await write(url, body)).status).toBe(422);
  }
  expect(statements).toEqual([]);
});

it("maps the answer refusals: ZD409 to 409, ZD403 to 404, ZD422 to 422, ZD401 to 401; no session is 401 and a bad record id 404", async () => {
  const url = (base: string) => `${base}/${DOCUMENT}/consultation-records/${RECORD}/confirmation`;
  for (const [code, status] of [
    ["ZD409", 409],
    ["ZD403", 404],
    ["ZD422", 422],
    ["ZD401", 401],
  ] as const) {
    const { base } = await serve(coded(code));
    expect((await write(url(base), { state: "confirmed" })).status).toBe(status);
    await running?.close();
    running = undefined;
  }
  const { base, statements } = await serve(new Error("izmišljeno"));
  expect((await write(url(base), { state: "confirmed" }, null)).status).toBe(401);
  expect(
    (
      await write(`${base}/${DOCUMENT}/consultation-records/nije-id/confirmation`, {
        state: "confirmed",
      })
    ).status,
  ).toBe(404);
  expect(statements).toEqual([]);
  expect((await write(url(base), { state: "confirmed" })).status).toBe(503);
});
