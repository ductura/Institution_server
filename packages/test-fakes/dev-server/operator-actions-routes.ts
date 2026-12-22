// NF-O-DNEVNIK-SRV in the dev fake: the log of the operator's actions. The
// fake has no operator list, so an institution administrator stands in for
// the operator (as in ops-alarm-board-routes.ts), and every account belongs to
// the one invented institution. One onboarding of that institution is there
// from the start; every acknowledged alarm of the board adds one row, as the
// trigger on the operator's journal does. All values are invented.
import { isOperatorAccount, type State } from "./state.ts";
import type { Context, Handlers, Reply } from "./server.ts";

/** The one invented institution of the fake (as in ops-routes.ts). */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
const NO_STORE = { "cache-control": "no-store" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sameOrigin = (site: string | undefined): boolean =>
  site === undefined || site === "same-origin";

const ONBOARDING = {
  entryId: "00000000-0000-4000-8000-d0d000000001",
  operatorId: "00000000-0000-4000-8000-0000000000f1",
  action: "institution_onboarding",
  outcome: "succeeded",
  at: "2026-12-01T09:00:00.000Z",
  institutionId: FAKE_INSTITUTION,
} as const;

/** Every row, newest first: the alarms from the board's journal, then the onboarding. */
function rowsOf(state: State) {
  const alarms = state.opsJournal
    .filter((entry) => entry.kind === "alarm_acknowledged")
    .map((entry) => ({
      entryId: entry.entryId,
      operatorId: entry.operatorId,
      action: "alarm" as const,
      outcome: "succeeded" as const,
      at: entry.at,
      institutionId: null,
    }));
  return [...alarms.reverse(), { ...ONBOARDING }];
}

// Shared by both versions of the route; the second takes every query the first does.
const operatorLog = ({
  state,
  account,
  header,
  query,
}: Pick<
  Context<"ops.operator-actions-second.get">,
  "state" | "account" | "header" | "query"
>): Reply<"ops.operator-actions.get"> => {
  if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
  if (account === null) return { error: "unauthenticated" };
  if (!isOperatorAccount(account)) return { error: "forbidden" };
  const names = Object.keys(query);
  if (names.some((name) => name !== "institutionId")) return { error: "invalid_input" };
  const institutionId = query.institutionId;
  if (institutionId !== undefined && !UUID.test(institutionId)) {
    return { error: "invalid_input" };
  }
  if (institutionId !== undefined && institutionId !== FAKE_INSTITUTION) {
    return { error: "not_found" };
  }
  const entries = rowsOf(state).filter(
    (row) => institutionId === undefined || row.institutionId === institutionId,
  );
  return { status: 200, headers: NO_STORE, body: { entries, truncated: false } };
};

// Shared by both versions of the route; the second takes every query the first does.
const institutionLog = ({
  state,
  account,
  header,
  query,
}: Pick<
  Context<"institution.operator-actions-second.get">,
  "state" | "account" | "header" | "query"
>): Reply<"institution.operator-actions.get"> => {
  if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
  if (account === null) return { error: "unauthorized" };
  if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
  if (Object.keys(query).length > 0) return { error: "invalid_input" };
  const entries = rowsOf(state).flatMap((row) =>
    row.institutionId === FAKE_INSTITUTION ? [{ ...row, institutionId: FAKE_INSTITUTION }] : [],
  );
  return { status: 200, headers: NO_STORE, body: { entries, truncated: false } };
};

export const OPERATOR_ACTIONS_HANDLERS: Handlers = {
  "ops.operator-actions.get": operatorLog,
  // ARH-S9d: the second version; the fake makes no row of the kinds only it names.
  "ops.operator-actions-second.get": operatorLog,
  "institution.operator-actions.get": institutionLog,
  "institution.operator-actions-second.get": institutionLog,
};
