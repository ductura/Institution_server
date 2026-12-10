import type { WithActor } from "../database/with-actor.ts";

/**
 * DAN-380 (M2.9-P01; contract on #1091, c.6722796115): thin calls to the
 * accommodation mark RPCs (D-50). The database decides who may and when (the
 * student of the work for themselves, nothing after their submission request);
 * here only the shape of the input is checked and the ZD codes are named. No
 * log line here carries the mark or a kind.
 *
 * NF-PRAVEDNOST (owner's extension of 8. 12. 2026., Ductus#2064): the mark
 * also carries the kinds of the accommodation, a closed list and nothing else
 * (no reason, note or diagnosis text; 20261221960000). They are read by exactly
 * the readers of the mark, and the view of the evidence takes them into
 * account through one fixed table (ACCOMMODATION_CONSIDERATIONS): a signal of
 * the writing process that a kind explains is shown as expected with the
 * accommodation instead of on its own. The evidence itself is never changed,
 * hidden or shortened, and pasted text is never explained by any kind.
 */

/** The kinds of an accommodation, in the one order in which they are stored and answered. */
export const ACCOMMODATION_KINDS = [
  "dictation",
  "screen_reader",
  "dyslexia",
  "non_native_language",
] as const;
export type AccommodationKind = (typeof ACCOMMODATION_KINDS)[number];

/**
 * Signals of the writing process that the view of the evidence can list on
 * their own for the teacher (process summary, autotyper flag, rhythm of input).
 */
export const EVIDENCE_SIGNALS = [
  "large_insertions",
  "uniform_rhythm",
  "long_pauses",
  "many_revisions",
  "pasted_text",
] as const;
export type EvidenceSignal = (typeof EVIDENCE_SIGNALS)[number];

/**
 * Which signals each kind explains. Dictation software inserts whole
 * sentences at once and may type them at an even pace; a screen reader and
 * dyslexia mean listening back, longer pauses and many small corrections, as
 * does writing in a language that is not the writer's first. No kind explains
 * pasted text: the accommodation never hides where text came from.
 */
export const ACCOMMODATION_CONSIDERATIONS: ReadonlyMap<
  AccommodationKind,
  readonly EvidenceSignal[]
> = new Map<AccommodationKind, readonly EvidenceSignal[]>([
  ["dictation", ["large_insertions", "uniform_rhythm"]],
  ["screen_reader", ["long_pauses", "many_revisions"]],
  ["dyslexia", ["long_pauses", "many_revisions"]],
  ["non_native_language", ["long_pauses", "many_revisions"]],
]);

/** The signals the kinds explain, each once, in the order of EVIDENCE_SIGNALS. */
export function evidenceConsiderations(kinds: readonly AccommodationKind[]): EvidenceSignal[] {
  const explained = new Set(kinds.flatMap((kind) => ACCOMMODATION_CONSIDERATIONS.get(kind) ?? []));
  return EVIDENCE_SIGNALS.filter((signal) => explained.has(signal));
}

/** How the view shows one observed signal: on its own, or as expected with the accommodation. */
export type EvidenceSignalReading = {
  readonly signal: EvidenceSignal;
  readonly shown: "listed" | "expectedWithAccommodation";
};

/**
 * The reading of every observed signal, in the order given and none left out:
 * the kinds only change how a signal is framed, never whether it is shown.
 */
export function readEvidenceSignals(
  observed: readonly EvidenceSignal[],
  kinds: readonly AccommodationKind[],
): EvidenceSignalReading[] {
  const explained = new Set(evidenceConsiderations(kinds));
  return observed.map((signal) => ({
    signal,
    shown: explained.has(signal) ? "expectedWithAccommodation" : "listed",
  }));
}

const isKind = (value: unknown): value is AccommodationKind =>
  typeof value === "string" && (ACCOMMODATION_KINDS as readonly string[]).includes(value);

/**
 * A list of kinds as the database stores it: known kinds, each once, in the
 * order of ACCOMMODATION_KINDS; null for anything else.
 */
export function kindsInOrder(value: unknown): AccommodationKind[] | null {
  if (!Array.isArray(value) || !value.every(isKind)) return null;
  const ordered = ACCOMMODATION_KINDS.filter((kind) => value.includes(kind));
  return ordered.length === value.length && ordered.every((kind, i) => kind === value[i])
    ? ordered
    : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type WorkAccommodationRefusal =
  "unauthorized" | "forbidden" | "conflict" | "invalidInput" | "unavailable";
/** A mark as answered: yes or no, and the kinds of a marked work ([] for an unmarked one). */
export type WorkAccommodationMark = {
  kind: "ok";
  marked: boolean;
  kinds: AccommodationKind[];
};
export type WorkAccommodationRead =
  WorkAccommodationMark | { kind: "unauthorized" | "notFound" | "unavailable" };
export type WorkAccommodationWrite = WorkAccommodationMark | { kind: WorkAccommodationRefusal };

function refusalOf(error: unknown, what: string): { kind: WorkAccommodationRefusal } {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "ZD401") return { kind: "unauthorized" };
  if (code === "ZD403") return { kind: "forbidden" };
  if (code === "ZD409") return { kind: "conflict" };
  if (code === "ZD422") return { kind: "invalidInput" };
  console.error(
    "work accommodation call failed",
    what,
    typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "unknown",
  );
  return { kind: "unavailable" };
}

