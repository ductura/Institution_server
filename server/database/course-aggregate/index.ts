import type { WithActor } from "../index.ts";

// Use one snapshot for the actor, roster and work. The existing readers share
// the work access rules, including works started before the teacher joined.
// A missing submission-reader row means the work is outside the actor's scope.
const SQL = `
WITH actor AS MATERIALIZED (
  SELECT user_id, institution_id FROM app.current_actor()
), course AS MATERIALIZED (
  SELECT $1::uuid AS id, institution_id FROM actor
   WHERE institution.actor_course_role($1::uuid) = 'teacher'
), roster AS MATERIALIZED (
  SELECT m.user_id
    FROM course c JOIN institution.course_member m USING (institution_id)
   WHERE m.course_id = c.id AND m.role = 'student' AND m.member_to IS NULL
), assignments AS MATERIALIZED (
  SELECT a.assignment_id
    FROM course c
    CROSS JOIN LATERAL app.teacher_course_assignment_ids(c.id) a
    -- Practice assignments are not part of the course snapshot. A course
    -- teacher reads every assignment row of the course (assignment_read).
    JOIN institution.assignment p ON p.id = a.assignment_id AND NOT p.is_practice
   WHERE (SELECT count(*) FROM roster) >= 5
), visible_works AS (
  SELECT a.assignment_id, s.student_id, s.submitted, w.student_id IS NOT NULL AS started
    FROM assignments a
    CROSS JOIN LATERAL app.assignment_submissions(a.assignment_id) s
    LEFT JOIN LATERAL (
      SELECT DISTINCT student_id FROM app.assignment_works(a.assignment_id)
    ) w ON w.student_id = s.student_id
), students AS (
  SELECT r.user_id,
         coalesce(bool_or(w.submitted), false) AS submitted,
         coalesce(bool_or(w.started OR w.submitted), false) AS started,
         count(w.assignment_id) = (SELECT count(*) FROM assignments) AS covered
    FROM roster r LEFT JOIN visible_works w ON w.student_id = r.user_id
   GROUP BY r.user_id
)
SELECT CASE
         WHEN NOT EXISTS (SELECT 1 FROM actor WHERE user_id IS NOT NULL AND institution_id IS NOT NULL)
           THEN 'unauthenticated'
         WHEN NOT EXISTS (SELECT 1 FROM course) THEN 'not_found'
         ELSE 'ok'
       END AS status,
       coalesce(bool_and(covered), true) AS covered,
       count(*) FILTER (WHERE NOT started)::int AS "notStarted",
       count(*) FILTER (WHERE started AND NOT submitted)::int AS "inProgress",
       count(*) FILTER (WHERE submitted)::int AS submitted
  FROM students`;

// Milestone insights reuse the readers a course teacher already has: the works
// of each assignment and the milestone states of each work (no new rights). One
// row per (milestone, student) first, so several works of one student count
// once; only sums per milestone leave the query, never a student.
const INSIGHTS_SQL = `
WITH course AS MATERIALIZED (
  SELECT current_setting('ductus.course')::uuid AS id
   WHERE institution.actor_course_role(current_setting('ductus.course')::uuid) = 'teacher'
), roster AS MATERIALIZED (
  SELECT m.user_id
    FROM course c JOIN institution.course_member m ON m.course_id = c.id
   WHERE m.role = 'student' AND m.member_to IS NULL
), works AS (
  SELECT DISTINCT a.assignment_id, w.student_id, w.document_id
    FROM course c
    CROSS JOIN LATERAL app.teacher_course_assignment_ids(c.id) a
    JOIN institution.assignment p ON p.id = a.assignment_id AND NOT p.is_practice
    CROSS JOIN LATERAL app.assignment_works(a.assignment_id) w
    JOIN roster r ON r.user_id = w.student_id
), states AS (
  SELECT w.assignment_id, w.student_id, s.id AS milestone_id, s.ord, s.title, s.due_at, s.submitted_at,
         s.state = 'revision_requested' AS revision_requested
    FROM works w
    CROSS JOIN LATERAL app.read_work_milestone_states(w.document_id) WITH ORDINALITY
      AS s(id, title, description, due_at, state, ever_submitted, submitted_revision, submitted_at,
           revision_comment, revision_due_at, revision_requested_at, approved_at, approval_message, ord)
), per_student AS (
  SELECT assignment_id, milestone_id, student_id, min(ord) AS ord, min(title) AS title, min(due_at) AS due_at,
         min(submitted_at) AS submitted_at, bool_or(revision_requested) AS revision_requested
    FROM states GROUP BY assignment_id, milestone_id, student_id
)
SELECT assignment_id::text AS "assignmentId", milestone_id::text AS id, min(ord)::int AS position, min(title) AS title,
       count(*)::int AS students,
       count(*) FILTER (WHERE submitted_at IS NOT NULL AND (due_at IS NULL OR submitted_at <= due_at))::int AS "onTime",
       count(*) FILTER (WHERE submitted_at IS NOT NULL AND due_at IS NOT NULL AND submitted_at > due_at)::int AS late,
       count(*) FILTER (WHERE submitted_at IS NULL)::int AS "notSubmitted",
       count(*) FILTER (WHERE revision_requested)::int AS revised,
       count(*) FILTER (WHERE submitted_at IS NOT NULL AND due_at IS NOT NULL
                          AND submitted_at <= due_at - interval '48 hours')::int AS earlier,
       count(*) FILTER (WHERE submitted_at IS NOT NULL AND due_at IS NOT NULL
                          AND submitted_at > due_at - interval '48 hours' AND submitted_at <= due_at)::int AS "lastTwoDays",
       count(*) FILTER (WHERE submitted_at IS NOT NULL AND due_at IS NOT NULL AND submitted_at > due_at)::int AS "afterDue"
  FROM per_student
 GROUP BY assignment_id, milestone_id
 ORDER BY assignment_id, min(ord), milestone_id`;

