// NF-O-POTROSNJA-SRV on the dev fake server: the month and its asOf follow
// Europe/Zagreb like the contract and app.institution_usage, across the turn
// of a month and both offsets (CET +01:00, CEST +02:00). Every account is
// invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { OPS_HANDLERS } from "./ops-routes.ts";
import type { State } from "./state.ts";

const OPERATOR = { id: "izmisljeni-operater-1", roles: ["network_engineer"] };

const read = (
  state: State,
  now: string,
  query: Record<string, string> = {},
): { status?: number; body?: { month: string; asOf: string }; error?: string } =>
  (OPS_HANDLERS["ops.institution-usage.get"] as (ctx: unknown) => never)({
    state,
    account: OPERATOR,
    header: () => undefined,
    params: { institutionSlug: "demo-fakultet" },
    query,
    body: undefined,
    now: new Date(now),
  });

describe("the dev fake institution usage in Zagreb time", () => {
  it("starts the current month and day in Zagreb just after midnight in winter", () => {
    // 2026-12-01T00:30+01:00 is still 2026-11-30 in UTC.
    const answer = read(createState(), "2026-11-30T23:30:00.000Z");
    expect(answer.body).toMatchObject({ month: "2026-12", asOf: "2026-11-30T23:00:00.000Z" });
  });

  it("ends an earlier month at the next month's Zagreb midnight in winter", () => {
    const answer = read(createState(), "2026-12-15T12:00:00.000Z", { month: "2026-11" });
    expect(answer.body).toMatchObject({ month: "2026-11", asOf: "2026-11-30T23:00:00.000Z" });
  });

  it("uses the summer offset for the day and the month end", () => {
    const state = createState();
    // 2026-07-01T00:30+02:00 is still 2026-06-30 in UTC.
    expect(read(state, "2026-06-30T22:30:00.000Z").body).toMatchObject({
      month: "2026-07",
      asOf: "2026-06-30T22:00:00.000Z",
    });
    expect(read(state, "2026-07-20T09:00:00.000Z", { month: "2026-06" }).body).toMatchObject({
      month: "2026-06",
      asOf: "2026-06-30T22:00:00.000Z",
    });
  });

  it("ends a month at the offset of its last instant across a change of offset", () => {
    const state = createState();
    // October 2026 starts in CEST and ends in CET (change on 2026-10-25).
    expect(read(state, "2026-12-15T12:00:00.000Z", { month: "2026-10" }).body).toMatchObject({
      asOf: "2026-10-31T23:00:00.000Z",
    });
    // March 2026 starts in CET and ends in CEST (change on 2026-03-29).
    expect(read(state, "2026-12-15T12:00:00.000Z", { month: "2026-03" }).body).toMatchObject({
      asOf: "2026-03-31T22:00:00.000Z",
    });
    // The day after the spring change starts at 00:00+02:00.
    expect(read(state, "2026-03-30T08:00:00.000Z").body).toMatchObject({
      month: "2026-03",
      asOf: "2026-03-29T22:00:00.000Z",
    });
    // The change day itself started at 00:00+01:00.
    expect(read(state, "2026-03-29T08:00:00.000Z").body).toMatchObject({
      asOf: "2026-03-28T23:00:00.000Z",
    });
  });

  it("refuses a month after the current Zagreb month", () => {
    expect(read(createState(), "2026-11-30T22:30:00.000Z", { month: "2026-12" }).error).toBe(
      "invalid_input",
    );
  });
});