/**
 * The row of a read: no live session is unauthorized (the client signs in
 * again), a work the caller may not see is notFound, a broken answer throws.
 */
/**
 * A refused read: an ended session (ZD401, raised before any row) is
 * unauthorized, a broken answer unavailable, and every other refusal notFound,
 * so a read never tells a work it may not see from one that does not exist.
 */
function readRefusalOf(error: unknown): WorkAccommodationRead {
  const { kind } = refusalOf(error, "read");
  return kind === "unauthorized" || kind === "unavailable" ? { kind } : { kind: "notFound" };
}

type MarkRow = { live: unknown; marked: unknown; kinds: unknown };

function outcomeOf(row: MarkRow | undefined): WorkAccommodationRead {
  if (row?.live === false) return { kind: "unauthorized" };
  if (row?.live !== true) throw new Error("invalid work accommodation");
  if (row.marked === null && row.kinds === null) return { kind: "notFound" };
  if (typeof row.marked !== "boolean") throw new Error("invalid work accommodation");
  const kinds = kindsInOrder(row.kinds);
  // Both answers come from the same reader rule: one without the other, or a
  // kind on an unmarked work, is a broken answer, never shown.
  if (kinds === null || (!row.marked && kinds.length > 0)) {
    throw new Error("invalid work accommodation");
  }
  return { kind: "ok", marked: row.marked, kinds };
}

/** Whether one work is marked, for its student or a teacher of the work; notFound for anyone else. */
export async function readWorkAccommodation(
  token: string | null,
  withActor: WithActor,
  assignmentId: string,
  studentId: string,
): Promise<WorkAccommodationRead> {
  if (!UUID.test(assignmentId) || !UUID.test(studentId)) return { kind: "notFound" };
  try {
    const value = await withActor(
      token,
      async (tx) =>
        // app.current_actor() is not a set: without a session it is one row
        // of nulls, so live is its user_id and the read runs only beside one.
        (
          await tx.query<MarkRow>(
            "SELECT (SELECT user_id IS NOT NULL FROM app.current_actor()) AS live, (SELECT institution.work_accommodation($1, $2) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS marked, (SELECT institution.work_accommodation_kinds($1, $2) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS kinds",
            [assignmentId, studentId],
          )
        ).rows[0],
    );
    return outcomeOf(value);
  } catch (error) {
    // A refused read looks like a missing work: nothing tells the caller which.
    return readRefusalOf(error);
  }
}

/**
 * F4-PM2-R08-SRV: whether the caller's own work is marked. The student is the
 * session's person, read in the same statement, so no id comes from outside;
 * a closed session is unauthorized, as for every read.
 */
export async function readOwnWorkAccommodation(
  token: string | null,
  withActor: WithActor,
  assignmentId: string,
): Promise<WorkAccommodationRead> {
  if (!UUID.test(assignmentId)) return { kind: "notFound" };
  try {
    const value = await withActor(
      token,
      async (tx) =>
        (
          await tx.query<MarkRow>(
            "SELECT (SELECT user_id IS NOT NULL FROM app.current_actor()) AS live, (SELECT institution.work_accommodation($1, a.user_id) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS marked, (SELECT institution.work_accommodation_kinds($1, a.user_id) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS kinds",
            [assignmentId],
          )
        ).rows[0],
    );
    return outcomeOf(value);
  } catch (error) {
    return readRefusalOf(error);
  }
}

/**
 * The caller marks or unmarks their own work; answers the mark in force
 * afterwards. With `kinds` the kinds of the mark are set too ([] keeps the
 * mark without a kind); without it the kinds in force stay, so a client that
 * only marks never erases them. Unmarking with a kind is invalid input.
 */
export async function setWorkAccommodation(
  token: string | null,
  withActor: WithActor,
  assignmentId: string,
  marked: boolean,
  kinds?: readonly unknown[],
): Promise<WorkAccommodationWrite> {
  if (!UUID.test(assignmentId)) return { kind: "forbidden" };
  if (typeof marked !== "boolean") return { kind: "invalidInput" };
  // The list goes to the database as given: it refuses a bad one (ZD422) only
  // after the caller is known to be the student of the work, so a refusal
  // never tells another caller more than ZD403 would. Anything but a string
  // goes as "", which no kind is, so it meets the same refusal.
  const list =
    kinds === undefined ? null : kinds.map((kind) => (typeof kind === "string" ? kind : ""));
  try {
    const value = await withActor(
      token,
      async (tx) =>
        (
          await tx.query<{ kinds: unknown }>(
            "SELECT institution.set_work_accommodation_kinds($1, $2, $3::text[]) AS kinds",
            [assignmentId, marked, list],
          )
        ).rows[0]?.kinds,
    );
    const answered = kindsInOrder(value);
    if (answered === null || (!marked && answered.length > 0)) {
      throw new Error("invalid work accommodation");
    }
    return { kind: "ok", marked, kinds: answered };
  } catch (error) {
    return refusalOf(error, "change");
  }
}
