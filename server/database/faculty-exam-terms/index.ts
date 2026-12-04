// SRV-ED-ROK-FAKULTETA: the database port of the faculty's exam terms
// (20261221570000_rok_fakulteta.sql). A confirmed administrator of the
// institution lists, adds and withdraws the terms of the own institution
// through three definer functions; the institution, the author and the time
// come from the session and the database clock. The checks here are the
// table's own (institution.is_exam_term_name, institution.is_exam_term_source
// and the range of days), so an input they refuse never reaches the database.
import type { WithActor } from "../index.ts";

/** The longest name, in characters (code points), as the table's check. */
export const EXAM_TERM_NAME_LIMIT = 120;
/** The longest source link, as the table's check. */
export const EXAM_TERM_SOURCE_LIMIT = 2048;

export type ExamTermInput = {
  readonly name: string;
  /** A day as YYYY-MM-DD. */
  readonly startsOn: string;
  readonly sourceUrl: string;
};

export type ExamTerm = ExamTermInput & {
  readonly termId: string;
  readonly addedAt: string;
};

export type ExamTermRefusal =
  "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";

export type ExamTermResult<T> =
  { readonly status: "ok"; readonly value: T } | { readonly status: ExamTermRefusal };

/** A control character (C0, DEL or C1) or a bidi control or isolate. */
function isRefused(point: number): boolean {
  return (
    point <= 0x1f ||
    (point >= 0x7f && point <= 0x9f) ||
    (point >= 0x202a && point <= 0x202e) ||
    (point >= 0x2066 && point <= 0x2069)
  );
}

/** The name as institution.is_exam_term_name accepts it. */
export function isExamTermName(name: unknown): name is string {
  if (
    typeof name !== "string" ||
    name.trim() !== name ||
    /[\uD800-\uDFFF]/u.test(name) ||
    name.normalize("NFC") !== name
  )
    return false;
  const points = [...name];
  if (points.length < 1 || points.length > EXAM_TERM_NAME_LIMIT) return false;
  return points.every((point) => !isRefused(point.codePointAt(0) as number));
}

const SOURCE = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#][!-~]*)?$/u;

/** An https link of printable ASCII, without user or password, as institution.is_exam_term_source. */
export function isExamTermSource(url: unknown): url is string {
  return typeof url === "string" && url.length <= EXAM_TERM_SOURCE_LIMIT && SOURCE.test(url);
}

const DAY = /^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u;

/** A calendar day that exists, from 2000-01-01 to 2099-12-31. */
export function isExamTermDay(day: unknown): day is string {
  const match = typeof day === "string" ? DAY.exec(day) : null;
  if (match === null) return false;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, date));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const LIST_SQL = `SELECT id::text AS term_id, name, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, source_url,
       to_char(added_at AT TIME ZONE 'UTC', ${ISO}) AS added_at
  FROM institution.faculty_exam_terms()`;
const ADD_SQL = "SELECT institution.add_faculty_exam_term($1, $2::date, $3)::text AS term_id";
const WITHDRAW_SQL = "SELECT institution.withdraw_faculty_exam_term($1::uuid)";

const REFUSALS: ReadonlyMap<string, ExamTermRefusal> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** A known refusal of the database as its outcome; anything else is thrown on. */
async function outcomeOf<T>(work: () => Promise<T>): Promise<ExamTermResult<T>> {
  try {
    return { status: "ok", value: await work() };
  } catch (error) {
    const code = codeOf(error);
    const refusal = typeof code === "string" ? REFUSALS.get(code) : undefined;
    if (refusal !== undefined) return { status: refusal };
    throw error;
  }
}

/** One listed row in the shape of the contract, or a throw. */
export function examTermOf(row: unknown): ExamTerm {
  const value = (key: string): unknown =>
    typeof row === "object" && row !== null && Object.hasOwn(row, key)
      ? (row as Record<string, unknown>)[key]
      : undefined;
  const termId = value("term_id");
  const name = value("name");
  const startsOn = value("starts_on");
  const sourceUrl = value("source_url");
  const addedAt = value("added_at");
  if (
    typeof termId !== "string" ||
    !UUID.test(termId) ||
    !isExamTermName(name) ||
    !isExamTermDay(startsOn) ||
    !isExamTermSource(sourceUrl) ||
    typeof addedAt !== "string" ||
    !INSTANT.test(addedAt)
  ) {
    throw new Error("exam term row outside its shape");
  }
  return { termId, name, startsOn, sourceUrl, addedAt };
}

