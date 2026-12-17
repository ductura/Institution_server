import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  myProblemReportsGet,
  OperatorProblemReport,
  opsProblemReportsGet,
  opsProblemReportUpdatesPost,
  OwnProblemReport,
  problemReportEscalationsPost,
  ROUTES,
} from "./index.ts";

// NF-O-PRIJAVE-SRV: the schema of the operator's inbox, the escalation and the
// own reports. The operator never gets the reporter's description or who sent
// it; nothing is a share, a score, a suspicion or a ranking (PRODUCT §3, §5).
// All values are invented.
const REPORT = {
  reference: "PR-0A1B2C3D4E",
  institutionId: "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01",
  category: "technical",
  escalatedAt: null,
  route: null,
  appVersion: "1.4.0",
  browser: { family: "other", major: null },
  syncState: null,
  apiVersion: null,
  createdAt: "2026-12-10T09:00:00.000Z",
  state: "open",
  assigneeId: null,
  stateChangedAt: null,
};

describe("operator's inbox schema", () => {
  it("accepts a report and refuses any field naming its text or its sender", () => {
    expect(Value.Check(OperatorProblemReport, REPORT)).toBe(true);
    for (const extra of ["description", "reporterRole", "userId", "reporter"]) {
      expect(Value.Check(OperatorProblemReport, { ...REPORT, [extra]: "x" })).toBe(false);
    }
  });

  it("has no field for a score, a share, a suspicion or a ranking", () => {
    const names = JSON.stringify([OperatorProblemReport, OwnProblemReport]);
    expect(names).not.toMatch(/score|percent|risk|suspic|rank|description|reporter/i);
  });

  it("knows exactly the three operator's states", () => {
    for (const state of ["open", "in_progress", "resolved"]) {
      expect(Value.Check(OperatorProblemReport, { ...REPORT, state })).toBe(true);
    }
    expect(Value.Check(OperatorProblemReport, { ...REPORT, state: "received" })).toBe(false);
  });

  it("takes exactly reference, state and assignee in an update", () => {
    const body = opsProblemReportUpdatesPost.request.body!;
    expect(
      Value.Check(body, { reference: REPORT.reference, state: "resolved", assigneeId: null }),
    ).toBe(true);
    expect(Value.Check(body, { reference: REPORT.reference, state: "resolved" })).toBe(false);
    expect(
      Value.Check(body, {
        reference: REPORT.reference,
        state: "resolved",
        assigneeId: null,
        institutionId: REPORT.institutionId,
      }),
    ).toBe(false);
  });

  it("takes only the reference in an escalation, never the institution", () => {
    const body = problemReportEscalationsPost.request.body!;
    expect(Value.Check(body, { reference: REPORT.reference })).toBe(true);
    expect(
      Value.Check(body, { reference: REPORT.reference, institutionId: REPORT.institutionId }),
    ).toBe(false);
  });

  it("gives the reporter both states but never the assignee", () => {
    const own = {
      reference: REPORT.reference,
      category: "technical",
      createdAt: REPORT.createdAt,
      status: "received",
      statusChangedAt: null,
      escalated: false,
      operatorState: "resolved",
      operatorStateChangedAt: REPORT.createdAt,
    };
    expect(Value.Check(OwnProblemReport, own)).toBe(true);
    expect(Value.Check(OwnProblemReport, { ...own, assigneeId: null })).toBe(false);
  });

  it("puts the operator's two routes behind step 8 and the others outside it", () => {
    expect(opsProblemReportsGet.path.startsWith("/api/v1/ops/")).toBe(true);
    expect(opsProblemReportUpdatesPost.path.startsWith("/api/v1/ops/")).toBe(true);
    expect(problemReportEscalationsPost.path.startsWith("/api/v1/ops")).toBe(false);
    expect(myProblemReportsGet.path.startsWith("/api/v1/ops")).toBe(false);
    for (const route of [
      opsProblemReportsGet,
      opsProblemReportUpdatesPost,
      problemReportEscalationsPost,
      myProblemReportsGet,
    ]) {
      expect(ROUTES).toContain(route);
    }
  });
});
