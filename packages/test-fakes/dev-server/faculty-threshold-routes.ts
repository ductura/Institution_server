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
// R-122: a teacher of a course narrows which kinds its works are compared for; a
// submitted work keeps the list of its submission.
import { analyticsShown } from "./course-analytics-routes.ts";
import {
  FAKE_ORIGIN_KINDS_WITH_UNKNOWN,
  FAKE_ORIGIN_SHARES,
  fakeOriginShares,
  type FakeOriginKind,
} from "./origin-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf, teachesCourse, type Account, type State } from "./state.ts";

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
type CourseKind = Exclude<FakeOriginKind, "typed" | "unknown_input">;
type CourseKinds = CourseKind[] | null;
/** Every list of a course so far with its time, oldest first (R-122). */
const courseLists = new WeakMap<State, { at: string; courseId: string; kinds: CourseKinds }[]>();
/** The list of the course now, or the one that held at a time; null while it is not narrowed. */
function courseKindsOf(state: State, courseId: string | undefined, at?: string): CourseKinds {
  return (
    courseLists
      .get(state)
      ?.findLast((entry) => entry.courseId === courseId && (at === undefined || entry.at <= at))
      ?.kinds ?? null
  );
}
const narrowed = (thresholds: Threshold[], kinds: CourseKinds): Threshold[] =>
  thresholds.filter(({ origin }) => kinds === null || kinds.some((kind) => kind === origin));
function courseTaughtBy(state: State, account: Account, courseId: string): string | null {
  const course = state.courses.find((entry) => entry.id === courseId);
  return course !== undefined && teachesCourse(course, account) ? course.id : null;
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
  const courseId = state.assignments.find((entry) => entry.id === work.assignmentId)?.courseId;
  const now = narrowed(kept.get(state) ?? [], courseKindsOf(state, courseId));
  const submittedAt =
    work.submittedAt ??
    state.workReturns.findLast((entry) => entry.documentId === documentId && !entry.closed)
      ?.submittedAt;
  const then = past.get(state)?.findLast((entry) => entry.at <= (submittedAt ?? ""));
  const thresholds =
    submittedAt === undefined
      ? now
      : narrowed(then?.thresholds ?? [], courseKindsOf(state, courseId, submittedAt));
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
  "teacher.course-origin-threshold-kinds.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const courseId = courseTaughtBy(state, account, params.courseId);
    if (courseId === null) return { error: "not_found" };
    return { status: 200, body: { courseId, kinds: courseKindsOf(state, courseId) } };
  },
  "teacher.course-origin-threshold-kinds.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const courseId = courseTaughtBy(state, account, params.courseId);
    if (courseId === null) return { error: "not_found" };
    // The contract cannot say it in a request: a kind named twice is 422.
    if (new Set(body.kinds).size !== (body.kinds?.length ?? 0)) return { error: "invalid_input" };
    const kinds = body.kinds?.toSorted((a, b) => SEVEN.indexOf(a) - SEVEN.indexOf(b)) ?? null;
    courseLists.set(state, [
      ...(courseLists.get(state) ?? []),
      { at: new Date().toISOString(), courseId, kinds },
    ]);
    return { status: 200, body: { courseId, kinds } };
  },
};
