// SRV-ADMIN-1 (NF-7 OA-7, OA-3) in the dev fake: the problem reports routed by
// kind, their state, and the administrator's log of actions. Since
// OP-PRAVA-PRIJAVE (20261222050000) the administrator receives the technical
// reports as administrator and is the one who changes their state; the network
// engineer only reads them: the fake operator ("operater", a network engineer)
// reads the technical reports and gets 403 when it tries to change one, as on
// the real server. A teacher of a course receives the reports about it; a
// student or an account without a role gets 403. No answer names who sent a
// report. All values are invented.
import { teachesCourse, type Account, type FakeProblemReport, type State } from "./state.ts";
import type { Context, Handlers, Reply } from "./server.ts";

type RoutedTo = "network_engineer" | "course_teacher" | "institution_admin";

const REFERENCE = /^PR-[0-9A-F]{10}$/u;

function isReader(account: Account): boolean {
  return (
    account.roles.includes("institution_admin") ||
    account.roles.includes("network_engineer") ||
    account.roles.includes("teacher")
  );
}

// The accounts that may change a state: the operator only reads.
function isChanger(account: Account): boolean {
  return account.roles.includes("institution_admin") || account.roles.includes("teacher");
}

function routedTo(state: State, account: Account, report: FakeProblemReport): RoutedTo | null {
  const admin = account.roles.includes("institution_admin");
  // The administrator comes first: the position that may change the report.
  if (report.category === "technical") {
    if (admin) return "institution_admin";
    return account.roles.includes("network_engineer") ? "network_engineer" : null;
  }
  if (report.category === "account") return admin ? "institution_admin" : null;
  if (report.courseId === null) return admin ? "institution_admin" : null;
  const course = state.courses.find((c) => c.id === report.courseId);
  return course !== undefined && teachesCourse(course, account) ? "course_teacher" : null;
}

// Names are compared as on the real server: marks and the stroke of đ dropped,
// lower case, and the part searched for is literal text.
const STROKED: Readonly<Record<string, string>> = { đ: "d", ð: "d", ł: "l", ø: "o" };
const folded = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[đðłø]/gu, (letter) => STROKED[letter] ?? letter);

function isNamePart(value: string): boolean {
  const letters = value.normalize("NFKD").replace(/[\s\p{M}]/gu, "");
  return !/\p{Cc}/u.test(value) && [...letters].length >= 2;
}

// Shared by both versions of the route; the second takes every query the first
// does and two more, which the contract keeps away from the first.
const adminActionsPage = ({
  state,
  account,
  header,
  query,
}: Pick<
  Context<"institution.admin-actions-second.page.get">,
  "state" | "account" | "header" | "query"
>): Reply<"institution.admin-actions.page.get"> => {
  const site = header("sec-fetch-site");
  if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
  if (account === null) return { error: "unauthorized" };
  if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
  const { action, since: from, until: to, actorRole, actorName } = query;
  if (from !== undefined && to !== undefined && Date.parse(from) >= Date.parse(to)) {
    return { error: "invalid_input" };
  }
  if (actorName !== undefined && !isNamePart(actorName)) return { error: "invalid_input" };
  const page = Number(query.page ?? "1");
  const matching = [...state.adminActions]
    .reverse()
    .filter(
      (entry) =>
        (action === undefined || entry.action === action) &&
        (from === undefined || Date.parse(entry.at) >= Date.parse(from)) &&
        (to === undefined || Date.parse(entry.at) < Date.parse(to)) &&
        (actorRole === undefined || entry.actorRole === actorRole) &&
        (actorName === undefined ||
          (entry.actorName != null && folded(entry.actorName).includes(folded(actorName)))),
    );
  const entries = matching
    .slice((page - 1) * 50, page * 50)
    .map((entry) => ({ ...entry, actorName: entry.actorName ?? null }));
  if (page > 1 && entries.length === 0) return { error: "not_found" };
  return { status: 200, body: { entries, page, pageSize: 50, total: matching.length } };
};

