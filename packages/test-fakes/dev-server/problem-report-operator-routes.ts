// NF-O-PRIJAVE-SRV in the dev fake: the operator's inbox of problem reports
// (every technical report and every report an institution escalated), the
// operator's state and assignment, the administrator's escalation and the
// reporter's own list. The fake has one invented institution; an
// administrator stands in for the operator as in ops-alarm-board-routes.ts.
// The operator never sees the description or who sent a report. All values
// are invented.
import { isOperatorAccount, type Account, type FakeProblemReport, type State } from "./state.ts";
import type { Handlers } from "./server.ts";

/** The one invented institution of the fake (as in ops-routes.ts). */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
const NO_STORE = { "cache-control": "no-store" } as const;
const PAGE_OPERATOR = 1000;
const PAGE_OWN = 500;

const sameOrigin = (site: string | undefined): boolean =>
  site === undefined || site === "same-origin";

/** A technical report is always in the operator's inbox; another kind once escalated. */
const inInbox = (report: FakeProblemReport): boolean =>
  report.category === "technical" || (report.escalatedAt ?? null) !== null;

const operatorState = (report: FakeProblemReport) => report.operatorState ?? "open";

/** The reports that reach the administrator as institution_admin (as support-inbox-routes.ts). */
const reachesAdmin = (report: FakeProblemReport): boolean =>
  report.category !== "course" || report.courseId === null;

function isAdmin(account: Account): boolean {
  return account.roles.includes("institution_admin");
}

function operatorView(report: FakeProblemReport) {
  // Field by field: neither the description nor the reporter leaves the fake.
  return {
    reference: report.reference,
    institutionId: FAKE_INSTITUTION,
    category: report.category,
    escalatedAt: report.escalatedAt ?? null,
    route: report.route,
    appVersion: report.appVersion,
    browser: { ...report.browser },
    syncState: report.syncState,
    apiVersion: report.apiVersion ?? null,
    createdAt: report.createdAt,
    state: operatorState(report),
    assigneeId: report.operatorAssigneeId ?? null,
    stateChangedAt: report.operatorStateChangedAt ?? null,
  };
}

function operatorInbox(state: State) {
  return state.problemReports
    .filter(inInbox)
    .sort(
      (a, b) =>
        Number(operatorState(a) === "resolved") - Number(operatorState(b) === "resolved") ||
        b.createdAt.localeCompare(a.createdAt),
    )
    .map(operatorView);
}

export const PROBLEM_REPORT_OPERATOR_HANDLERS: Handlers = {
  "ops.problem-reports.get": ({ state, account, header, query }) => {
    if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const reports = operatorInbox(state);
    return {
      status: 200,
      headers: NO_STORE,
      body: { reports: reports.slice(0, PAGE_OPERATOR), truncated: reports.length > PAGE_OPERATOR },
    };
  },
  "ops.problem-report-updates.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    const assignee = body.assigneeId as string | null;
    if (
      assignee !== null &&
      !state.accounts.some((a) => a.id === assignee && isOperatorAccount(a))
    ) {
      return { error: "invalid_input" };
    }
    const report = state.problemReports.find((r) => r.reference === body.reference);
    if (report === undefined || !inInbox(report)) return { error: "not_found" };
    const changed =
      operatorState(report) !== body.state || (report.operatorAssigneeId ?? null) !== assignee;
    if (changed) {
      report.operatorState = body.state;
      report.operatorAssigneeId = assignee;
      report.operatorStateChangedAt = now.toISOString();
    }
    return {
      status: 200,
      headers: NO_STORE,
      body: {
        reference: report.reference,
        institutionId: FAKE_INSTITUTION,
        state: operatorState(report),
        assigneeId: report.operatorAssigneeId ?? null,
        stateChangedAt: report.operatorStateChangedAt ?? null,
        changed,
      },
    };
  },
  "support.problem-report-escalations.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const report = state.problemReports.find((r) => r.reference === body.reference);
    if (report === undefined || !reachesAdmin(report)) return { error: "not_found" };
    const changed = (report.escalatedAt ?? null) === null;
    if (changed) report.escalatedAt = now.toISOString();
    return {
      status: 200,
      headers: NO_STORE,
      body: { reference: report.reference, escalatedAt: report.escalatedAt!, changed },
    };
  },
  "support.my-problem-reports.get": ({ state, account, header, query }) => {
    if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const reports = [...state.problemReports]
      .filter((report) => report.reporterId === account.id)
      .reverse()
      .map((report) => ({
        reference: report.reference,
        category: report.category,
        createdAt: report.createdAt,
        status: report.status,
        statusChangedAt: report.statusChangedAt,
        escalated: (report.escalatedAt ?? null) !== null,
        operatorState: inInbox(report) ? operatorState(report) : null,
        operatorStateChangedAt: inInbox(report) ? (report.operatorStateChangedAt ?? null) : null,
      }));
    return {
      status: 200,
      headers: NO_STORE,
      body: { reports: reports.slice(0, PAGE_OWN), truncated: reports.length > PAGE_OWN },
    };
  },
};