// SRV-ROK-V2 (20261221590000_rok_fakulteta_v2.sql): a term with an end, a kind
// and written windows under a period, and the student's view on today's day in
// Zagreb. The same rows as v1; a v1 term has a null end and kind.

/** The longest public note, in characters (code points), as institution.is_exam_term_note. */
export const EXAM_TERM_NOTE_LIMIT = 500;

export const EXAM_TERM_KINDS = ["regular", "preterm", "extraordinary"] as const;
export type ExamTermKind = (typeof EXAM_TERM_KINDS)[number];
export const EXAM_TERM_GRANULARITIES = ["period", "written_window"] as const;
export type ExamTermGranularity = (typeof EXAM_TERM_GRANULARITIES)[number];
export type ExamTermState = "current" | "upcoming";

export type ExamTermV2Input = {
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly kind: ExamTermKind;
  readonly granularity: ExamTermGranularity;
  readonly parentTermId: string | null;
  readonly scopeNote: string | null;
  readonly sourceUrl: string;
};

export type ExamTermV2 = {
  readonly termId: string;
  readonly parentTermId: string | null;
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly kind: ExamTermKind | null;
  readonly granularity: ExamTermGranularity;
  readonly sourceUrl: string;
  readonly scopeNote: string | null;
  readonly addedAt: string;
};

export type StudentExamTermWindow = {
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly state: ExamTermState;
  readonly sourceUrl: string;
  readonly scopeNote: string | null;
};

export type StudentExamTermPeriod = {
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly kind: ExamTermKind | null;
  readonly state: ExamTermState;
  readonly sourceUrl: string;
  readonly scopeNote: string | null;
  readonly writtenWindows: StudentExamTermWindow[];
};

export type StudentExamTerms = {
  readonly primary: StudentExamTermPeriod | null;
  readonly alsoCurrent: StudentExamTermPeriod[];
};

/** The note as institution.is_exam_term_note accepts it: the characters of a name, 1 to 500. */
export function isExamTermNote(note: unknown): note is string {
  if (
    typeof note !== "string" ||
    note.trim() !== note ||
    /[\uD800-\uDFFF]/u.test(note) ||
    note.normalize("NFC") !== note
  )
    return false;
  const points = [...note];
  if (points.length < 1 || points.length > EXAM_TERM_NOTE_LIMIT) return false;
  return points.every((point) => !isRefused(point.codePointAt(0) as number));
}

const isKind = (value: unknown): value is ExamTermKind =>
  (EXAM_TERM_KINDS as readonly unknown[]).includes(value);
const isGranularity = (value: unknown): value is ExamTermGranularity =>
  (EXAM_TERM_GRANULARITIES as readonly unknown[]).includes(value);
const isState = (value: unknown): value is ExamTermState =>
  value === "current" || value === "upcoming";

/** Everything the table checks of a v2 input that needs no other row; the parent's days are the database's. */
export function isExamTermV2Input(input: ExamTermV2Input): boolean {
  return (
    isExamTermName(input.name) &&
    isExamTermDay(input.startsOn) &&
    isExamTermDay(input.endsOn) &&
    input.endsOn >= input.startsOn &&
    isKind(input.kind) &&
    isGranularity(input.granularity) &&
    (input.parentTermId === null) === (input.granularity === "period") &&
    (input.scopeNote === null || isExamTermNote(input.scopeNote)) &&
    isExamTermSource(input.sourceUrl)
  );
}

const LIST_V2_SQL = `SELECT id::text AS term_id, parent_id::text AS parent_id, name,
       to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
       kind, granularity, source_url, scope_note,
       to_char(added_at AT TIME ZONE 'UTC', ${ISO}) AS added_at
  FROM institution.faculty_exam_terms_v2()`;
const ADD_V2_SQL =
  "SELECT institution.add_faculty_exam_term_v2($1, $2::date, $3::date, $4, $5, $6::uuid, $7, $8)::text AS term_id";
