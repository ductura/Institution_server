import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createReportExclusionRoutesFor, isCleanReason } from "./index.ts";

// IZVJ-UKLONI-IZVOR-SRV: the handlers over stand-in RPCs; who may exclude, restore
// and read is the database's (pgTAP db/main/tests/420-report-exclusion.sql and
// server/database/report-exclusions/report-exclusions.pg.integration.test.ts).
// Fictional data.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const HEADERS = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const DOCUMENT = "izmisljeni-rad-0001";
const ID = "7b6a5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c51";
const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
const ROW = {
  id: ID,
  target: "origin_segment",
  revision: "3",
  blockId: BLOCK,
  startAt: 0,
  endAt: 40,
  segmentRef: null,
  messageId: null,
  reason: "assignment_template",
  reasonText: "Predložak zadatka.",
  excludedByName: "Vesna Nastavnica",
  excludedByRole: "teacher",
  excludedAt: new Date("2026-12-19T09:00:00.000Z"),
  restoreText: null,
  restoredByName: null,
  restoredByRole: null,
  restoredAt: null,
};
const EXCLUSION = {
  exclusionId: ID,
  target: { kind: "origin_segment", revision: 3, blockId: BLOCK, start: 0, end: 40 },
  reason: "assignment_template",
  text: "Predložak zadatka.",
  excludedBy: { name: "Vesna Nastavnica", role: "teacher" },
  excludedAt: "2026-12-19T09:00:00.000Z",
  restoration: null,
};
const BODY = {
  target: EXCLUSION.target,
  reason: "assignment_template",
  text: "Predložak zadatka.",
};

const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const write = vi.fn<(sql: string, args: readonly unknown[] | undefined) => unknown>();
let rows: Record<string, unknown>[] = [];
let server: Running;
let base: string;

beforeEach(async () => {
  write.mockReset();
  rows = [ROW];
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        if (sql.includes("app.report_exclusions(")) {
          return { rows: rows as Row[], rowCount: rows.length };
        }
        const answer = write(sql, args);
        if (answer instanceof Error) throw answer;
        return { rows: [answer as Row], rowCount: 1 };
      },
    });
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createReportExclusionRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
  base = `http://127.0.0.1:${server.port}/api/v1/works/${DOCUMENT}/report-exclusions`;
});

afterEach(async () => await server.close());

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });

it("lists the record the database gives, the same shape for every reader", async () => {
  const read = await fetch(base, { headers: HEADERS });
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  expect(await read.json()).toEqual({ exclusions: [EXCLUSION] });
  rows = [];
  expect(await (await fetch(base, { headers: HEADERS })).json()).toEqual({ exclusions: [] });
});

it("excludes through app.exclude_from_report and answers 201 with the row written", async () => {
  write.mockReturnValue({ id: ID });
  const created = await post(base, BODY);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual(EXCLUSION);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]![0]).toContain("app.exclude_from_report(");
  expect(write.mock.calls[0]![1]).toEqual([
    DOCUMENT,
    "origin_segment",
    "3",
    BLOCK,
    0,
    40,
    null,
    null,
    "assignment_template",
    "Predložak zadatka.",
  ]);
});

it("passes a finding of the match as its segment and answer only", async () => {
  const messageId = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41";
  rows = [
    {
      ...ROW,
      target: "assistant_match",
      revision: null,
      blockId: null,
      startAt: null,
      endAt: null,
      segmentRef: "blok-1",
      messageId,
      reason: "quotation",
    },
  ];
  write.mockReturnValue({ id: ID });
  const target = { kind: "assistant_match", segmentRef: "blok-1", messageId };
  const created = await post(base, { ...BODY, target, reason: "quotation" });
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({ target, reason: "quotation" });
  expect(write.mock.calls[0]![1]).toEqual([
    DOCUMENT,
    "assistant_match",
    null,
    null,
    null,
    null,
    "blok-1",
    messageId,
    "quotation",
    "Predložak zadatka.",
  ]);
});

