import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createOperatorProblemReportInbox } from "./operator-inbox.ts";

// NF-O-PRIJAVE-SRV: the adapter checks input before the call, maps rows and
// refusals, and never passes on a row outside its class. All ids, times and
// references are invented.
const TOKEN = "T".repeat(43);
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const REFERENCE = "PR-0A1B2C3D4E";
const AT = new Date("2026-12-10T09:00:00.000Z");

const query = vi.fn<(text: string, values: unknown[]) => unknown>();
const withActor: WithActor = (token, work) => {
  expect(token).toBe(TOKEN);
  return work({
    query: async (text: string, values: unknown[]) => {
      const result = query(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const inbox = createOperatorProblemReportInbox(withActor);
const coded = (code: string) => Object.assign(new Error(code), { code });

const row = (over: Record<string, unknown> = {}) => ({
  reference: REFERENCE,
  institutionId: FAK_A,
  category: "technical",
  escalatedAt: null,
  route: null,
  appVersion: "1.4.0+abcdef0",
  browserFamily: "other",
  browserMajor: null,
  syncState: null,
  apiVersion: null,
  createdAt: AT,
  state: "open",
  assigneeId: null,
  stateChangedAt: null,
  ...over,
});

const own = (over: Record<string, unknown> = {}) => ({
  reference: REFERENCE,
  category: "account",
  createdAt: AT,
  status: "received",
  statusChangedAt: null,
  escalated: false,
  operatorState: null,
  operatorStateChangedAt: null,
  ...over,
});

beforeEach(() => query.mockReset());

describe("list", () => {
  it("asks one more than the limit and says truncated", async () => {
    query.mockReturnValue([row(), row(), row()]);
    expect(await inbox.list(TOKEN, 2)).toMatchObject({ status: "ok", truncated: true });
    expect(query.mock.calls[0]![1]).toEqual([3]);
    expect(query.mock.calls[0]![0]).toContain("app.operator_problem_reports($1)");
  });

  it("maps a row and never carries a description", async () => {
    query.mockReturnValue([row({ description: "Izmišljeni opis." })]);
    const result = await inbox.list(TOKEN, 10);
    expect(result).toEqual({
      status: "ok",
      truncated: false,
      reports: [
        {
          reference: REFERENCE,
          institutionId: FAK_A,
          category: "technical",
          escalatedAt: null,
          route: null,
          appVersion: "1.4.0+abcdef0",
          browser: { family: "other", major: null },
          syncState: null,
          apiVersion: null,
          createdAt: "2026-12-10T09:00:00.000Z",
          state: "open",
          assigneeId: null,
          stateChangedAt: null,
        },
      ],
    });
  });

  it.each([
    ["an unknown state", { state: "closed" }],
    ["a non-technical report never escalated", { category: "course", escalatedAt: null }],
    ["a malformed reference", { reference: "PR-1" }],
    ["an assignee that is no id", { assigneeId: "Lea" }],
    ["a browser major out of range", { browserMajor: 1000 }],
    ["a time that is no Date", { createdAt: "2026-12-10" }],
  ])("is unavailable for %s", async (_name, over) => {
    query.mockReturnValue([row(), row(over)]);
    expect(await inbox.list(TOKEN, 10)).toEqual({ status: "unavailable" });
  });

  it("refuses a limit outside 1 to 1000 without a call", async () => {
    for (const limit of [0, 1001, 1.5]) {
      expect(await inbox.list(TOKEN, limit)).toEqual({ status: "invalid" });
    }
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid"],
    ["ZD409", "unavailable"],
    ["42501", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    query.mockReturnValue(coded(code));
    expect(await inbox.list(TOKEN, 10)).toEqual({ status });
  });
});

describe("update", () => {
  it("passes the reference, state and assignee and maps the answer", async () => {
    query.mockReturnValue([
      {
        reference: REFERENCE,
        institutionId: FAK_A,
        state: "resolved",
        assigneeId: OPERATOR,
        stateChangedAt: AT,
        changed: true,
      },
    ]);
    expect(await inbox.update(TOKEN, REFERENCE, "resolved", OPERATOR)).toEqual({
      status: "ok",
      reference: REFERENCE,
      institutionId: FAK_A,
      state: "resolved",
      assigneeId: OPERATOR,
      stateChangedAt: "2026-12-10T09:00:00.000Z",
      changed: true,
    });
    expect(query.mock.calls[0]![1]).toEqual([REFERENCE, "resolved", OPERATOR]);
  });

  it("checks the input before the call", async () => {
    expect(await inbox.update(TOKEN, "PR-x", "open", null)).toEqual({ status: "invalid" });
    expect(await inbox.update(TOKEN, REFERENCE, "received", null)).toEqual({ status: "invalid" });
    expect(await inbox.update(TOKEN, REFERENCE, "open", "not-an-id")).toEqual({
      status: "invalid",
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("is unavailable for an answer that is not the change asked for", async () => {
    query.mockReturnValue([
      {
        reference: REFERENCE,
        institutionId: FAK_A,
        state: "open",
        assigneeId: null,
        stateChangedAt: AT,
        changed: true,
      },
    ]);
    expect(await inbox.update(TOKEN, REFERENCE, "resolved", null)).toEqual({
      status: "unavailable",
    });
    // A change always has its time.
    query.mockReturnValue([
      {
        reference: REFERENCE,
        institutionId: FAK_A,
        state: "resolved",
        assigneeId: null,
        stateChangedAt: null,
        changed: true,
      },
    ]);
    expect(await inbox.update(TOKEN, REFERENCE, "resolved", null)).toEqual({
      status: "unavailable",
    });
    query.mockReturnValue([]);
    expect(await inbox.update(TOKEN, REFERENCE, "resolved", null)).toEqual({
      status: "unavailable",
    });
  });

  it("maps a report outside the inbox to not_found", async () => {
    query.mockReturnValue(coded("ZD404"));
    expect(await inbox.update(TOKEN, REFERENCE, "open", null)).toEqual({ status: "not_found" });
  });
});

describe("escalate", () => {
  it("maps the escalation, new or already there", async () => {
    query.mockReturnValue([{ reference: REFERENCE, escalatedAt: AT, changed: false }]);
    expect(await inbox.escalate(TOKEN, REFERENCE)).toEqual({
      status: "ok",
      reference: REFERENCE,
      escalatedAt: "2026-12-10T09:00:00.000Z",
      changed: false,
    });
  });

  it("refuses a malformed reference without a call, and maps the refusals", async () => {
    expect(await inbox.escalate(TOKEN, "pr-0a1b2c3d4e")).toEqual({ status: "invalid" });
    expect(query).not.toHaveBeenCalled();
    query.mockReturnValue(coded("ZD404"));
    expect(await inbox.escalate(TOKEN, REFERENCE)).toEqual({ status: "not_found" });
    query.mockReturnValue(coded("ZD403"));
    expect(await inbox.escalate(TOKEN, REFERENCE)).toEqual({ status: "forbidden" });
    query.mockReturnValue([{ reference: REFERENCE, escalatedAt: null, changed: true }]);
    expect(await inbox.escalate(TOKEN, REFERENCE)).toEqual({ status: "unavailable" });
  });
});

describe("mine", () => {
  it("maps the own reports with both states", async () => {
    query.mockReturnValue([
      own({ category: "technical", operatorState: "in_progress", operatorStateChangedAt: AT }),
      own(),
    ]);
    const result = await inbox.mine(TOKEN, 500);
    expect(result).toMatchObject({ status: "ok", truncated: false });
    expect(query.mock.calls[0]![1]).toEqual([501]);
    if (result.status !== "ok") throw new Error("unexpected");
    expect(result.reports[0]).toEqual({
      reference: REFERENCE,
      category: "technical",
      createdAt: "2026-12-10T09:00:00.000Z",
      status: "received",
      statusChangedAt: null,
      escalated: false,
      operatorState: "in_progress",
      operatorStateChangedAt: "2026-12-10T09:00:00.000Z",
    });
    expect(Object.keys(result.reports[0]!)).not.toContain("assigneeId");
  });

  it.each([
    ["an escalated report without the operator's state", { escalated: true }],
    ["an operator's time outside the operator's inbox", { operatorStateChangedAt: AT }],
    ["an unknown institution state", { status: "open" }],
  ])("is unavailable for %s", async (_name, over) => {
    query.mockReturnValue([own(over)]);
    expect(await inbox.mine(TOKEN, 10)).toEqual({ status: "unavailable" });
  });
});
