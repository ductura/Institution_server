// The thresholds of a faculty on the dev fake server
// (institution.origin-thresholds.get, institution.origin-threshold.put and .delete,
// work.origin-thresholds.get,
// SRV-1111). Only the administrator reads or replaces the thresholds; there are
// none until one is written (no defaults), and the set lives per fake state.
// The comparison is answered to the owner and the readers of a work alike, from
// the shares of origin-routes. The real rules are
// app.origin_thresholds_put and app.work_origin_threshold_status.
// NF-ORIG-SEDMA-VRSTA: the second version (...-second.*) knows unknown_input;
// the first never lists or compares it. D-343, D-345: unknown_input and typed
// hold no threshold (422 for the administrator, after the role; removing one is
// 204), so none is ever kept here, and both versions compare with the shares of
// the seven. R-155: a submitted work, also a returned one, is compared with the
// thresholds that held at its submission; the fake keeps every set with its time.
import { analyticsShown } from "./course-analytics-routes.ts";
import {
  FAKE_ORIGIN_KINDS_WITH_UNKNOWN,
  FAKE_ORIGIN_SHARES,
  fakeOriginShares,
  type FakeOriginKind,
} from "./origin-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type Account, type State } from "./state.ts";

type Threshold<Kind extends FakeOriginKind = FakeOriginKind> = {
  origin: Kind;
  thresholdPercent: number;
  strictness: "hard" | "soft";
};
type Six = (typeof FAKE_ORIGIN_SHARES)[number]["kind"];

const kept = new WeakMap<State, Threshold[]>();
/** Every set so far with its time, oldest first (R-155). */
const past = new WeakMap<State, { at: string; thresholds: Threshold[] }[]>();
function keep(state: State, thresholds: Threshold[]) {
  kept.set(state, thresholds);
  past.set(state, [...(past.get(state) ?? []), { at: new Date().toISOString(), thresholds }]);
}
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const SEVEN: readonly FakeOriginKind[] = FAKE_ORIGIN_KINDS_WITH_UNKNOWN;
const SIX: readonly Six[] = FAKE_ORIGIN_SHARES.map((share) => share.kind);

const WITHOUT_THRESHOLD: ReadonlySet<FakeOriginKind> = new Set(["typed", "unknown_input"]);

function kindIn<Kind extends FakeOriginKind>(
  kinds: readonly Kind[],
  value: unknown,
): Kind | undefined {
  return kinds.find((kind) => kind === value);
}

function listOf<Kind extends FakeOriginKind>(
  state: State,
  account: Account | null,
  query: object,
  kinds: readonly Kind[],
) {
  if (account === null) return { error: "unauthorized" as const };
  if (!isAdmin(account)) return { error: "forbidden" as const };
  if (Object.keys(query).length > 0) return { error: "invalid_input" as const };
  const thresholds = (kept.get(state) ?? []).filter((threshold): threshold is Threshold<Kind> =>
    kinds.some((kind) => kind === threshold.origin),
  );
  return { status: 200 as const, body: { thresholds } };
}

function putOf(
  state: State,
  account: Account | null,
  value: unknown,
  body: { thresholdPercent: number; strictness: "hard" | "soft" },
  kinds: readonly FakeOriginKind[],
) {
  if (account === null) return { error: "unauthorized" as const };
  if (!isAdmin(account)) return { error: "forbidden" as const };
  const origin = kindIn(kinds, value);
  if (origin === undefined || WITHOUT_THRESHOLD.has(origin)) {
    return { error: "invalid_input" as const };
  }
  const next: Threshold = {
    origin,
    thresholdPercent: body.thresholdPercent,
    strictness: body.strictness,
  };
  const before = kept.get(state) ?? [];
  const was = before.find((threshold) => threshold.origin === origin);
  const changed =
    was?.thresholdPercent !== next.thresholdPercent || was?.strictness !== next.strictness;
  if (changed)
    keep(
      state,
      [...before.filter((threshold) => threshold.origin !== origin), next].sort(
        (a, b) => SEVEN.indexOf(a.origin) - SEVEN.indexOf(b.origin),
      ),
    );
  return { status: 200 as const, body: { changed } };
}