it("refuses a malformed body before the database with 422", async () => {
  for (const body of [
    { ...BODY, reason: "plagiarism" },
    { ...BODY, text: "" },
    { ...BODY, text: "   " },
    { ...BODY, text: "Prvi\u0001drugi" },
    { ...BODY, text: "Kafe\u0301" },
    { ...BODY, text: "a".repeat(2001) },
    { target: BODY.target, reason: "other" },
    { ...BODY, extra: true },
    { ...BODY, target: { ...BODY.target, end: 0 } },
    { ...BODY, target: { ...BODY.target, start: 40, end: 40 } },
    { ...BODY, target: { kind: "source", id: ID } },
    { ...BODY, target: { kind: "assistant_match", segmentRef: "blok-1", messageId: "nije" } },
  ]) {
    const refused = await post(base, body);
    expect(refused.status, JSON.stringify(body).slice(0, 80)).toBe(422);
  }
  expect(write).not.toHaveBeenCalled();
});

it("maps the database's refusals: 404 for no relation, 409, 422, 401 and 503", async () => {
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD409", 409],
    ["ZD422", 422],
    ["ZD401", 401],
    ["XX000", 503],
  ] as const) {
    write.mockReturnValueOnce(sqlError(code));
    expect((await post(base, BODY)).status, code).toBe(status);
  }
});

it("asks for a session before anything else", async () => {
  const anonymous = { ...HEADERS, cookie: "" };
  expect((await fetch(base, { headers: anonymous })).status).toBe(401);
  const refused = await fetch(base, {
    method: "POST",
    headers: anonymous,
    body: JSON.stringify(BODY),
  });
  expect(refused.status).toBe(401);
  expect(write).not.toHaveBeenCalled();
});

it("restores through app.restore_to_report and answers 200 with the restoration", async () => {
  const restoredAt = new Date("2026-12-19T10:00:00.000Z");
  rows = [
    {
      ...ROW,
      restoreText: "Ipak nije predložak.",
      restoredByName: null,
      restoredByRole: "mentor",
      restoredAt,
    },
  ];
  write.mockReturnValue({ restoredAt });
  const restored = await post(`${base}/${ID}/restore`, { text: "Ipak nije predložak." });
  expect(restored.status).toBe(200);
  expect(await restored.json()).toEqual({
    ...EXCLUSION,
    restoration: {
      text: "Ipak nije predložak.",
      restoredBy: { name: null, role: "mentor" },
      restoredAt: "2026-12-19T10:00:00.000Z",
    },
  });
  expect(write.mock.calls[0]![1]).toEqual([DOCUMENT, ID, "Ipak nije predložak."]);

  expect((await post(`${base}/nije-uuid/restore`, { text: "Vraćam." })).status).toBe(422);
  expect((await post(`${base}/${ID}/restore`, { text: "" })).status).toBe(422);
  expect((await post(`${base}/${ID}/restore`, { text: "Vraćam.", x: 1 })).status).toBe(422);
  write.mockReturnValueOnce(sqlError("ZD409"));
  expect((await post(`${base}/${ID}/restore`, { text: "Vraćam." })).status).toBe(409);
  write.mockReturnValueOnce(sqlError("ZD403"));
  expect((await post(`${base}/${ID}/restore`, { text: "Vraćam." })).status).toBe(404);
});

it("answers 503, never a wrong shape, when a row is malformed", async () => {
  rows = [{ ...ROW, excludedByRole: "student" }];
  expect((await fetch(base, { headers: HEADERS })).status).toBe(503);
  rows = [{ ...ROW, reason: "plagiarism" }];
  expect((await fetch(base, { headers: HEADERS })).status).toBe(503);
  rows = [{ ...ROW, endAt: 0 }];
  expect((await fetch(base, { headers: HEADERS })).status).toBe(503);
});

it("the reason rule: NFC, not blank, no control character but newline and tab, 2000 at most", () => {
  expect(isCleanReason("Prvi red.\n\tDrugi red.")).toBe(true);
  expect(isCleanReason("ž".repeat(2000))).toBe(true);
  expect(isCleanReason("ž".repeat(2001))).toBe(false);
  expect(isCleanReason("Prvi\rdrugi")).toBe(false);
  expect(isCleanReason("Prvi\u202Edrugi")).toBe(false);
  expect(isCleanReason(" \n\t")).toBe(false);
});
