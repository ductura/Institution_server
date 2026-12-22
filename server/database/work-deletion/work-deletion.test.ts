// ARH-D2: the port over the RPCs of migration 20261226380000, on a fake
// connection: what is passed on, how each outcome and SQLSTATE reads, and that
// an answer outside the database contract is unavailable, never a guess. The
// RPCs themselves are covered by pgTAP 427. All values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createWorkDeletion, type WorkDeletion } from "./index.ts";

const TOKEN = "t".repeat(43);
const WORK = "00000000-0000-4000-8000-0000000000d1";
const REQUEST = "00000000-0000-4000-8000-0000000000c1";
const REQUESTER = "00000000-0000-4000-8000-0000000000e1";
const AT = new Date("2026-12-01T10:00:00.000Z");
const LATER = new Date("2026-12-31T10:00:00.000Z");

function setup(answer: object[] | Error, labels: Record<string, string> = {}) {
  const calls: { token: string | null | undefined; sql: string; params: readonly unknown[] }[] = [];
  const withActor: WithActor = async (token, run) =>
    run({
      async query<Row>(sql: string, params?: readonly unknown[]) {
        calls.push({ token, sql, params: params ?? [] });
        if (answer instanceof Error) throw answer;
        return { rows: answer as Row[], rowCount: answer.length };
      },
    });
  return { work: createWorkDeletion(withRefs(withActor, labels)), calls };
}
const coded = (code: string) => Object.assign(new Error("refused"), { code });

type Call = (work: WorkDeletion) => Promise<unknown>;
const trash: Call = (work) => work.trash(TOKEN, WORK);
const restore: Call = (work) => work.restore(TOKEN, WORK);
const trashed: Call = (work) => work.trashed(TOKEN);
const request: Call = (work) => work.request(TOKEN, WORK, "Pogrešan rad");
const own: Call = (work) => work.own(TOKEN);
const pending: Call = (work) => work.pending(TOKEN);
const approve: Call = (work) => work.approve(TOKEN, REQUEST);
const reject: Call = (work) => work.reject(TOKEN, REQUEST);

const DRAFT = { live: true, documentId: WORK, trashedAt: AT, purgeAfter: LATER };
const OWN_REQUEST = {
  requestId: REQUEST,
  documentId: WORK,
  reason: "Pogrešan rad",
  state: "pending",
  createdAt: AT,
  decidedAt: null,
};
const OWN = { ...OWN_REQUEST, live: true };
const PENDING = {
  requestId: REQUEST,
  documentId: WORK,
  requesterId: REQUESTER,
  reason: "Pogrešan rad",
  createdAt: AT,
};

it.each<[string, Call, string, unknown[]]>([
  ["trash", trash, "app.trash_draft($1)", [WORK]],
  ["restore", restore, "app.restore_draft($1)", [WORK]],
  ["trashed", trashed, "app.trashed_drafts()", []],
  ["request", request, "app.request_work_deletion($1, $2)", [WORK, "Pogrešan rad"]],
  ["own", own, "app.my_work_deletion_requests()", []],
  ["pending", pending, "app.pending_work_deletions()", []],
  ["approve", approve, "app.approve_work_deletion($1)", [REQUEST]],
  ["reject", reject, "app.reject_work_deletion($1)", [REQUEST]],
])("%s asks one RPC as the caller, values as parameters", async (_name, call, rpc, params) => {
  const { work, calls } = setup([]);
  await call(work);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ token: TOKEN, params });
  expect(calls[0]!.sql).toContain(rpc);
});

it.each<[string, Call, object, object]>([
  [
    "trash",
    trash,
    { outcome: "trashed", purgeAfter: LATER },
    { outcome: "trashed", purgeAfter: LATER.toISOString() },
  ],
  [
    "trash again",
    trash,
    { outcome: "already_trashed", purgeAfter: LATER },
    { outcome: "already_trashed", purgeAfter: LATER.toISOString() },
  ],
  ["restore", restore, { outcome: "restored" }, { outcome: "restored" }],
  [
    "request",
    request,
    { outcome: "requested", requestId: REQUEST },
    { outcome: "requested", requestId: REQUEST },
  ],
  [
    "request while pending",
    request,
    { outcome: "already_pending", requestId: REQUEST },
    { outcome: "already_pending", requestId: REQUEST },
  ],
  [
    "request once approved",
    request,
    { outcome: "already_approved", requestId: REQUEST },
    { outcome: "already_approved", requestId: REQUEST },
  ],
  ["approve", approve, { outcome: "approved" }, { outcome: "approved" }],
  ["reject", reject, { outcome: "rejected" }, { outcome: "rejected" }],
])("%s succeeds", async (_name, call, row, result) => {
  expect(await call(setup([row]).work)).toEqual({ status: "ok", ...result });
});

