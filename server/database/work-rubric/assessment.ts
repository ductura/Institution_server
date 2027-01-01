// NF-N-OBRAZ-SRV (Ductus#2064): the database port of the published levels and justification of
// a graded work (20261222020000). Each call is one withActor transaction over one RPC of schema
// collaboration; the RPCs decide who may (the teacher of the work publishes, its student owner
// reads). The answer is a closed kind, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 forbidden (one answer for "not yours", "not there" and "no relation",
// C-23), ZD409 conflict (not submitted, stale rubric version), ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too. Nothing here reads or writes the
// work, the submission or the evidence, and no number is computed from a level.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { resolveSubmissionRef, withWork, withWorks } from "../work-ref/index.ts";

type Selection = { readonly criterionId: string; readonly level: 0 | 1 | 2 };

/** OC-8: the published text for one criterion; "not applicable" always has one. */
type Explanation = {
  readonly criterionId: string;
  readonly explanation: string;
  readonly notApplicable: boolean;
};

export type AssessmentPublicationInput = {
  readonly rubricVersion: number;
  readonly selectedLevels: readonly Selection[];
  readonly feedback: string | null;
  readonly criterionExplanations?: readonly Explanation[];
};
/** OC-8: false refuses a criterion with neither a level nor "not applicable"; absent: not checked. */
type Unassessed = { readonly unassessedConfirmed?: boolean };
/** ARH-C1: the submission the teacher was shown (null: none), compared when it is given. */
type Shown = { readonly expectedSubmissionId?: string | null };
/** ARH-S9b: the latest publication the teacher was shown (null: none), compared when it is given. */
type ShownPublication = { readonly expectedPublicationId?: string | null };

export type AssessmentPublicationRecord = AssessmentPublicationInput & {
  readonly id: string;
  readonly replaces: string | null;
  readonly publishedAt: string;
};

export type AssessmentDraftItem = { readonly documentId: string; readonly feedback: string | null };

export type AssessmentRefusal =
  "unauthenticated" | "forbidden" | "conflict" | "invalid" | "unavailable";
type Result<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: AssessmentRefusal };

const refusals = new Map<string, AssessmentRefusal>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): AssessmentRefusal {
  try {
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
      return refusals.get(error.code) ?? "unavailable";
  } catch {
    // Error objects with inaccessible properties also fail closed.
  }
  return "unavailable";
}

const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Thrown inside the transaction for a row of an unexpected shape; rolls the call back. */
class Malformed extends Error {}
export { Malformed as AssessmentMalformed };

function selectionOf(value: unknown): Selection {
  if (!value || typeof value !== "object" || !("criterionId" in value) || !("level" in value)) {
    throw new Malformed();
  }
  const { criterionId, level } = value;
  if (
    typeof criterionId !== "string" ||
    !CRITERION_ID.test(criterionId) ||
    (level !== 0 && level !== 1 && level !== 2)
  ) {
    throw new Malformed();
  }
  return { criterionId, level };
}

type Row = Record<string, unknown>;

function explanationOf(value: unknown): Explanation {
  if (
    !value ||
    typeof value !== "object" ||
    !("criterionId" in value) ||
    !("explanation" in value) ||
    !("notApplicable" in value)
  ) {
    throw new Malformed();
  }
  const { criterionId, explanation, notApplicable } = value;
  if (
    typeof criterionId !== "string" ||
    !CRITERION_ID.test(criterionId) ||
    typeof explanation !== "string" ||
    explanation.length === 0 ||
    Array.from(explanation).length > 2000 ||
    typeof notApplicable !== "boolean"
  ) {
    throw new Malformed();
  }
  return { criterionId, explanation, notApplicable };
}

/** The column of the RPCs that know explanations; null or absent when there are none. */
function explanationsOf(value: unknown): Explanation[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) throw new Malformed();
  const explanations = value.map(explanationOf);
  if (new Set(explanations.map(({ criterionId }) => criterionId)).size !== explanations.length) {
    throw new Malformed();
  }
  return explanations;
}

