// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { holdShownSubmission } from "../shown-submission/index.ts";
import { withWork } from "../work-ref/index.ts";

type Selection = { readonly criterionId: string; readonly level: 0 | 1 | 2 };
export type ExerciseRubricPublicationInput = {
  readonly rubricVersion: number;
  readonly selectedLevels: readonly Selection[];
  readonly feedback: string | null;
};

type Refusal = "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
type Result<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: Refusal };

const refusals = new Map<string, Refusal>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): Refusal {
  try {
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
      return refusals.get(error.code) ?? "unavailable";
  } catch {
    // Error objects with inaccessible properties also fail closed.
  }
  return "unavailable";
}

type Row = {
  readonly version: unknown;
  readonly levels: unknown;
  readonly feedback: unknown;
  readonly published: unknown;
  readonly criteria?: unknown;
};

const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

function selectionOf(value: unknown): Selection {
  if (!value || typeof value !== "object" || !("criterionId" in value) || !("level" in value)) {
    throw new Error("invalid stored rubric selection");
  }
  const { criterionId, level } = value;
  if (
    typeof criterionId !== "string" ||
    !CRITERION_ID.test(criterionId) ||
    (level !== 0 && level !== 1 && level !== 2)
  ) {
    throw new Error("invalid stored rubric selection");
  }
  return { criterionId, level };
}

function publicationOf(
  row: Row,
): ExerciseRubricPublicationInput & { readonly publishedAt: string } {
  const { version, levels, feedback, published } = row;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 0 ||
    !Array.isArray(levels) ||
    levels.length > 12 ||
    (feedback !== null &&
      (typeof feedback !== "string" ||
        Array.from(feedback).length > 2000 ||
        feedback.length === 0)) ||
    !(published instanceof Date)
  ) {
    throw new Error("invalid stored rubric publication");
  }
  const selectedLevels = levels.map(selectionOf);
  if (
    new Set(selectedLevels.map(({ criterionId }) => criterionId)).size !== selectedLevels.length ||
    (selectedLevels.length === 0 && feedback === null)
  ) {
    throw new Error("invalid stored rubric publication");
  }
  return {
    rubricVersion: version,
    selectedLevels,
    feedback,
    publishedAt: published.toISOString(),
  };
}

export function createExerciseRubricPublication(withActor: WithActor) {
  async function run<T>(
    token: string,
    documentId: string,
    action: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<Result<T>> {
    try {
      return {
        kind: "ok",
        value: await withWork(withActor, token, documentId, (tx, { id }) => action(tx, id)),
      };
    } catch (error) {
      return { kind: refusal(error) };
    }
  }

  return {
    publish(
      token: string,
      documentId: string,
      input: ExerciseRubricPublicationInput,
      /** ARH-C1: the submission the teacher was shown (null: none), if given. */
      expectedSubmissionId?: string | null,
    ) {
      return run(token, documentId, async (tx, workId) => {
        await holdShownSubmission(tx, workId, expectedSubmissionId);
        const { rows } = await tx.query<Row>(
          "SELECT rubric_version AS version, selected_levels AS levels, feedback, published_at AS published FROM collaboration.publish_exercise_rubric($1, $2, $3::jsonb, $4)",
          [workId, input.rubricVersion, JSON.stringify(input.selectedLevels), input.feedback],
        );
        if (rows.length !== 1 || rows[0] === undefined)
          throw new Error("expected one exercise rubric publication");
        return publicationOf(rows[0]);
      });
    },
    definition(token: string, documentId: string) {
      return run(token, documentId, async (tx, workId) => {
        const { rows } = await tx.query<{ readonly version: number; readonly criteria: unknown }>(
          "SELECT version, criteria FROM collaboration.read_exercise_rubric_definition($1)",
          [workId],
        );
        const row = rows[0];
        if (
          rows.length !== 1 ||
          row === undefined ||
          !Array.isArray(row.criteria) ||
          (row.version === 0 ? row.criteria.length !== 0 : row.criteria.length === 0)
        ) {
          throw new Error("invalid stored exercise rubric definition");
        }
        return { version: row.version, criteria: row.criteria };
      });
    },
    read(token: string, documentId: string) {
      return run(token, documentId, async (tx, workId) => {
        const { rows } = await tx.query<Row>(
          "SELECT rubric_version AS version, selected_levels AS levels, feedback, published_at AS published, criteria FROM collaboration.read_exercise_rubric($1)",
          [workId],
        );
        if (rows.length > 1) throw new Error("expected at most one exercise rubric publication");
        const row = rows[0];
        if (row === undefined) return { publication: null };
        const publication = publicationOf(row);
        const { criteria } = row;
        if (publication.rubricVersion === 0 ? criteria !== null : !Array.isArray(criteria))
          throw new Error("exercise rubric publication lacks its versioned definition");
        return { publication: { ...publication, criteria } };
      });
    },
  };
}
