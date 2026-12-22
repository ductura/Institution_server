import type { WithActor } from "../../database/index.ts";

// One statement uses the same snapshot for the teacher relation, the current
// pointer and its content. RLS also applies to both assignment tables.
// An assignment belongs to a course or to a mentorship, never to both
// (assignment_course_or_mentorship_check). Each read takes its own kind; the
// other kind is then no row, the same answer as an unknown id (C-23).
const selectCurrent = (owner: "course_id" | "mentorship_id") => `
  SELECT a.id AS "assignmentId", a.course_id AS "courseId", v.version_no AS "versionNo",
         a.is_practice AS "isPractice", a.external_tools_allowed AS "externalToolsAllowed",
         a.ai_summary_only AS "aiSummaryOnly",
         v.title, v.instructions, v.work_type AS "workType",
         v.opens_at AS "opensAt", v.due_at AS "dueAt", v.ai_policy AS "aiPolicy",
         v.ai_purposes AS "aiPurposes", v.evidence_profile AS "evidenceProfile",
         v.import_allowed AS "importAllowed", v.word_min AS "wordMin", v.word_max AS "wordMax",
         v.ai_purpose_reasons AS "aiPurposeReasons"
    FROM app.current_actor() actor
    LEFT JOIN institution.assignment a
      ON a.id = $1::uuid AND a.${owner} IS NOT NULL
     AND institution.actor_assignment_role(a.id) = 'teacher'
    LEFT JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE actor.user_id IS NOT NULL
`;
const SELECT_COURSE_CURRENT = selectCurrent("course_id");
const SELECT_MENTORSHIP_CURRENT = selectCurrent("mentorship_id");

// F4 wave 2 #5 (1.8): the course's groups the assignment is for, read in the
// same transaction once the caller is known to teach its course. The function
// asks the same relation (require_course_teacher, actor_course_role), so it
// refuses nobody the read above let through.
const SELECT_GROUPS = "SELECT group_id FROM institution.assignment_groups($1::uuid)";
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A non-empty map of reasons; {} and null (no version) are none. */
const isReasons = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0;

type CurrentVersionRead =
  | { kind: "found"; body: Record<string, unknown> }
  | { kind: "unauthorized" }
  | { kind: "not_found" };

/** The rows of the first statement as an answer; the course and the groups are the callers'. */
function currentVersionOf(rows: Record<string, unknown>[], assignmentId: string) {
  if (rows.length === 0) return { kind: "unauthorized" } as const;
  if (rows.length !== 1) throw new Error("unexpected current assignment row count");
  const { assignmentId: resultId, opensAt, dueAt, aiPurposeReasons, ...fields } = rows[0]!;
  if (resultId === null) return { kind: "not_found" } as const;
  if (resultId !== assignmentId || !(opensAt instanceof Date) || !(dueAt instanceof Date)) {
    throw new Error("malformed current assignment row");
  }
  return {
    kind: "found",
    body: {
      ...fields,
      assignmentId: resultId,
      opensAt: opensAt.toISOString(),
      dueAt: dueAt.toISOString(),
      // ED-D-SVRHE-SRV: absent when the version gives no reason, as the creation takes it.
      ...(isReasons(aiPurposeReasons) ? { aiPurposeReasons } : {}),
    } as Record<string, unknown>,
  } as const;
}

export async function readAssignmentCurrentVersion(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CurrentVersionRead> {
  const { rows, groups } = await withActor(token, async (tx) => {
    const current = await tx.query<Record<string, unknown>>(SELECT_COURSE_CURRENT, [assignmentId]);
    const row = current.rows.length === 1 ? current.rows[0]! : undefined;
    const found = row?.assignmentId === assignmentId && typeof row.courseId === "string";
    const linked = found ? (await tx.query(SELECT_GROUPS, [assignmentId])).rows : [];
    return { rows: current.rows, groups: linked.map((link) => link.group_id as unknown) };
  });
  const current = currentVersionOf(rows, assignmentId);
  if (current.kind !== "found") return current;
  if (!groups.every((id): id is string => typeof id === "string" && LOWER_UUID.test(id))) {
    throw new Error("malformed assignment group row");
  }
  // Absent for the whole course, as the creation takes it.
  return groups.length === 0
    ? current
    : { kind: "found", body: { ...current.body, groupIds: groups } };
}

/** ARH-S9a: the same for a mentorship's assignment, for its mentor; no course, so no groups. */
export async function readMentorshipAssignment(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CurrentVersionRead> {
  const { rows } = await withActor(token, (tx) =>
    tx.query<Record<string, unknown>>(SELECT_MENTORSHIP_CURRENT, [assignmentId]),
  );
  const current = currentVersionOf(rows, assignmentId);
  if (current.kind !== "found") return current;
  const { courseId, ...body } = current.body;
  if (courseId !== null) throw new Error("a mentorship's assignment with a course");
  return { kind: "found", body };
}