function publicationOf(row: Row): AssessmentPublicationRecord {
  const { id, version, levels, feedback, replaces, published } = row;
  if (
    typeof id !== "string" ||
    !UUID.test(id) ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 0 ||
    !Array.isArray(levels) ||
    levels.length > 12 ||
    (feedback !== null &&
      (typeof feedback !== "string" ||
        feedback.length === 0 ||
        Array.from(feedback).length > 2000)) ||
    (replaces !== null && (typeof replaces !== "string" || !UUID.test(replaces))) ||
    replaces === id ||
    !(published instanceof Date)
  ) {
    throw new Malformed();
  }
  const selectedLevels = levels.map(selectionOf);
  const criterionExplanations = explanationsOf(row.explanations);
  if (
    new Set(selectedLevels.map(({ criterionId }) => criterionId)).size !== selectedLevels.length ||
    (selectedLevels.length === 0 && feedback === null && criterionExplanations.length === 0)
  ) {
    throw new Malformed();
  }
  return {
    id,
    rubricVersion: version,
    selectedLevels,
    feedback,
    replaces,
    publishedAt: published.toISOString(),
    ...(criterionExplanations.length === 0 ? {} : { criterionExplanations }),
  };
}

const COLUMNS =
  "id, rubric_version AS version, selected_levels AS levels, feedback, replaces_id AS replaces, published_at AS published";
const EXPLAINED = `${COLUMNS}, criterion_explanations AS explanations`;

/** The student owner's read within the caller's transaction; also for the grade record (OC-83). */
export async function readStudentAssessmentIn(tx: ActorTransaction, workId: string) {
  const { rows } = await tx.query<Row>(
    `SELECT ${EXPLAINED}, criteria FROM collaboration.read_assessment_publication($1)`,
    [workId],
  );
  if (rows.length > 1) throw new Malformed();
  const row = rows[0];
  if (row === undefined) return { publication: null };
  const publication = publicationOf(row);
  const { criteria } = row;
  if (publication.rubricVersion === 0 ? criteria !== null : !Array.isArray(criteria)) {
    throw new Malformed();
  }
  return { publication: { ...publication, criteria } };
}

