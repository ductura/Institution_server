import type { WithActor } from "../index.ts";

/**
 * SRV-V17-RUBRIC-DEF: the rubric of an assignment, versioned by adding only. The database
 * decides who may (a teacher of the assignment writes and reads, a student of it reads) and
 * raises ZD401, ZD404, ZD409 and ZD422; they are not caught here, the HTTP edge maps them.
 * Nothing in this port comes from the caller but the session token, the assignment and the
 * fields of the change.
 */

export type RubricLevel = { label: string; descriptor: string };
export type RubricCriterion = { id: string; title: string; levels: RubricLevel[] };
/** OC-4: what the teacher wrote beside a criterion; nothing is computed from it. */
export type RubricScaleEntry = { id: string; weight: number | null; points: number[] | null };
export type AssignmentRubric = { version: number; criteria: RubricCriterion[] };

/**
 * The six working criteria (SRV-1107) as a student reads them while the teacher set none. Version 0
 * only: the title and the level labels are message keys of locales/hr.json (`workingCriteria.<id>`,
 * `assignmentRubric.level*`), never sentences, and the client shows their text. A stored rubric
 * carries the teacher's own words.
 */
const DEFAULT_IDS = ["topic", "structure", "sources", "method", "language", "formatting"] as const;
const DEFAULT_LEVELS = [
  "assignmentRubric.levelLow",
  "assignmentRubric.levelMid",
  "assignmentRubric.levelHigh",
] as const;

export function defaultRubricCriteria(): RubricCriterion[] {
  return DEFAULT_IDS.map((id) => ({
    id,
    title: `workingCriteria.${id}`,
    levels: DEFAULT_LEVELS.map((label) => ({ label, descriptor: "" })),
  }));
}

type Row = { version: number; criteria: RubricCriterion[] };

export function createAssignmentRubric(withActor: WithActor) {
  function read(token: string, fn: string, assignmentId: string): Promise<Row | null> {
    return withActor(token, async (tx) => {
      const { rows } = await tx.query<Row>(`SELECT version, criteria FROM ${fn}($1::uuid)`, [
        assignmentId,
      ]);
      if (rows.length > 1) throw new Error("invalid rubric read");
      return rows[0] ?? null;
    });
  }
  return {
    /** The latest version for a teacher of the assignment: version 0 and no criteria while none is set. */
    async forTeacher(token: string, assignmentId: string): Promise<AssignmentRubric> {
      const row = await read(token, "app.read_assignment_rubric_teacher", assignmentId);
      return row ?? { version: 0, criteria: [] };
    },
    /** The latest version for a student of the assignment: the six default criteria while none is set. */
    async forStudent(token: string, assignmentId: string): Promise<AssignmentRubric> {
      const row = await read(token, "app.read_assignment_rubric_student", assignmentId);
      return row ?? { version: 0, criteria: defaultRubricCriteria() };
    },
    /** OC-4: the scale of the latest version; version 0 and no entries while no rubric is set. */
    scale(
      token: string,
      assignmentId: string,
      side: "teacher" | "student",
    ): Promise<{ version: number; scale: RubricScaleEntry[] }> {
      return withActor(token, async (tx) => {
        const { rows } = await tx.query<{ version: number; scale: RubricScaleEntry[] }>(
          "SELECT version, scale FROM app.read_assignment_rubric_scale($1::uuid, $2::text)",
          [assignmentId, side],
        );
        if (rows.length > 1) throw new Error("invalid rubric scale read");
        return rows[0] ?? { version: 0, scale: [] };
      });
    },
    /** Adds the next version; its number is the database's. Without a scale the kept criteria keep theirs. */
    publish(
      token: string,
      assignmentId: string,
      expectedVersion: number,
      criteria: readonly RubricCriterion[],
      scale?: readonly RubricScaleEntry[],
    ): Promise<AssignmentRubric> {
      return withActor(token, async (tx) => {
        const { rows } = await tx.query<Row>(
          "SELECT version, criteria FROM app.publish_scaled_assignment_rubric($1::uuid, $2::integer, $3::jsonb, $4::jsonb)",
          [
            assignmentId,
            expectedVersion,
            JSON.stringify(criteria),
            scale === undefined ? null : JSON.stringify(scale),
          ],
        );
        const row = rows[0];
        if (rows.length !== 1 || row === undefined || row.version !== expectedVersion + 1) {
          throw new Error("invalid published rubric version");
        }
        return row;
      });
    },
    /** RUBRIKA-STATISTIKA-SRV: counts per criterion of the caller's own marks; a teacher of the assignment only. */
    stats(token: string, assignmentId: string) {
      return withActor(token, async (tx) => {
        const { rows } = await tx.query<{
          version: number;
          criterionId: string;
          levelLow: number;
          levelMiddle: number;
          levelHigh: number;
          works: number;
        }>(
          `SELECT rubric_version AS version, criterion_id AS "criterionId", level_low AS "levelLow",
                  level_middle AS "levelMiddle", level_high AS "levelHigh", works
             FROM app.assignment_rubric_stats($1::uuid)`,
          [assignmentId],
        );
        const version = rows[0]?.version ?? 0;
        if (rows.some((row) => row.version !== version))
          throw new Error("invalid rubric statistics");
        return {
          version,
          criteria: rows.map(({ version: _version, ...stat }) => stat),
        };
      });
    },
    /** The record of changes, newest first. The counts are null for a student of the assignment. */
    changes(
      token: string,
      assignmentId: string,
      side: "teacher" | "student",
    ): Promise<RubricChange[]> {
      return withActor(token, async (tx) => {
        const { rows } = await tx.query<Omit<RubricChange, "changedAt"> & { changedAt: Date }>(
          `SELECT id, from_version AS "fromVersion", to_version AS "toVersion", changed_at AS "changedAt",
                  added, removed, reworded, carried AS "carriedMarks", dropped AS "droppedMarks"
             FROM app.list_assignment_rubric_changes($1::uuid, $2::text)`,
          [assignmentId, side],
        );
        return rows.map((row) => ({ ...row, changedAt: row.changedAt.toISOString() }));
      });
    },
  };
}

export type RubricCriterionStat = {
  criterionId: string;
  levelLow: number;
  levelMiddle: number;
  levelHigh: number;
  works: number;
};
export type RubricChange = {
  id: string;
  fromVersion: number;
  toVersion: number;
  changedAt: string;
  added: string[];
  removed: string[];
  reworded: string[];
  carriedMarks: number | null;
  droppedMarks: number | null;
};

export type AssignmentRubricStore = ReturnType<typeof createAssignmentRubric>;
