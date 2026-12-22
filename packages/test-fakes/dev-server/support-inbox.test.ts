// OP-PRAVA-PRIJAVE-UGOVOR: the fake operator (a network engineer) reads the
// technical problem reports as on the real server and never changes their
// state; the administrator reads and changes them. All values are invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const TECHNICAL = "PR-0A1B2C3D4E";
const ACCOUNT = "PR-3B4C5D6E7F";
const COURSE = "PR-2A3B4C5D6E";

type Report = { reference: string; routedTo: string };

async function read(as: "operater" | "administrator" | "nastavnik" | "student") {
  const state = createState();
  const headers = await signIn(state, as);
  const answer = await send(state, "/api/v1/problem-reports", { headers });
  return { state, headers, answer };
}

describe("dev fake server: problem reports and the operator", () => {
  it("lets the operator read the technical reports, and only those", async () => {
    const { answer } = await read("operater");
    expect(answer.status).toBe(200);
    expect(contractProblems("support.problem-reports.get", answer)).toEqual([]);
    const reports = (answer.json as { reports: Report[] }).reports;
    expect(reports).toEqual([
      expect.objectContaining({ reference: TECHNICAL, routedTo: "network_engineer" }),
    ]);
    expect(JSON.stringify(answer.json)).not.toContain("reporter");
  });

  it("gives the administrator the technical reports as administrator", async () => {
    const { answer } = await read("administrator");
    const reports = (answer.json as { reports: Report[] }).reports;
    expect(reports.find((r) => r.reference === TECHNICAL)?.routedTo).toBe("institution_admin");
    expect(reports.map((r) => r.reference)).toContain(ACCOUNT);
  });

  it("keeps the course report with its teacher, away from the operator", async () => {
    const operator = (await read("operater")).answer.json as { reports: Report[] };
    expect(operator.reports.map((r) => r.reference)).not.toContain(COURSE);
    const teacher = (await read("nastavnik")).answer.json as { reports: Report[] };
    expect(teacher.reports.map((r) => r.reference)).toContain(COURSE);
  });

  it("refuses a student the list with 403", async () => {
    expect((await read("student")).answer.status).toBe(403);
  });

  it("refuses the operator any change of state, before looking at the reference", async () => {
    const { state, headers } = await read("operater");
    for (const reference of [TECHNICAL, COURSE, "PR-FFFFFFFFFF", "bad"]) {
      const answer = await send(state, `/api/v1/problem-reports/${reference}/status`, {
        headers,
        body: { status: "resolved" },
      });
      expect(answer.status).toBe(403);
    }
    expect(state.problemReports.find((r) => r.reference === TECHNICAL)?.status).toBe("received");
  });

  it("lets the administrator change a technical report, recorded as administrator", async () => {
    const { state, headers } = await read("administrator");
    const answer = await send(state, `/api/v1/problem-reports/${TECHNICAL}/status`, {
      headers,
      body: { status: "resolved" },
    });
    expect(answer.status).toBe(200);
    expect(contractProblems("support.problem-report-status.post", answer)).toEqual([]);
    const report = state.problemReports.find((r) => r.reference === TECHNICAL);
    expect(report?.status).toBe("resolved");
    expect(report?.statusChangedByRole).toBe("institution_admin");
  });
});

// ARH-S9d: the second version of the log's page filters by who acted, as the
// real server does; the first version knows no such parameter.
describe("dev fake server: the administrators' log by who acted", () => {
  const SECOND = "/api/v1/institution/admin-actions-v2/page";
  type LogPage = { entries: { actorRole: string; actorName: string | null }[]; total: number };
  async function log(path: string, search: Record<string, string>) {
    const state = createState();
    const headers = await signIn(state, "administrator");
    const answer = await send(state, `${path}?${new URLSearchParams(search)}`, { headers });
    return { status: answer.status, page: answer.json as LogPage };
  }

  it("finds a part of the shown name in any case and without marks", async () => {
    for (const actorName of ["Primjerić", "PRIMJERIC", "a pri"]) {
      const { page } = await log(SECOND, { actorName });
      expect(page.total, actorName).toBe(2);
      expect(page.entries.map((e) => e.actorName)).toEqual(["Iva Primjerić", "Iva Primjerić"]);
    }
    for (const actorName of ["%%", "I_a", "operator"])
      expect((await log(SECOND, { actorName })).page.total, actorName).toBe(0);
  });

  it("filters by the acting role", async () => {
    const { page } = await log(SECOND, { actorRole: "operator" });
    expect(page.entries.map((e) => [e.actorRole, e.actorName])).toEqual([["operator", null]]);
    expect((await log(SECOND, { actorRole: "institution_admin" })).page.total).toBe(2);
  });

  it("refuses a bad part of a name or role, and both on the first version", async () => {
    for (const search of [{ actorName: "i" }, { actorName: "  " }, { actorRole: "teacher" }])
      expect((await log(SECOND, search as Record<string, string>)).status).toBe(422);
    for (const search of [{ actorName: "iva" }, { actorRole: "operator" }])
      expect(
        (await log("/api/v1/institution/admin-actions/page", search as Record<string, string>))
          .status,
      ).toBe(422);
  });
});
