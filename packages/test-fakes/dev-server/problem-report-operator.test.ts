// NF-O-PRIJAVE-SRV: the operator's inbox of problem reports, the escalation by
// the administrator and the reporter's own list on the dev fake. All values
// are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const TECHNICAL = "PR-0A1B2C3D4E";
const ACCOUNT = "PR-3B4C5D6E7F";
const COURSE = "PR-2A3B4C5D6E";
const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };

type Row = { reference: string; state?: string; operatorState?: string | null };

describe("dev fake server: the operator's inbox of problem reports", () => {
  it("holds the technical reports at first, without the description or the reporter", async () => {
    const state = createState();
    const headers = await signIn(state, "operater");
    const answer = await send(state, "/api/v1/ops/problem-reports", { headers });
    expect(answer.status).toBe(200);
    expect(contractProblems("ops.problem-reports.get", answer)).toEqual([]);
    const reports = (answer.json as { reports: Row[] }).reports;
    expect(reports.map((r) => r.reference)).toEqual([TECHNICAL]);
    expect(JSON.stringify(answer.json)).not.toContain("Izmišljeni opis");
    expect(JSON.stringify(answer.json)).not.toContain(IDS.student);
  });

  it("refuses a teacher the inbox and the change", async () => {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    expect((await send(state, "/api/v1/ops/problem-reports", { headers })).status).toBe(403);
    const change = await send(state, "/api/v1/ops/problem-reports/updates", {
      headers: { ...headers, ...ORIGIN },
      body: { reference: TECHNICAL, state: "resolved", assigneeId: null },
    });
    expect(change.status).toBe(403);
  });

  it("passes a report on, then shows it to the operator and its state to the reporter", async () => {
    const state = createState();
    const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
    const first = await send(state, "/api/v1/problem-reports/escalations", {
      headers: admin,
      body: { reference: ACCOUNT },
    });
    expect(first.status).toBe(200);
    expect(contractProblems("support.problem-report-escalations.post", first)).toEqual([]);
    expect((first.json as { changed: boolean }).changed).toBe(true);
    const again = await send(state, "/api/v1/problem-reports/escalations", {
      headers: admin,
      body: { reference: ACCOUNT },
    });
    expect((again.json as { changed: boolean }).changed).toBe(false);

    const operator = { ...(await signIn(state, "operater")), ...ORIGIN };
    const change = await send(state, "/api/v1/ops/problem-reports/updates", {
      headers: operator,
      body: { reference: ACCOUNT, state: "in_progress", assigneeId: IDS.operator },
    });
    expect(change.status).toBe(200);
    expect(contractProblems("ops.problem-report-updates.post", change)).toEqual([]);
    expect((change.json as { changed: boolean }).changed).toBe(true);
    const inbox = await send(state, "/api/v1/ops/problem-reports", { headers: operator });
    expect((inbox.json as { reports: Row[] }).reports.map((r) => r.reference)).toEqual([
      ACCOUNT,
      TECHNICAL,
    ]);

    const student = await signIn(state, "student");
    const own = await send(state, "/api/v1/me/problem-reports", { headers: student });
    expect(contractProblems("support.my-problem-reports.get", own)).toEqual([]);
    const rows = (own.json as { reports: Row[] }).reports;
    expect(rows.find((r) => r.reference === ACCOUNT)?.operatorState).toBe("in_progress");
    expect(rows.find((r) => r.reference === COURSE)?.operatorState).toBeNull();
  });

  it("answers 404 for a report outside the inbox and for one the administrator cannot pass on", async () => {
    const state = createState();
    const operator = { ...(await signIn(state, "operater")), ...ORIGIN };
    const outside = await send(state, "/api/v1/ops/problem-reports/updates", {
      headers: operator,
      body: { reference: ACCOUNT, state: "resolved", assigneeId: null },
    });
    expect(outside.status).toBe(404);
    const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
    const course = await send(state, "/api/v1/problem-reports/escalations", {
      headers: admin,
      body: { reference: COURSE },
    });
    expect(course.status).toBe(404);
  });

  it("refuses an assignee that is no operator with 422", async () => {
    const state = createState();
    const operator = { ...(await signIn(state, "operater")), ...ORIGIN };
    const answer = await send(state, "/api/v1/ops/problem-reports/updates", {
      headers: operator,
      body: { reference: TECHNICAL, state: "open", assigneeId: IDS.student },
    });
    expect(answer.status).toBe(422);
  });
});
