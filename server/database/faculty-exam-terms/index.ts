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
  };
}

export type FacultyExamTerms = ReturnType<typeof createFacultyExamTerms>;