it.each<[string, Call, string]>([
  ["unauthenticated", trash, "unauthenticated"],
  ["not_found", trash, "not_found"],
  ["submitted", trash, "conflict"],
  ["not_found", restore, "not_found"],
  ["not_trashed", restore, "conflict"],
  ["expired", restore, "expired"],
  ["unauthenticated", request, "unauthenticated"],
  ["not_found", request, "not_found"],
  ["not_submitted", request, "conflict"],
  ["not_found", approve, "not_found"],
  ["already_decided", approve, "conflict"],
  ["not_found", reject, "not_found"],
  ["already_decided", reject, "conflict"],
])("the outcome %s is a refusal", async (outcome, call, status) => {
  const row = { outcome, purgeAfter: null, requestId: null };
  expect(await call(setup([row]).work)).toEqual({ status });
});

describe.each<[string, Call]>([
  ["trash", trash],
  ["restore", restore],
  ["trashed", trashed],
  ["request", request],
  ["own", own],
  ["pending", pending],
  ["approve", approve],
  ["reject", reject],
])("%s", (_name, call) => {
  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid"],
    ["57014", "unavailable"],
  ])("SQLSTATE %s is %s", async (code, status) => {
    expect(await call(setup(coded(code)).work)).toEqual({ status });
  });

  it("an error without a code is unavailable", async () => {
    expect(await call(setup(new Error("no connection")).work)).toEqual({ status: "unavailable" });
  });
});

it.each<[string, Call, object[]]>([
  ["no row", trash, []],
  ["a list without the row of the actor", trashed, []],
  ["no row", approve, []],
  ["two rows", reject, [{ outcome: "rejected" }, { outcome: "rejected" }]],
  ["an unknown outcome", trash, [{ outcome: "erased", purgeAfter: LATER }]],
  ["another RPC's outcome", approve, [{ outcome: "rejected" }]],
  ["a date as text", trash, [{ outcome: "trashed", purgeAfter: "2026-12-31" }]],
  ["no purge date", trash, [{ outcome: "trashed", purgeAfter: null }]],
  ["a bad request id", request, [{ outcome: "requested", requestId: "c1" }]],
  ["a draft without a date", trashed, [{ ...DRAFT, trashedAt: null }]],
  ["a second row without an id", trashed, [DRAFT, { ...DRAFT, documentId: null }]],
  ["an unknown state", own, [{ ...OWN, state: "erased" }]],
  ["an invalid date", own, [{ ...OWN, decidedAt: new Date(Number.NaN) }]],
  ["an empty reason", pending, [{ ...PENDING, reason: "" }]],
  ["a bad requester id", pending, [{ ...PENDING, requesterId: null }]],
])("%s is unavailable", async (_name, call, rows) => {
  expect(await call(setup(rows).work)).toEqual({ status: "unavailable" });
});

it("reads the lists", async () => {
  const at = AT.toISOString();
  const later = LATER.toISOString();
  expect(await trashed(setup([DRAFT]).work)).toEqual({
    status: "ok",
    drafts: [{ documentId: WORK, trashedAt: at, purgeAfter: later }],
  });
  expect(await own(setup([OWN, { ...OWN, state: "rejected", decidedAt: LATER }]).work)).toEqual({
    status: "ok",
    requests: [
      { ...OWN_REQUEST, createdAt: at },
      { ...OWN_REQUEST, createdAt: at, state: "rejected", decidedAt: later },
    ],
  });
  expect(await pending(setup([PENDING]).work)).toEqual({
    status: "ok",
    requests: [{ ...PENDING, createdAt: at }],
  });
});

it("leaves out a request whose work goes under a label to the caller", async () => {
  const other = { ...PENDING, documentId: "00000000-0000-4000-8000-0000000000d2" };
  const { work } = setup([PENDING, other], { "00000000-0000-4000-8000-0000000000a1": WORK });
  expect(await pending(work)).toEqual({
    status: "ok",
    requests: [{ ...other, createdAt: AT.toISOString() }],
  });
});

it("keeps a request whose work has nothing to be shown to the caller", async () => {
  // One who does not teach the assignment gets no row for the work.
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = sql.includes("shown_work_refs(") ? [] : [PENDING];
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  expect(await pending(createWorkDeletion(withActor))).toEqual({
    status: "ok",
    requests: [{ ...PENDING, createdAt: AT.toISOString() }],
  });
});

it("tells an empty list of a live session from a dead session", async () => {
  // app.current_actor() answers one row with nulls for a dead session, never no row.
  const live = setup([{ live: true, documentId: null }]).work;
  const dead = setup([{ live: false, documentId: null }]).work;
  expect(await trashed(live)).toEqual({ status: "ok", drafts: [] });
  expect(await own(live)).toEqual({ status: "ok", requests: [] });
  expect(await trashed(dead)).toEqual({ status: "unauthenticated" });
  expect(await own(dead)).toEqual({ status: "unauthenticated" });
  // The administrator's RPC raises ZD401 itself, so no rows is an empty list.
  expect(await pending(setup([]).work)).toEqual({ status: "ok", requests: [] });
});