export const SUPPORT_INBOX_HANDLERS: Handlers = {
  "support.problem-reports.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!isReader(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const reports = [...state.problemReports].reverse().flatMap((report) => {
      const to = routedTo(state, account, report);
      if (to === null) return [];
      // Field by field: the reporter never leaves the fake.
      return [
        {
          reference: report.reference,
          category: report.category,
          routedTo: to,
          courseId: report.courseId,
          description: report.description,
          route: report.route,
          appVersion: report.appVersion,
          browser: { ...report.browser },
          syncState: report.syncState,
          createdAt: report.createdAt,
          status: report.status,
          statusChangedAt: report.statusChangedAt,
          statusChangedByRole: report.statusChangedByRole,
          statusChangedByMe: report.statusChangedById === account.id,
        },
      ];
    });
    return {
      status: 200,
      body: { reports: reports.slice(0, 500), truncated: reports.length > 500 },
    };
  },
  "support.problem-report-status.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    // The operator reads, never changes: 403 before the reference is looked at.
    if (!isChanger(account)) return { error: "forbidden" };
    if (!REFERENCE.test(params.reference)) return { error: "invalid_input" };
    const report = state.problemReports.find((r) => r.reference === params.reference);
    const to = report === undefined ? null : routedTo(state, account, report);
    if (report === undefined || to === null) return { error: "not_found" };
    if (to === "network_engineer") return { error: "forbidden" };
    if (report.status !== body.status) {
      report.status = body.status;
      report.statusChangedAt = now.toISOString();
      report.statusChangedByRole = to;
      report.statusChangedById = account.id;
    }
    return {
      status: 200,
      body: {
        reference: report.reference,
        status: report.status,
        statusChangedAt: report.statusChangedAt,
      },
    };
  },
  "institution.admin-actions.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const entries = [...state.adminActions].reverse().map((entry) => ({ ...entry }));
    return {
      status: 200,
      body: { entries: entries.slice(0, 500), truncated: entries.length > 500 },
    };
  },
  // NF-A-DNEVNIK-IMENA-SRV: the same log by pages of 50, filtered by kind of
  // action and period (the shape of the query is checked by the fake's
  // validator), each entry with who acted; a page after the last is 404.
  "institution.admin-actions.page.get": adminActionsPage,
  // ARH-S9d: the second version, whose filter takes every kind; the fake makes
  // no row of the kinds only it names.
  "institution.admin-actions-second.page.get": adminActionsPage,
  // NF-A-TRAG-PRISTUPA-SRV: the administrator's trail of the openings of
  // works. The fake keeps no access log, so every valid query is an empty
  // page (the shape of the query is checked by the fake's validator).
  "institution.work-access.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { since: from, until: to } = query;
    if (from !== undefined && to !== undefined && Date.parse(from) >= Date.parse(to)) {
      return { error: "invalid_input" };
    }
    const page = Number(query.page ?? "1");
    return { status: 200, body: { entries: [], page, pageSize: 50, nextPage: null } };
  },
  // PRISTUP-POPIS-SRV: the monthly access list. The fake knows one holder of a
  // role it can vouch for, the administrator who asks (the first administrator,
  // so nobody granted it), and the same row is the file.
  "institution.access-list.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    return { status: 200, body: { entries: [accessListEntry(account)] } };
  },
  "institution.access-list-export.get": ({ account, header }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const entry = accessListEntry(account);
    const line = [
      entry.personId,
      entry.name.givenName,
      entry.name.familyName,
      entry.role,
      entry.grantedAt,
      "",
      "",
      "",
    ].join(";");
    const text = `\uFEFF${ACCESS_LIST_EXPORT_HEADER}\r\n${line}\r\n`;
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": 'attachment; filename="popis-pristupa-2026-12-18.csv"',
      },
      body: new Blob([new TextEncoder().encode(text)], { type: "text/csv" }),
    };
  },
};

/** The header row of the access list extract (ACCESS_LIST_EXPORT_COLUMNS of the contract). */
const ACCESS_LIST_EXPORT_HEADER =
  "personId;givenName;familyName;role;grantedAt;grantedById;grantedByGivenName;grantedByFamilyName";

function accessListEntry(account: Account) {
  return {
    personId: account.id,
    name: { givenName: account.givenName, familyName: account.familyName },
    role: "admin" as const,
    grantedAt: "2026-09-01T08:00:00.000Z",
    grantedBy: null,
  };
}