export function createAssessmentPublication(withActor: WithActor) {
  async function settled<T>(call: () => Promise<T>): Promise<Result<T>> {
    try {
      return { kind: "ok", value: await call() };
    } catch (error) {
      return { kind: error instanceof Malformed ? "unavailable" : refusal(error) };
    }
  }

  const run = <T>(
    token: string,
    documentId: string,
    action: (tx: ActorTransaction, workId: string) => Promise<T>,
  ) => settled(() => withWork(withActor, token, documentId, (tx, { id }) => action(tx, id)));

  return {
    /**
     * One work: the latest publication after this call. ARH-S9b: the same requestKey again writes
     * nothing and answers the publication of the first time; with other content it is conflict.
     */
    publish(
      token: string,
      documentId: string,
      input: AssessmentPublicationInput & Shown & ShownPublication & Unassessed,
      requestKey?: string,
    ) {
      return run(token, documentId, async (tx, workId) => {
        const content = [input.rubricVersion, JSON.stringify(input.selectedLevels), input.feedback];
        const explanations = input.criterionExplanations ?? [];
        const explained = explanations.length > 0 || input.unassessedConfirmed !== undefined;
        if (explained || requestKey !== undefined || input.expectedPublicationId !== undefined) {
          // null means "shown none" and an absent field "not compared", so each has its own flag.
          const compared = [
            input.expectedSubmissionId !== undefined,
            input.expectedSubmissionId === undefined
              ? null
              : await resolveSubmissionRef(tx, workId, input.expectedSubmissionId),
            input.expectedPublicationId !== undefined,
            input.expectedPublicationId ?? null,
          ];
          const { rows } = explained
            ? await tx.query<Row>(
                `SELECT ${EXPLAINED} FROM collaboration.publish_assessment_explained($1, $2::uuid, $3, $4::uuid, $5, $6::uuid, $7, $8::jsonb, $9, $10::jsonb, $11)`,
                [
                  workId,
                  requestKey ?? null,
                  ...compared,
                  ...content,
                  explanations.length === 0 ? null : JSON.stringify(explanations),
                  input.unassessedConfirmed === false,
                ],
              )
            : requestKey === undefined
              ? await tx.query<Row>(
                  `SELECT ${COLUMNS} FROM collaboration.publish_assessment_expecting($1, $2, $3::uuid, $4, $5::uuid, $6, $7::jsonb, $8)`,
                  [workId, ...compared, ...content],
                )
              : await tx.query<Row>(
                  `SELECT ${COLUMNS} FROM collaboration.publish_assessment_with_key($1, $2::uuid, $3, $4::uuid, $5, $6::uuid, $7, $8::jsonb, $9)`,
                  [workId, requestKey, ...compared, ...content],
                );
          if (rows.length !== 1 || rows[0] === undefined) throw new Malformed();
          return publicationOf(rows[0]);
        }
        const { rows } =
          input.expectedSubmissionId === undefined
            ? await tx.query<Row>(
                `SELECT ${COLUMNS} FROM collaboration.publish_assessment($1, $2, $3::jsonb, $4)`,
                [workId, ...content],
              )
            : await tx.query<Row>(
                `SELECT ${COLUMNS} FROM collaboration.publish_assessment_for_submission($1, $2::uuid, $3, $4::jsonb, $5)`,
                [
                  workId,
                  await resolveSubmissionRef(tx, workId, input.expectedSubmissionId),
                  ...content,
                ],
              );
        if (rows.length !== 1 || rows[0] === undefined) throw new Malformed();
        return publicationOf(rows[0]);
      });
    },
    /** Several works of one assignment, all or none, in the order sent. */
    publishDrafts(
      token: string,
      assignmentId: string,
      rubricVersion: number,
      works: readonly AssessmentDraftItem[],
      /** ARH-C1: one for each work in the same order; compared when given. */
      expectedSubmissionIds?: readonly (string | null)[],
      /** ARH-S9b: a repeat with the same key writes nothing and answers the latest publications. */
      requestKey?: string,
    ) {
      const refs = works.map(({ documentId }) => documentId);
      return settled(() =>
        withWorks(withActor, token, refs, async (tx, resolved) => {
          const items = works.map((work, index) => ({ ...work, documentId: resolved[index]!.id }));
          let expected: (string | null)[] | undefined;
          if (expectedSubmissionIds !== undefined) {
            if (expectedSubmissionIds.length !== items.length) throw new Malformed();
            expected = [];
            for (const [index, { documentId }] of items.entries()) {
              const shown = expectedSubmissionIds[index] ?? null;
              expected.push(await resolveSubmissionRef(tx, documentId, shown));
            }
          }
          const drafts = [assignmentId, rubricVersion, JSON.stringify(items)];
          const { rows } =
            requestKey !== undefined
              ? await tx.query<Row>(
                  `SELECT document_id AS document, created, ${COLUMNS} FROM collaboration.publish_assessment_drafts_with_key($1::uuid, $5::uuid, $2, $3::jsonb, $4::uuid[])`,
                  [...drafts, expected ?? null, requestKey],
                )
              : expected === undefined
                ? await tx.query<Row>(
                    `SELECT document_id AS document, created, ${COLUMNS} FROM collaboration.publish_assessment_drafts($1::uuid, $2, $3::jsonb)`,
                    drafts,
                  )
                : await tx.query<Row>(
                    `SELECT document_id AS document, created, ${COLUMNS} FROM collaboration.publish_assessment_drafts_for_submissions($1::uuid, $2, $3::jsonb, $4::uuid[])`,
                    [...drafts, expected],
                  );
          if (rows.length !== works.length) throw new Malformed();
          return rows.map((row, index) => {
            const { document, created } = row;
            const work = resolved[index];
            if (work === undefined || document !== work.id || typeof created !== "boolean") {
              throw new Malformed();
            }
            return { documentId: work.shownId, created, publication: publicationOf(row) };
          });
        }),
      );
    },
    /** The student owner's latest publication of an own graded work, or null before any. */
    read(token: string, documentId: string) {
      return run(token, documentId, readStudentAssessmentIn);
    },
  };
}
