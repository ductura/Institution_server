// SRV-1906 (plan P-D6): the operator's pilot numbers in the dev fake. The fake
// has no operator list and no second factor (step 8 of the real server), so
// an administrator stands in for the operator (`operater`, demo-operater of
// db/main/local/seed.sql, or `administrator`); every other account
// gets 403. Counts come from the invented works and keep the real rule: a
// count from 1 to 4, or one derivable from the published ones, is null, and a
// shown count is rounded down to a multiple of five.
import type { Operations } from "../../contracts/index.ts";

import type { Context, Handlers } from "./server.ts";

const MIN_GROUP = 5;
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
const shown = (count: number): 0 | number | null =>
  count > 0 && count < MIN_GROUP ? null : count - (count % MIN_GROUP);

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
  if (!account.roles.includes("institution_admin")) return "forbidden";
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

export const OPS_HANDLERS: Handlers = {
  "ops.pilot-metrics.get": ({ state, account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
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
  // DAN-843-1 (merged from main, F4-SYNC-SRV): the operator's read of the log.
  // The fake keeps no log chain, so a valid window is an empty page; the
  // administrator stands in for the operator as above, and the window keeps
  // the contract's bounds (from before to, at most 24 hours apart).
  "ops.events.get": ({ account, query }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    if (!(from < to) || to - from > WINDOW_MS) return { error: "invalid_input" };
    return { status: 200, body: { events: [], next: null } };
  },
  // NF-O-VERZIJA-SRV: the build and its release; the fake is no build, so the
  // release is invented and the administrator stands in for the operator.
  "ops.status.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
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
  // SRV-OP-SESIJE-UZIVO: the live sessions (sessionsLive below).
  "ops.sessions-live.get": (ctx) => {
    const answer = sessionsLive(ctx);
    return typeof answer === "string" ? { error: answer } : { status: 200, body: answer };
  },
  // An institution route answers 401 as unauthorized, as institution.admin-actions.get.
  "institution.sessions-live.get": (ctx) => {
    const answer = sessionsLive(ctx);
    if (answer === "unauthenticated") return { error: "unauthorized" };
    return typeof answer === "string" ? { error: answer } : { status: 200, body: answer };
  },
};
