// SRV-V16-POPIS-FAKULTET: the theses of the faculty for the registrar's office,
// only through app.read_thesis_overview of 20261220140000_thesis_overview.sql.
// The RPC decides who may read (the administrator of the faculty) and raises
// ZD401, ZD403 or ZD422; this file maps rows to the contract shape and keeps the
// paging key. Read only.
import type { ActorTransaction as Tx, WithActor } from "../index.ts";

type Row = {
  mentorshipId: string;
  documentId: string | null;
  workType: string;
  mentorGiven: string | null;
  mentorFamily: string | null;
  studentGiven: string | null;
  studentFamily: string | null;
  stage: string;
  defenseAt: Date | null;
  topicState: string;
  committeeSize: number;
};

export type ThesisOverviewQuery = {
  readonly stage: string | null;
  readonly limit: number;
  /** The `next` of the previous page, or null for the first page. */
  readonly after: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The key of one row: its date of the defence (or none) and its mentorship id. */
export function encodeThesisOverviewCursor(defenseAt: Date | null, mentorshipId: string): string {
  return Buffer.from(
    `${defenseAt === null ? "-" : defenseAt.toISOString()}|${mentorshipId}`,
    "utf8",
  ).toString("base64url");
}

/** The key behind a cursor, or null when the cursor is none that this route wrote. */
export function decodeThesisOverviewCursor(
  cursor: string,
): { defenseAt: Date | null; mentorshipId: string } | null {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(cursor)) return null;
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const [at, id, ...extra] = text.split("|");
  if (extra.length > 0 || at === undefined || id === undefined || !UUID.test(id)) return null;
  if (at === "-") return { defenseAt: null, mentorshipId: id };
  if (!INSTANT.test(at) || Number.isNaN(Date.parse(at))) return null;
  return { defenseAt: new Date(at), mentorshipId: id };
}

const name = (given: string | null, family: string | null) =>
  given === null || family === null ? null : { givenName: given, familyName: family };

const COLUMNS = `mentorship_id AS "mentorshipId", document_id AS "documentId", work_type AS "workType",
  mentor_given_name AS "mentorGiven", mentor_family_name AS "mentorFamily",
  student_given_name AS "studentGiven", student_family_name AS "studentFamily",
  stage, defense_at AS "defenseAt", topic_state AS "topicState", committee_size AS "committeeSize"`;

async function page(
  tx: Tx,
  query: ThesisOverviewQuery,
  key: ReturnType<typeof decodeThesisOverviewCursor>,
) {
  // The RPC returns one row more than the limit, which tells there is a next page.
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM app.read_thesis_overview($1, $2, $3, $4, $5)`,
    [query.stage, query.limit, key !== null, key?.defenseAt ?? null, key?.mentorshipId ?? null],
  );
  const kept = rows.slice(0, query.limit);
  const last = kept.at(-1);
  return {
    works: kept.map((row) => ({
      documentId: row.documentId,
      workType: row.workType,
      mentorName: name(row.mentorGiven, row.mentorFamily),
      studentName: name(row.studentGiven, row.studentFamily),
      stage: row.stage,
      defenseAt: row.defenseAt === null ? null : row.defenseAt.toISOString(),
      topicState: row.topicState,
      committeeSize: row.committeeSize,
    })),
    next:
      rows.length > query.limit && last !== undefined
        ? encodeThesisOverviewCursor(last.defenseAt, last.mentorshipId)
        : null,
  };
}

// NF-A-IZVJESCE-DEKANAT-SRV: the report for the dean's office, only through
// app.read_thesis_report of 20261222090000_thesis_report.sql. The RPC returns
// raw counts per group; here every count below five becomes "<5" and a group
// with no work, course or assignment is left out. Nothing names a person.
const MIN_GROUP = 5;
const SMALL = "<5";
export type ReportCount = number | typeof SMALL;

/** A count as the report shows it: the number from five up, else "<5". */
export function reportCount(n: number): ReportCount {
  return n >= MIN_GROUP ? n : SMALL;
}

type ReportRow = {
  dimension: string;
  groupKey: string;
  groupStart: string | null;
  works: number;
  submitted: number;
  defended: number;
  courses: number;
  activeAssignments: number;
};

export type ThesisReport = ReturnType<typeof shapeReport>;

/** The rows of the RPC as the contract has them, small groups hidden. */
export function shapeReport(rows: readonly ReportRow[]) {
  const of = (dimension: string) =>
    rows.filter(
      (row) =>
        row.dimension === dimension &&
        row.works + row.courses + row.activeAssignments + row.submitted + row.defended > 0,
    );
  const byKey = (a: ReportRow, b: ReportRow) =>
    a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0;
  return {
    minimumGroup: MIN_GROUP as 5,
    academicYears: of("academic_year")
      .sort((a, b) => (a.groupKey < b.groupKey ? 1 : a.groupKey > b.groupKey ? -1 : 0))
      .map((row) => ({
        academicYear: row.groupKey,
        works: reportCount(row.works),
        submitted: reportCount(row.submitted),
        defended: reportCount(row.defended),
        courses: reportCount(row.courses),
        activeAssignments: reportCount(row.activeAssignments),
      })),
    workTypes: of("work_type")
      .sort(byKey)
      .map((row) => ({
        workType: row.groupKey,
        works: reportCount(row.works),
        submitted: reportCount(row.submitted),
        defended: reportCount(row.defended),
      })),
    stages: of("stage")
      .sort(byKey)
      .map((row) => ({ stage: row.groupKey, works: reportCount(row.works) })),
    examTerms: of("exam_term")
      .sort((a, b) =>
        `${a.groupStart}|${a.groupKey}`.localeCompare(`${b.groupStart}|${b.groupKey}`),
      )
      .map((row) => ({
        name: row.groupKey,
        startsOn: row.groupStart ?? "",
        works: reportCount(row.works),
        defended: reportCount(row.defended),
      })),
  };
}

export function createThesisOverviewStore(withActor: WithActor) {
  return {
    /** The counts per group for the dean's office; null year is every year. */
    report: (token: string, academicYear: string | null) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<ReportRow>(
          `SELECT dimension, group_key AS "groupKey", to_char(group_start, 'YYYY-MM-DD') AS "groupStart",
                  works, submitted, defended, courses, active_assignments AS "activeAssignments"
             FROM app.read_thesis_report($1)`,
          [academicYear],
        );
        return shapeReport(rows);
      }),
    /** A page of the theses; `after` must already be a cursor this route wrote. */
    overview: (token: string, query: ThesisOverviewQuery) => {
      const key = query.after === null ? null : decodeThesisOverviewCursor(query.after);
      if (query.after !== null && key === null) throw new Error("Invalid thesis overview cursor");
      return withActor(token, (tx) => page(tx, query, key));
    },
  };
}

export type ThesisOverviewStore = ReturnType<typeof createThesisOverviewStore>;