function removeOf(
  state: State,
  account: Account | null,
  value: unknown,
  kinds: readonly FakeOriginKind[],
) {
  if (account === null) return { error: "unauthorized" as const };
  if (!isAdmin(account)) return { error: "forbidden" as const };
  const origin = kindIn(kinds, value);
  if (origin === undefined) return { error: "invalid_input" as const };
  const before = kept.get(state) ?? [];
  if (before.some((threshold) => threshold.origin === origin))
    keep(
      state,
      before.filter((threshold) => threshold.origin !== origin),
    );
  return { status: 204 as const };
}

function compareOf<Kind extends FakeOriginKind>(
  state: State,
  account: Account | null,
  documentId: string,
  kinds: readonly Kind[],
) {
  if (account === null) return { error: "unauthorized" as const };
  const work = state.works.find((w) => w.documentId === documentId);
  if (work === undefined || readerOf(state, work, account) === null) {
    return { error: "not_found" as const };
  }
  // EF-217: the comparison is part of the composition the teacher may switch off.
  if (!analyticsShown(state, work, "origin_composition")) return { error: "not_found" as const };
  const shares = fakeOriginShares(state, work.documentId, false);
  const now = kept.get(state) ?? [];
  const submittedAt =
    work.submittedAt ??
    state.workReturns.findLast((entry) => entry.documentId === documentId && !entry.closed)
      ?.submittedAt;
  const then = past.get(state)?.findLast((entry) => entry.at <= (submittedAt ?? ""));
  const thresholds = submittedAt === undefined ? now : (then?.thresholds ?? []);
  const rules =
    submittedAt === undefined
      ? { basis: "current" as const }
      : {
          basis: "submission" as const,
          changedSince: JSON.stringify(thresholds) !== JSON.stringify(now),
        };
  const comparison = thresholds
    .filter((threshold): threshold is Threshold<Kind> =>
      kinds.some((kind) => kind === threshold.origin),
    )
    .map((threshold) => {
      const share = shares.find((part) => part.kind === threshold.origin)!.percent;
      const exceeded = share > threshold.thresholdPercent;
      const answer: "in_line" | "for_review" | "exceeded" = !exceeded
        ? "in_line"
        : threshold.strictness === "hard"
          ? "exceeded"
          : "for_review";
      return {
        origin: threshold.origin,
        state: answer,
        measuredPercent: share,
        thresholdPercent: threshold.thresholdPercent,
      };
    });
  return { status: 200 as const, body: { comparison, rules } };
}

export const FACULTY_THRESHOLD_HANDLERS: Handlers = {
  "institution.origin-thresholds.get": ({ state, account, query }) =>
    listOf(state, account, query, SIX),
  "institution.origin-threshold.put": ({ state, account, params, body }) =>
    putOf(state, account, params.origin, body, SIX),
  "institution.origin-threshold.delete": ({ state, account, params }) =>
    removeOf(state, account, params.origin, SIX),
  "work.origin-thresholds.get": ({ state, account, params }) =>
    compareOf(state, account, params.documentId, SIX),
  "institution.origin-thresholds-second.get": ({ state, account, query }) =>
    listOf(state, account, query, SEVEN),
  "institution.origin-threshold-second.put": ({ state, account, params, body }) =>
    putOf(state, account, params.origin, body, SEVEN),
  "institution.origin-threshold-second.delete": ({ state, account, params }) =>
    removeOf(state, account, params.origin, SEVEN),
  "work.origin-thresholds-second.get": ({ state, account, params }) =>
    compareOf(state, account, params.documentId, SEVEN),
};
