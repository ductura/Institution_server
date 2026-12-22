// SRV-1906 (plan P-D6): the operator's pilot numbers in the dev fake. The fake
// has no operator list and no second factor (step 8 of the real server), so
// an administrator stands in for the operator (`operater`, demo-operater of
// db/main/local/seed.sql, or `administrator`); every other account
// gets 403. Counts come from the invented works and keep the real rule: a
// count from 1 to 4, or one derivable from the published ones, is null, and a
// shown count is rounded down to a multiple of five.
import type { Operations } from "../../contracts/index.ts";

import type { Context, Handlers } from "./server.ts";
import { INSTITUTION, isOperatorAccount, teachesCourse, type State } from "./state.ts";

const MIN_GROUP = 5;
/** The days of the active accounts in institution.usage-metrics.get. */
const USAGE_DAYS = 28;
/** The longest window of the action-log reads: 31 days, exactly 31 allowed. */
const ACTION_LOG_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
/** The header row of the extract (ACTION_LOG_EXPORT_COLUMNS of the contract). */
const ACTION_LOG_EXPORT_HEADER =
  "seq;at;actorKind;actorId;actorRole;actorGivenName;actorFamilyName;systemJob;action;subjectKind;subjectId;requestId;sessionId;deviceLabel";
/** The longest window of ops.events.get: 24 hours, exactly 24 allowed. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** The one invented institution of the fake. */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
const SESSION_ROLE_ORDER = [
  "institution_admin",
  "network_engineer",
  "mentor",
  "teacher",
  "student",
  "none",
] as const;
const CURSOR_KEYS = ["afterIssuedAt", "afterSessionId"];
const ZAGREB = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Zagreb",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
/** The Europe/Zagreb wall clock at `ms`: year, month (1-12), day, hour, minute, second. */
function zagrebParts(ms: number): [number, number, number, number, number, number] {
  const part = (parts: Intl.DateTimeFormatPart[], type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  const parts = ZAGREB.formatToParts(ms);
  return [
    part(parts, "year"),
    part(parts, "month"),
    part(parts, "day"),
    part(parts, "hour"),
    part(parts, "minute"),
    part(parts, "second"),
  ];
}
/** The offset of Europe/Zagreb from UTC at `ms`, in milliseconds (+1 h CET, +2 h CEST). */
function zagrebOffset(ms: number): number {
  const [y, mo, d, h, mi, s] = zagrebParts(ms);
  return Date.UTC(y, mo - 1, d, h, mi, s) - (ms - (ms % 1000));
}
/**
 * The instant of 00:00 in Europe/Zagreb on the given local date, as
 * `date::timestamp AT TIME ZONE 'Europe/Zagreb'` gives it. A month past 12
 * rolls into the next year. Zagreb never changes its offset at midnight, so
 * the offset of the candidate instant is the right one.
 */
function zagrebMidnight(year: number, month: number, day: number): Date {
  const wall = Date.UTC(year, month - 1, day);
  return new Date(wall - zagrebOffset(wall - zagrebOffset(wall)));
}
const shown = (count: number): 0 | number | null =>
  count > 0 && count < MIN_GROUP ? null : count - (count % MIN_GROUP);

const actionLogPage = (query: { from: string; to: string }) => {
  const from = Date.parse(query.from);
  const to = Date.parse(query.to);
  if (!(from < to) || to - from > ACTION_LOG_WINDOW_MS) return { error: "invalid_input" as const };
  return { status: 200 as const, body: { entries: [], next: null } };
};

// SRV-OP-SESIJE-UZIVO: the live sessions. Every signed-in session of the fake
// is live, in one invented institution, issued at the fake's now; the
// administrator stands in for the operator on the operator path as above. A
// cursor (both halves) reads past the one page the fake ever has.
type LiveBody = Operations["ops.sessions-live.get"]["success"]["body"];

function sessionsLive({
  state,
  account,
  header,
  query,
  now,
}: Pick<Context<"ops.sessions-live.get">, "state" | "account" | "header" | "query" | "now">):
  "unauthenticated" | "forbidden" | "invalid_input" | LiveBody {
  const site = header("sec-fetch-site");
  if (site !== undefined && site !== "same-origin") return "forbidden";
  if (account === null) return "unauthenticated";
  if (!isOperatorAccount(account)) return "forbidden";
  const keys = Object.keys(query);
  if (!(keys.length === 0 || (keys.length === 2 && CURSOR_KEYS.every((key) => key in query)))) {
    return "invalid_input";
  }
  const at = new Date(now).toISOString();
  const all = [...state.sessions.values()].flatMap((accountId, i) => {
    const owner = state.accounts.find((candidate) => candidate.id === accountId);
    if (owner === undefined) return [];
    const role: (typeof SESSION_ROLE_ORDER)[number] = owner.roles.includes("institution_admin")
      ? "institution_admin"
      : owner.roles.includes("network_engineer")
        ? "network_engineer"
        : owner.roles.includes("teacher")
          ? "teacher"
          : owner.roles.includes("student")
            ? "student"
            : "none";
    return [
      {
        sessionId: `00000000-0000-4000-8000-5e55${String(i + 1).padStart(8, "0")}`,
        issuedAt: at,
        lastSeenAt: at,
        userId: owner.id,
        role,
        institutionId: FAKE_INSTITUTION,
      },
    ];
  });
  const sessions = keys.length === 0 ? all.slice(0, 100) : [];
  const byRole = SESSION_ROLE_ORDER.map((role) => ({
    role,
    sessions: all.filter((session) => session.role === role).length,
  }));
  const last = sessions.at(-1);
  return {
    asOf: at,
    total: all.length,
    byRole,
    byInstitution:
      all.length === 0 ? [] : [{ institutionId: FAKE_INSTITUTION, sessions: all.length }],
    sessions,
    next:
      sessions.length === 100 && last !== undefined
        ? { afterIssuedAt: last.issuedAt, afterSessionId: last.sessionId }
        : null,
  };
}

// SRV-STANJE-APP: the application switch. The log lives as long as the fake
// runs, newest last; the state is the newest row (running, no message before
// the first switch). The administrator stands in for the operator as above.
type AppStateChange = Operations["ops.app-state.put"]["success"]["body"]["change"];
const APP_STATE_LOGS = new WeakMap<State, AppStateChange[]>();
const APP_STATE_CHANGES_PAGE = 50;
const REASON_MIN = 3;
const REASON_MAX = 500;
const MESSAGE_MAX = 280;
const appStateLog = (state: State): AppStateChange[] => {
  let log = APP_STATE_LOGS.get(state);
  if (log === undefined) APP_STATE_LOGS.set(state, (log = []));
  return log;
};
const publicAppState = (state: State) => {
  const last = appStateLog(state).at(-1);
  return last === undefined
    ? { state: "running" as const, message: null, changedAt: null }
    : { state: last.state, message: last.message, changedAt: last.changedAt };
};
/** Code points within bounds, no control character, no white space at either end. */
const validText = (text: string, min: number, max: number): boolean => {
  const length = [...text].length;
  return (
    length >= min &&
    length <= max &&
    text === text.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(text)
  );
};

export const OPS_HANDLERS: Handlers = {
  "platform.app-state.get": ({ state, query }) =>
    Object.keys((query as object | undefined) ?? {}).length > 0
      ? { error: "invalid_input" }
      : { status: 200, body: publicAppState(state) },
  "ops.app-state.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys((query as object | undefined) ?? {}).length > 0) {
      return { error: "invalid_input" };
    }
    return {
      status: 200,
      body: {
        current: publicAppState(state),
        changes: appStateLog(state).slice(-APP_STATE_CHANGES_PAGE).reverse(),
      },
    };
  },
  "ops.app-state.put": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    const message = body.message ?? null;
    if (
      !validText(body.reason, REASON_MIN, REASON_MAX) ||
      (message !== null && !validText(message, 1, MESSAGE_MAX))
    ) {
      return { error: "invalid_input" };
    }
    const log = appStateLog(state);
    const current = publicAppState(state);
    if (current.state === body.state && current.message === message) return { error: "conflict" };
    const change: AppStateChange = {
      changeId: log.length + 1,
      state: body.state,
      message,
      reason: body.reason,
      changedAt: now.toISOString(),
      actorId: account.id,
      actorInstitutionId: FAKE_INSTITUTION,
    };
    log.push(change);
    return { status: 200, body: { change: { ...change } } };
  },
  "ops.pilot-metrics.get": ({ state, account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const midnight = new Date(now);
    midnight.setUTCHours(0, 0, 0, 0);
    const recorded = state.works.filter(
      (work) =>
        work.state === "submitted" &&
        work.submittedAt !== null &&
        new Date(work.submittedAt) < midnight,
    ).length;
    return {
      status: 200,
      body: {
        asOf: midnight.toISOString(),
        minimumGroup: MIN_GROUP,
        submissions: { recorded: shown(recorded), notRecorded: 0 },
        // The fake signs every receipt at once: none is pending.
        receipts: { issued: shown(recorded), pending: 0 },
        helpRequests: { total: 0, saveProblems: 0 },
        receiptTime:
          recorded >= MIN_GROUP ? { p50Ms: 1200, p95Ms: 2500 } : { p50Ms: null, p95Ms: null },
      },
    };
  },
  // NF-O-POTROSNJA-SRV: the usage of the fake's one institution per month.
  // Seats are counted from the invented accounts (no allowance is bought in
  // the fake); the fake keeps no assistant ledger and no storage, so a month
  // has no requests and the database size is a fixed invented number.
  "ops.institution-usage.get": ({ state, account, header, params, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    // Like app.institution_usage: the month is a Zagreb calendar month and
    // asOf is a Zagreb midnight (the start of today, or of the next month),
    // given in UTC.
    const [nowYear, nowMonth, nowDay] = zagrebParts(now.getTime());
    const current = `${nowYear}-${String(nowMonth).padStart(2, "0")}`;
    const month = query.month ?? current;
    if (month > current) return { error: "invalid_input" };
    if (params.institutionSlug !== INSTITUTION.slug) return { error: "not_found" };
    const isCurrent = month === current;
    const [year, monthNo] = month.split("-").map(Number) as [number, number];
    const asOf = isCurrent
      ? zagrebMidnight(nowYear, nowMonth, nowDay)
      : zagrebMidnight(year, monthNo + 1, 1);
    const roles = ["student", "teacher", "network_engineer", "institution_admin"] as const;
    return {
      status: 200,
      body: {
        month,
        asOf: asOf.toISOString(),
        seats: isCurrent
          ? roles.map((role) => ({
              role,
              allowed: null,
              occupied: state.accounts.filter((a) =>
                role === "student"
                  ? a.roles.length === 0 || a.roles.includes(role)
                  : a.roles.includes(role),
              ).length,
            }))
          : null,
        assistant: { providers: [], refusedRequests: 0 },
        storage: {
          serverDatabaseBytes: isCurrent ? 52_428_800 : null,
          objectBytes: null,
          objectSource: "not_available",
        },
      },
    };
  },
  // DAN-843-1 (merged from main, F4-SYNC-SRV): the operator's read of the log.
  // The fake keeps no log chain, so a valid window is an empty page; the
  // administrator stands in for the operator as above, and the window keeps
  // the contract's bounds (from before to, at most 24 hours apart).
  "ops.events.get": ({ account, query }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    if (!(from < to) || to - from > WINDOW_MS) return { error: "invalid_input" };
    return { status: 200, body: { events: [], next: null } };
  },
  // KONZ-CITANJE-SRV (Ductus#2064): the reads of the action record. The fake
  // keeps no record, so a valid window is an empty page; the window keeps the
  // contract's bounds (from before to, at most 31 days apart). The
  // administrator stands in for the operator on the operator path.
  "ops.action-log.get": ({ account, query }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    return actionLogPage(query);
  },
  "institution.action-log.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    return actionLogPage(query);
  },
  "teacher.course-action-log.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const course = state.courses.find((c) => c.id === params.courseId.toLowerCase());
    if (course === undefined || !teachesCourse(course, account)) return { error: "not_found" };
    return actionLogPage(query);
  },
  "student.action-log.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    return actionLogPage(query);
  },
  // PRAVO-ZAPISNIK-IZVADAK: the administrator's extract as a CSV file; the fake
  // keeps no record, so a valid window is the header row alone.
  "institution.action-log-export.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    if (!(from < to) || to - from > ACTION_LOG_WINDOW_MS) return { error: "invalid_input" };
    const text = `\uFEFF${ACTION_LOG_EXPORT_HEADER}\r\n`;
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="zapisnik-radnji-${query.from.slice(0, 10)}-${query.to.slice(0, 10)}.csv"`,
      },
      body: new Blob([new TextEncoder().encode(text)], { type: "text/csv" }),
    };
  },
  // SRV-IZVJESCA-USTANOVE-CSV: the aggregate reports as a CSV file; the fake
  // has fewer than five invented students in any group, so a valid query is
  // the header row alone, as the real server answers for a small institution.
  "institution.reports-export.get": ({ account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (query.report === "mentor-workload" && query.week !== undefined) {
      return { error: "invalid_input" };
    }
    const columns =
      query.report === "mentor-workload"
        ? "programme;mentors;mentees;awaitingReview"
        : "week;programme;students;started;writing;submitted";
    const file =
      { activity: "izvjesce-aktivnost", totals: "izvjesce-ukupno" }[
        query.report as "activity" | "totals"
      ] ?? "izvjesce-mentori";
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="${file}-${new Date(now).toISOString().slice(0, 10)}.csv"`,
      },
      body: new Blob([new TextEncoder().encode(`\uFEFF${columns}\r\n`)], { type: "text/csv" }),
    };
  },
  // NF-O-VERZIJA-SRV: the build and its release; the fake is no build, so the
  // release is invented and the administrator stands in for the operator.
  "ops.status.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys((query as object | undefined) ?? {}).length > 0) {
      return { error: "invalid_input" };
    }
    return {
      status: 200,
      body: {
        // Invented: the fake is no build and follows no real version.
        apiVersion: "1.0.0",
        serverVersion: "0.0.0",
        minClientVersion: "1.0.0",
        release: { tag: null, commit: null, builtAt: null },
      },
    };
  },
  // NF-O-KOPIJE-SRV: the backups; the fake makes none, so everything is
  // invented and the administrator stands in for the operator.
  // OPR-CER-1-SRV: invented state of the certificates and records; one host
  // is within the warning window so the client can show the warning.
  "ops.certificates.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys((query as object | undefined) ?? {}).length > 0) {
      return { error: "invalid_input" };
    }
    return {
      status: 200,
      body: {
        checkedAt: "2026-12-21T12:00:00.000Z",
        warnDays: 30,
        certificates: [
          {
            host: "app.example.invalid",
            state: "ok",
            validTo: "2027-03-01T12:00:00.000Z",
            daysLeft: 70,
          },
          {
            host: "www.example.invalid",
            state: "expiring",
            validTo: "2027-01-10T12:00:00.000Z",
            daysLeft: 20,
          },
        ],
        domain: "example.invalid",
        dns: {
          state: "ok",
          addresses: ["192.0.2.10"],
          mail: [{ priority: 10, exchange: "mx.example.invalid" }],
          nameservers: ["ns1.example.invalid"],
          truncated: false,
        },
        spf: { state: "ok", record: "v=spf1 include:mail.example.invalid ~all" },
        dmarc: { state: "ok", policy: "none" },
        dkim: [{ selector: "zmail", state: "ok", keyBits: 2048 }],
      },
    };
  },
  "ops.backups.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    if (Object.keys((query as object | undefined) ?? {}).length > 0) {
      return { error: "invalid_input" };
    }
    return {
      status: 200,
      body: {
        lastSuccess: {
          at: "2026-12-11T03:15:00.000Z",
          bytes: 52428800,
          durationMs: 184000,
          databases: 3,
        },
        offsite: { state: "verified", at: "2026-12-11T03:15:00.000Z" },
        lastFailure: null,
        lastRestore: { at: "2026-12-01T04:00:00.000Z", ok: true, durationMs: 95000 },
      },
    };
  },
  // ARH-S7c: the operator's sign-in to Aplication_server; the fake keeps no
  // code, so the code and the address are invented and the administrator
  // stands in for the operator.
  "ops.aps-sign-in.get": ({ account, query }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperatorAccount(account)) return { error: "forbidden" };
    const params = (query as Record<string, unknown> | undefined) ?? {};
    const state = params.state;
    if (
      Object.keys(params).length !== 1 ||
      typeof state !== "string" ||
      !/^[A-Za-z0-9_-]{32,128}$/u.test(state)
    ) {
      return { error: "invalid_input" };
    }
    return {
      status: 303,
      headers: {
        location: `https://aps.example.invalid/prijava/operator?code=lazni-kod-aps-00000000000000000000000000001&state=${state}`,
      },
    };
  },
  // SRV-OP-SESIJE-UZIVO: the live sessions (sessionsLive below).
  "ops.sessions-live.get": (ctx) => {
    const answer = sessionsLive(ctx);
    return typeof answer === "string" ? { error: answer } : { status: 200, body: answer };
  },
  // PIL-KORISTENJE-SRV: the administrator's usage numbers. Only an account with
  // the institution_admin role reads (401 is unauthorized, as the other
  // institution routes). The fake keeps no history of sessions, so every day
  // is 0; the flows come from the invented works before the start of today
  // (UTC here) and keep the real rule: 1 to 4 null, the rest rounded down.
  // SRV-MENTOR-OPTEREC: the mentor workload. Only an account with the
  // institution_admin role reads. Every teacher and every mentor of the one
  // invented institution, by name; the fake records no review mark, so every
  // submitted work of a mentorship waits.
  "institution.mentor-workload.get": ({ state, account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const mentors = state.accounts
      .filter(
        (candidate) =>
          candidate.roles.includes("teacher") ||
          state.mentorships.some((m) => m.mentorId === candidate.id),
      )
      .sort(
        (a, b) =>
          a.familyName.localeCompare(b.familyName, "hr") ||
          a.givenName.localeCompare(b.givenName, "hr") ||
          a.id.localeCompare(b.id),
      )
      .map((mentor) => {
        const own = state.mentorships.filter((m) => m.mentorId === mentor.id);
        const waiting = own.filter((m) =>
          state.works.some(
            (work) =>
              work.assignmentId === m.assignmentId &&
              work.studentId === m.studentId &&
              work.state === "submitted",
          ),
        );
        return {
          mentorId: mentor.id,
          name: { givenName: mentor.givenName, familyName: mentor.familyName },
          mentees: new Set(own.map((m) => m.studentId)).size,
          awaitingReview: waiting.length,
        };
      });
    return { status: 200, body: { asOf: new Date(now).toISOString(), mentors } };
  },
  "institution.usage-metrics.get": ({ state, account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const midnight = new Date(now);
    midnight.setUTCHours(0, 0, 0, 0);
    const active = Array.from({ length: USAGE_DAYS }, (_, i) => ({
      day: new Date(midnight.getTime() - (USAGE_DAYS - i) * 86_400_000).toISOString().slice(0, 10),
      byRole: SESSION_ROLE_ORDER.map((role) => ({ role, users: 0 })),
    }));
    const students = state.accounts.filter(
      (candidate) => candidate.roles.length === 1 && candidate.roles[0] === "student",
    );
    const works = state.works.filter((work) => students.some((s) => s.id === work.studentId));
    const owners = (keep: (work: (typeof works)[number]) => boolean) =>
      new Set(works.filter(keep).map((work) => work.studentId)).size;
    const submitted = (work: (typeof works)[number]) =>
      work.state === "submitted" &&
      work.submittedAt !== null &&
      new Date(work.submittedAt) < midnight;
    const flow = <T extends string>(steps: readonly T[], counts: readonly number[]) =>
      steps.map((step, i) => ({
        step,
        reached: shown(counts[i]!),
        stoppedAfter: i + 1 < counts.length ? shown(counts[i]! - counts[i + 1]!) : null,
      }));
    const opened = owners(() => true);
    const wrote = owners((work) => work.revision > 0);
    const handedIn = owners((work) => work.revision > 0 && submitted(work));
    const submittedWorks = works.filter(submitted).length;
    return {
      status: 200,
      body: {
        asOf: midnight.toISOString(),
        minimumGroup: MIN_GROUP,
        active,
        flows: {
          student: flow(["signed_in", "opened_assignment", "writing", "submitted"] as const, [
            students.length,
            opened,
            wrote,
            handedIn,
          ]),
          // The fake records no review, feedback or grade.
          teacher: flow(["submitted", "reviewed", "feedback", "graded"] as const, [
            submittedWorks,
            0,
            0,
            0,
          ]),
        },
      },
    };
  },
  // An institution route answers 401 as unauthorized, as institution.admin-actions.get.
  "institution.sessions-live.get": (ctx) => {
    const answer = sessionsLive(ctx);
    if (answer === "unauthenticated") return { error: "unauthorized" };
    return typeof answer === "string" ? { error: answer } : { status: 200, body: answer };
  },
};
