// SRV-MENTOR-OPTEREC: the shape of the mentor workload an institution's
// administrator reads (db/main/migrations/20261222210000_mentor_workload.sql).
// The database decides who reads and counts; this module only accepts its
// answer when every row is whole and refuses anything else, so a broken or
// widened answer never reaches the caller. It keeps the database's order (by
// name, never by the counts) and adds nothing.

/** The most mentors one answer carries; an institution has far fewer teachers. */
export const MENTOR_WORKLOAD_LIMIT = 10_000;

/** The largest count PostgreSQL's integer holds. */
const MAX_COUNT = 2_147_483_647;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The keys of one row of the database's answer, exactly. */
const ROW_KEYS = ["asOf", "awaitingReview", "familyName", "givenName", "mentees", "mentorId"];

export type MentorName = { readonly givenName: string; readonly familyName: string };

export type MentorWorkloadEntry = {
  readonly mentorId: string;
  readonly name: MentorName | null;
  readonly mentees: number;
  readonly awaitingReview: number;
};

export type MentorWorkload = {
  readonly asOf: Date;
  readonly mentors: readonly MentorWorkloadEntry[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;

/** 1 to 255 code points, as identity.person_name allows. */
const isNamePart = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && [...value].length <= 255;

const instantOf = (value: unknown): number | null => {
  if (typeof value !== "string" || value.length === 0) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
};

const entryOf = (raw: unknown, asOf: number): MentorWorkloadEntry | null => {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw).sort();
  if (keys.length !== ROW_KEYS.length || keys.some((key, i) => key !== ROW_KEYS[i])) return null;
  const { mentorId, givenName, familyName, mentees, awaitingReview } = raw;
  if (instantOf(raw.asOf) !== asOf) return null;
  if (typeof mentorId !== "string" || !UUID.test(mentorId)) return null;
  if (!isCount(mentees) || !isCount(awaitingReview)) return null;
  // A work waits only for a mentor who mentors its student.
  if (awaitingReview > 0 && mentees === 0) return null;
  if (givenName === null && familyName === null) {
    return { mentorId, name: null, mentees, awaitingReview };
  }
  if (!isNamePart(givenName) || !isNamePart(familyName)) return null;
  return { mentorId, name: { givenName, familyName }, mentees, awaitingReview };
};

/**
 * The database's answer as the workload, or null when it is not whole: an
 * instant that does not parse, a row whose instant differs from the answer's,
 * a key missing or extra, an id that is not a lowercase UUID, a count that is
 * not a non-negative integer, a work waiting for a mentor without students,
 * half a name, a mentor twice, or more rows than MENTOR_WORKLOAD_LIMIT.
 */
export function parseMentorWorkload(value: unknown): MentorWorkload | null {
  if (!isRecord(value)) return null;
  const asOf = instantOf(value.asOf);
  if (asOf === null) return null;
  // json_agg over no row is null: an institution without mentors.
  const rows = value.mentors === null ? [] : value.mentors;
  if (!Array.isArray(rows) || rows.length > MENTOR_WORKLOAD_LIMIT) return null;
  const seen = new Set<string>();
  const mentors: MentorWorkloadEntry[] = [];
  for (const raw of rows) {
    const entry = entryOf(raw, asOf);
    if (entry === null || seen.has(entry.mentorId)) return null;
    seen.add(entry.mentorId);
    mentors.push(entry);
  }
  return { asOf: new Date(asOf), mentors };
}