const STUDENT_V2_SQL = `SELECT term_id::text AS term_id, parent_id::text AS parent_id, name,
       to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
       kind, granularity, source_url, scope_note, state, rank_no
  FROM institution.student_faculty_exam_terms_v2()`;

const valueOf = (row: unknown, key: string): unknown =>
  typeof row === "object" && row !== null && Object.hasOwn(row, key)
    ? (row as Record<string, unknown>)[key]
    : undefined;
const nullOr = <T>(value: unknown, check: (value: unknown) => value is T): value is T | null =>
  value === null || check(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** One row of the v2 list in the shape of the contract, or a throw. */
export function examTermV2Of(row: unknown): ExamTermV2 {
  const termId = valueOf(row, "term_id");
  const parentTermId = valueOf(row, "parent_id");
  const name = valueOf(row, "name");
  const startsOn = valueOf(row, "starts_on");
  const endsOn = valueOf(row, "ends_on");
  const kind = valueOf(row, "kind");
  const granularity = valueOf(row, "granularity");
  const sourceUrl = valueOf(row, "source_url");
  const scopeNote = valueOf(row, "scope_note");
  const addedAt = valueOf(row, "added_at");
  if (
    !isUuid(termId) ||
    !nullOr(parentTermId, isUuid) ||
    !isExamTermName(name) ||
    !isExamTermDay(startsOn) ||
    !nullOr(endsOn, isExamTermDay) ||
    !nullOr(kind, isKind) ||
    (endsOn === null) !== (kind === null) ||
    !isGranularity(granularity) ||
    !isExamTermSource(sourceUrl) ||
    !nullOr(scopeNote, isExamTermNote) ||
    typeof addedAt !== "string" ||
    !INSTANT.test(addedAt)
  ) {
    throw new Error("exam term v2 row outside its shape");
  }
  return {
    termId,
    parentTermId,
    name,
    startsOn,
    endsOn,
    kind,
    granularity,
    sourceUrl,
    scopeNote,
    addedAt,
  };
}

type ViewRow = {
  readonly termId: string;
  readonly parentId: string | null;
  readonly rank: number;
  readonly period: StudentExamTermPeriod;
};

/**
 * The student's view from the rows of institution.student_faculty_exam_terms_v2:
 * periods (no parent) ranked from 1, the first is primary and the others are
 * current; windows under a listed period, ranked within it. Anything else (a
 * second rank 1, a window without its period, an ended or unknown state, a
 * window with no end) is a throw, never a partial answer.
 */
export function studentExamTermsOf(rows: readonly unknown[]): StudentExamTerms {
  const periods: ViewRow[] = [];
  const windows: { parentId: string; rank: number; window: StudentExamTermWindow }[] = [];
  const fail = (): never => {
    throw new Error("exam term view row outside its shape");
  };
  for (const row of rows) {
    const termId = valueOf(row, "term_id");
    const parentId = valueOf(row, "parent_id");
    const name = valueOf(row, "name");
    const startsOn = valueOf(row, "starts_on");
    const endsOn = valueOf(row, "ends_on");
    const kind = valueOf(row, "kind");
    const granularity = valueOf(row, "granularity");
    const sourceUrl = valueOf(row, "source_url");
    const scopeNote = valueOf(row, "scope_note");
    const state = valueOf(row, "state");
    const rank = valueOf(row, "rank_no");
    if (
      !isUuid(termId) ||
      !nullOr(parentId, isUuid) ||
      !isExamTermName(name) ||
      !isExamTermDay(startsOn) ||
      !nullOr(endsOn, isExamTermDay) ||
      !nullOr(kind, isKind) ||
      (endsOn === null) !== (kind === null) ||
      !isExamTermSource(sourceUrl) ||
      !nullOr(scopeNote, isExamTermNote) ||
      !isState(state) ||
      typeof rank !== "number" ||
      !Number.isSafeInteger(rank) ||
      rank < 1
    ) {
      return fail();
    }
    if (parentId === null) {
      if (granularity !== "period") return fail();
      periods.push({
        termId,
        parentId,
        rank,
        period: { name, startsOn, endsOn, kind, state, sourceUrl, scopeNote, writtenWindows: [] },
      });
    } else {
      if (granularity !== "written_window" || endsOn === null) return fail();
      windows.push({
        parentId,
        rank,
        window: { name, startsOn, endsOn, state, sourceUrl, scopeNote },
      });
    }
  }
  periods.sort((a, b) => a.rank - b.rank);
  if (periods.some((entry, at) => entry.rank !== at + 1)) return fail();
  const byId = new Map(periods.map((entry) => [entry.termId, entry.period]));
  windows.sort((a, b) => a.rank - b.rank);
  for (const entry of windows) {
    const period = byId.get(entry.parentId) ?? fail();
    period.writtenWindows.push(entry.window);
  }
  const [first, ...rest] = periods;
  if (rest.some((entry) => entry.period.state !== "current")) return fail();
  return { primary: first?.period ?? null, alsoCurrent: rest.map((entry) => entry.period) };
}

export function createFacultyExamTerms(withActor: WithActor) {
  return {
    /** The standing terms of the own institution, by day, then name, then id. */
    list: (token: string): Promise<ExamTermResult<ExamTerm[]>> =>
      outcomeOf(() =>
        withActor(token, async (tx) =>
          (await tx.query<Record<string, unknown>>(LIST_SQL, [])).rows.map(examTermOf),
        ),
      ),

    /** Adds a term, or answers the standing term of the same day, name and source. */
    add: async (token: string, input: ExamTermInput): Promise<ExamTermResult<string>> => {
      if (
        !isExamTermName(input.name) ||
        !isExamTermDay(input.startsOn) ||
        !isExamTermSource(input.sourceUrl)
      ) {
        return { status: "invalid" };
      }
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          const rows = (
            await tx.query<Record<string, unknown>>(ADD_SQL, [
              input.name,
              input.startsOn,
              input.sourceUrl,
            ])
          ).rows;
          const termId = rows.length === 1 ? rows[0]?.term_id : undefined;
          if (typeof termId !== "string" || !UUID.test(termId)) {
            throw new Error("exam term id outside its shape");
          }
          return termId;
        }),
      );
    },

    /** Withdraws a standing term of the own institution; a malformed id is not_found. */
    withdraw: async (token: string, termId: string): Promise<ExamTermResult<null>> => {
      if (!UUID.test(termId)) return { status: "not_found" };
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          await tx.query(WITHDRAW_SQL, [termId]);
          return null;
        }),
      );
    },

    /** v2: every standing term of the own institution with its end, kind, granularity, parent and note. */
    listV2: (token: string): Promise<ExamTermResult<ExamTermV2[]>> =>
      outcomeOf(() =>
        withActor(token, async (tx) =>
          (await tx.query<Record<string, unknown>>(LIST_V2_SQL, [])).rows.map(examTermV2Of),
        ),
      ),

    /**
     * v2: adds a term, or answers the standing term of the same day and name
     * when everything else is the same; a malformed parent id is not_found.
     */
    addV2: async (token: string, input: ExamTermV2Input): Promise<ExamTermResult<string>> => {
      if (!isExamTermV2Input(input)) return { status: "invalid" };
      if (input.parentTermId !== null && !UUID.test(input.parentTermId)) {
        return { status: "not_found" };
      }
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          const rows = (
            await tx.query<Record<string, unknown>>(ADD_V2_SQL, [
              input.name,
              input.startsOn,
              input.endsOn,
              input.kind,
              input.granularity,
              input.parentTermId,
              input.scopeNote,
              input.sourceUrl,
            ])
          ).rows;
          const termId = rows.length === 1 ? rows[0]?.term_id : undefined;
          if (typeof termId !== "string" || !UUID.test(termId)) {
            throw new Error("exam term id outside its shape");
          }
          return termId;
        }),
      );
    },

    /** v2: the student's view of today in Zagreb; no student of the institution is not_found. */
    studentV2: (token: string): Promise<ExamTermResult<StudentExamTerms>> =>
      outcomeOf(() =>
        withActor(token, async (tx) =>
          studentExamTermsOf((await tx.query<Record<string, unknown>>(STUDENT_V2_SQL, [])).rows),
        ),
      ),
  };
}

export type FacultyExamTerms = ReturnType<typeof createFacultyExamTerms>;