const INSIGHTS_BLOCK = `
DO $insights$
BEGIN
  PERFORM set_config('ductus.insights',
    coalesce((SELECT json_agg(q)::text FROM (${INSIGHTS_SQL.trim()}) q), '[]'), true);
EXCEPTION WHEN SQLSTATE 'ZD404' THEN
  PERFORM set_config('ductus.insights', '[]', true);
END
$insights$`;

type InsightRow = {
  assignmentId: unknown;
  id: unknown;
  position: unknown;
  title: unknown;
  students: unknown;
  onTime: unknown;
  late: unknown;
  notSubmitted: unknown;
  revised: unknown;
  earlier: unknown;
  lastTwoDays: unknown;
  afterDue: unknown;
};
type Suppressed = { status: "suppressed" };
export type CourseInsights = {
  milestones: {
    assignmentId: string;
    position: number;
    title: string;
    timing:
      Suppressed | { status: "available"; onTime: number; late: number; notSubmitted: number };
    revision: Suppressed | { status: "available"; students: number; ofStudents: number };
  }[];
  timeDistribution:
    Suppressed | { status: "available"; earlier: number; lastTwoDays: number; afterDue: number };
};

type Row = {
  status: unknown;
  covered: unknown;
  notStarted: unknown;
  inProgress: unknown;
  submitted: unknown;
};
type Result =
  | { status: "unauthenticated" | "not_found" | "suppressed" }
  | {
      status: "available";
      notStarted: number;
      inProgress: number;
      submitted: number;
      insights: CourseInsights;
    };

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const MIN_STUDENTS = 5;
const SUPPRESSED = { status: "suppressed" } as const;

// A published partition of N students: every nonempty cell is at least five,
// otherwise the difference of two published counts could expose a small group.
const partitionIsSafe = (cells: number[]) =>
  cells.reduce((a, b) => a + b, 0) >= MIN_STUDENTS &&
  cells.every((count) => count === 0 || count >= MIN_STUDENTS);

function buildInsights(rows: InsightRow[], published: number[]): CourseInsights {
  const checked = rows.map((row) => {
    const { assignmentId, position, title, students, onTime, late, notSubmitted, revised } = row;
    const { earlier, lastTwoDays, afterDue } = row;
    const counts = [students, onTime, late, notSubmitted, revised, earlier, lastTwoDays, afterDue];
    if (
      typeof assignmentId !== "string" ||
      typeof title !== "string" ||
      !isCount(position) ||
      position < 1 ||
      !counts.every(isCount) ||
      (onTime as number) + (late as number) + (notSubmitted as number) !== students
    ) {
      throw new Error("course aggregate: invalid insight row");
    }
    const [n, on, lt, ns, rv, er, l2, ad] = counts as number[];
    return {
      assignmentId,
      position,
      title,
      n: n!,
      on: on!,
      lt: lt!,
      ns: ns!,
      rv: rv!,
      er: er!,
      l2: l2!,
      ad: ad!,
    };
  });
  // Each block publishes its own cohort n. Two published cohorts that differ by
  // one to four students would name a small group by subtraction: that holds for
  // every published course number (the stages, started, the whole course) and
  // for the cohorts of other milestones, so such a milestone is hidden whole.
  const cohorts = [...published, ...checked.map((m) => m.n)];
  const apart = (n: number) =>
    cohorts.every((other) => other === n || Math.abs(other - n) >= MIN_STUDENTS);
  const milestones: CourseInsights["milestones"] = [];
  const sum = { earlier: 0, lastTwoDays: 0, afterDue: 0 };
  for (const m of checked) {
    const open = apart(m.n);
    const timing = open && partitionIsSafe([m.on, m.lt, m.ns]);
    milestones.push({
      assignmentId: m.assignmentId,
      position: m.position,
      title: m.title,
      timing: timing
        ? { status: "available", onTime: m.on, late: m.lt, notSubmitted: m.ns }
        : SUPPRESSED,
      // A revision request exists only after a submission, so with the timing
      // published the submitted students without one are a published difference too.
      revision:
        open &&
        partitionIsSafe([m.rv, m.n - m.rv]) &&
        (!timing || m.on + m.lt - m.rv === 0 || m.on + m.lt - m.rv >= MIN_STUDENTS)
          ? { status: "available", students: m.rv, ofStudents: m.n }
          : SUPPRESSED,
    });
    // Only milestones whose own lateness is published feed the distribution,
    // so the total can never be subtracted to reveal a hidden milestone.
    if (timing) {
      sum.earlier += m.er;
      sum.lastTwoDays += m.l2;
      sum.afterDue += m.ad;
    }
  }
  return {
    milestones,
    timeDistribution: partitionIsSafe([sum.earlier, sum.lastTwoDays, sum.afterDue])
      ? { status: "available", ...sum }
      : SUPPRESSED,
  };
}

export function createCourseAggregateReader(withActor: WithActor) {
  return async (token: string, id: string): Promise<Result> => {
    const { rows, insightRows } = await withActor(token, async (tx) => {
      const main = await tx.query<Row>(SQL, [id]);
      const row = main.rows[0];
      // Insights are read in the same transaction, only for an available course.
      let insights: InsightRow[] = [];
      if (main.rows.length === 1 && row!.status === "ok" && row!.covered === true) {
        // The milestone reader refuses (ZD404) a work whose scope it cannot place,
        // for example one started before a course teacher joined. That must hide
        // the insights, never the basic counts, and it must hold in one statement
        // (a savepoint cannot span the calls of every connection wrapper), so the
        // block catches the error itself and leaves "[]" in a transaction setting.
        await tx.query("SELECT set_config('ductus.course', $1, true)", [id]);
        await tx.query(INSIGHTS_BLOCK);
        const out = await tx.query<{ insights: unknown }>(
          "SELECT current_setting('ductus.insights', true) AS insights",
        );
        const text = out.rows[0]?.insights;
        const parsed: unknown = typeof text === "string" && text !== "" ? JSON.parse(text) : [];
        if (!Array.isArray(parsed)) throw new Error("course aggregate: invalid insights");
        insights = parsed as InsightRow[];
      }
      return { rows: main.rows, insightRows: insights };
    });
    if (rows.length !== 1) throw new Error("course aggregate: expected one row");
    const { status, covered, notStarted, inProgress, submitted } = rows[0]!;
    if (status === "unauthenticated" || status === "not_found") return { status };
    if (
      status !== "ok" ||
      typeof covered !== "boolean" ||
      !isCount(notStarted) ||
      !isCount(inProgress) ||
      !isCount(submitted)
    ) {
      throw new Error("course aggregate: invalid row");
    }
    const partition = [notStarted, inProgress, submitted];
    // Every nonempty difference between the published counts is a union of
    // whole stages. Hide the entire partition if even one stage is too small.
    if (
      !covered ||
      notStarted + inProgress + submitted < MIN_STUDENTS ||
      partition.some((count) => count > 0 && count < MIN_STUDENTS)
    ) {
      return { status: "suppressed" };
    }
    return {
      status: "available",
      notStarted,
      inProgress,
      submitted,
      insights: buildInsights(insightRows, [
        notStarted + inProgress + submitted,
        notStarted,
        inProgress,
        submitted,
        inProgress + submitted,
      ]),
    };
  };
}
