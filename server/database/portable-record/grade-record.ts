// OC-83: the source of the record of one published grade, for the student owner of the work. ONE
// withActor transaction over the reads that already decide what the student may see:
//
//   collaboration.read_work_grade               the published grades only
//   collaboration.read_assessment_publication   the latest published justification and its rubric
//   institution.student_archive                 course, academic year and title of the own work
//   app.my_submission_state, app.read_work_export   the submission that holds and its exact text
//   collaboration.list_comments_v3              the published comments, no names, 5-minute times
//   declaration.read_statement                  the declaration; only one bound to a submission
//
// No published grade, another's or an unknown work and a teacher of the work all read not_found
// (C-23). A row of an unexpected shape is unavailable with a closed reason. Nothing is written.
import { createHash } from "node:crypto";

import {
  isDeclarationPayloadV1,
  isSubmissionReceiptPayloadV2,
  type GradeRecordComment,
  type GradeRecordCriterion,
  type GradeRecordDeclaration,
  type GradeRecordInput,
} from "../../domain/index.ts";
import {
  MY_SUBMISSION_STATE_ABSENT,
  readMySubmissionStateIn,
  type ActorTransaction,
  type WithActor,
} from "../index.ts";
import { readWorkExport } from "../work-export/index.ts";
import { withWork, type ResolvedWork } from "../work-ref/index.ts";
import {
  AssessmentMalformed,
  readStudentAssessmentIn,
  readStudentGradeIn,
  WorkGradeMalformed,
} from "../work-rubric/index.ts";

import { codeOf } from "./portable-record.ts";
import { readArchiveWorksIn } from "./portfolio.ts";

export type GradeRecordRead =
  | { readonly status: "found"; readonly record: GradeRecordInput }
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  /** A closed code for the server's own record, never for the answer. */
  | {
      readonly status: "unavailable";
      readonly reason:
        | "grade_malformed"
        | "justification_malformed"
        | "archive_malformed"
        | "submission_malformed"
        | "text_unavailable"
        | "comments_malformed"
        | "declaration_malformed";
    };
export type GradeRecordReader = (token: string, documentId: string) => Promise<GradeRecordRead>;

type Row = Record<string, unknown>;
type Reason = Extract<GradeRecordRead, { status: "unavailable" }>["reason"];

const COMMENTS_SQL = `SELECT thread_id::text AS "threadId", comment_position AS position,
  author_role AS "authorRole", body, anchor, state, created_window AS "createdAt",
  deleted_window AS "deletedAt", revision::text AS revision, kind, confirmed, also,
  suggestion_text AS "suggestionText", suggestion_state AS "suggestionState", place
  FROM collaboration.list_comments_v3($1)`;
const STATEMENT_SQL = "SELECT declaration.read_statement($1::uuid) AS result";

const REVISION = /^[1-9][0-9]{0,15}$/u;
const notFound = { status: "not_found" } as const;
const unavailable = (reason: Reason) => ({ status: "unavailable", reason }) as const;
const isObject = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);
const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

function criteriaOf(value: unknown): readonly GradeRecordCriterion[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ok = value.every(
    (item: unknown) =>
      isObject(item) &&
      isText(item.id) &&
      isText(item.title) &&
      Array.isArray(item.levels) &&
      item.levels.length === 3 &&
      item.levels.every(
        (level: unknown) =>
          isObject(level) && isText(level.label) && typeof level.descriptor === "string",
      ),
  );
  return ok ? (value as GradeRecordCriterion[]) : null;
}

function commentOf(row: Row): GradeRecordComment | null {
  const { threadId, position, authorRole, body, anchor, state, createdAt, deletedAt } = row;
  const { revision, kind, confirmed, also, suggestionText, suggestionState, place } = row;
  if (
    !isText(threadId) ||
    !Number.isInteger(position) ||
    !oneOf(["teacher", "student"], authorRole) ||
    !oneOf(["open", "answered", "resolved"], state) ||
    !isDate(createdAt) ||
    (deletedAt === null ? !isText(body) : !isDate(deletedAt) || body !== null) ||
    (anchor !== null && !isObject(anchor)) ||
    (revision !== null && (typeof revision !== "string" || !REVISION.test(revision))) ||
    (kind !== null && !oneOf(["must", "sugg", "q", "praise"], kind)) ||
    typeof confirmed !== "boolean" ||
    (suggestionState === null
      ? suggestionText !== null
      : !isText(suggestionState) || typeof suggestionText !== "string")
  ) {
    return null;
  }
  return {
    threadId,
    position: position as number,
    authorRole,
    body: body as string | null,
    createdAt: createdAt.toISOString(),
    deletedAt: deletedAt === null ? null : (deletedAt as Date).toISOString(),
    state,
    confirmed,
    revision: revision === null ? null : Number(revision),
    kind,
    anchor,
    also: also ?? null,
    place: place ?? null,
    suggestion:
      suggestionState === null
        ? null
        : { text: suggestionText as string, state: suggestionState as string },
  };
}

/** The bound declaration, null when none is bound to a submission, or a refusal. */
function declarationOf(
  result: unknown,
): GradeRecordDeclaration | null | typeof MY_SUBMISSION_STATE_ABSENT | "malformed" {
  if (!isObject(result)) return "malformed";
  if (result.status === "not_found") return MY_SUBMISSION_STATE_ABSENT;
  const { statement } = result;
  if (result.status !== "ok" || !isObject(statement)) return "malformed";
  // A draft or a declaration of a later round is not evidence of this grade.
  if (statement.state !== "bound") return isText(statement.state) ? null : "malformed";
  const { formText, payload, declarationSha256, questionAnswer } = statement;
  const { mismatchExplanation, reflection } = statement;
  if (
    !isText(formText) ||
    !isDeclarationPayloadV1(payload) ||
    !isText(declarationSha256) ||
    !isTextOrNull(mismatchExplanation) ||
    !isTextOrNull(reflection) ||
    (questionAnswer !== null &&
      !(
        isObject(questionAnswer) &&
        isText(questionAnswer.questionText) &&
        isText(questionAnswer.text)
      ))
  ) {
    return "malformed";
  }
  return {
    formText,
    payload,
    sha256: declarationSha256,
    questionAnswer:
      questionAnswer === null
        ? null
        : {
            questionText: questionAnswer.questionText as string,
            text: questionAnswer.text as string,
          },
    mismatchExplanation,
    reflection,
  };
}

/** The submission that holds, null for none, or the closed reason of a refusal. */
async function submissionIn(
  tx: ActorTransaction,
  work: ResolvedWork,
  assignmentId: string,
): Promise<
  | GradeRecordInput["submission"]
  | typeof MY_SUBMISSION_STATE_ABSENT
  | "submission_malformed"
  | "text_unavailable"
> {
  const stored = await readMySubmissionStateIn(tx, assignmentId);
  if (stored === MY_SUBMISSION_STATE_ABSENT) return MY_SUBMISSION_STATE_ABSENT;
  if (stored === null) return "submission_malformed";
  if (stored.state === "none") return null;
  let requestedAt: string;
  let receipt = null;
  if (stored.state === "ceka") {
    requestedAt = stored.requestedAt;
  } else {
    let payload: unknown;
    try {
      payload = JSON.parse(stored.receiptPayload);
    } catch {
      return "submission_malformed";
    }
    const digestSha256 = createHash("sha256").update(stored.receiptPayload, "utf8").digest("hex");
    if (
      !isSubmissionReceiptPayloadV2(payload) ||
      digestSha256 !== stored.payloadDigestSha256 ||
      payload.documentId !== work.id ||
      payload.revision !== stored.revision
    ) {
      return "submission_malformed";
    }
    const { submissionId, signedAt, artifactSha256 } = payload;
    requestedAt = payload.requestedAt;
    receipt = { submissionId, signedAt, artifactSha256, digestSha256 };
  }
  const text = await readWorkExport(tx, work.id, stored.revision);
  if (text.status !== "found") return "text_unavailable";
  return { revision: stored.revision, requestedAt, text: text.body, receipt };
}

async function readIn(tx: ActorTransaction, work: ResolvedWork): Promise<GradeRecordRead> {
  const { history } = await readStudentGradeIn(tx, work.id);
  if (history.length === 0) return notFound;
  const { publication } = await readStudentAssessmentIn(tx, work.id);
  // Every published grade names a published justification.
  if (publication === null) return unavailable("justification_malformed");
  const criteria = publication.rubricVersion === 0 ? null : criteriaOf(publication.criteria);
  if (publication.rubricVersion !== 0 && criteria === null) {
    return unavailable("justification_malformed");
  }
  const archive = await readArchiveWorksIn(tx);
  if (archive === null) return unavailable("archive_malformed");
  const own = archive.find(({ workId }) => workId === work.id);
  if (own === undefined) return notFound;

  const submission = await submissionIn(tx, work, own.assignmentId);
  if (submission === MY_SUBMISSION_STATE_ABSENT) return notFound;
  if (submission === "submission_malformed" || submission === "text_unavailable") {
    return unavailable(submission);
  }

  const comments: GradeRecordComment[] = [];
  for (const row of (await tx.query<Row>(COMMENTS_SQL, [work.id])).rows) {
    const comment = commentOf(row);
    if (comment === null) return unavailable("comments_malformed");
    comments.push(comment);
  }
  const { rows } = await tx.query<Row>(STATEMENT_SQL, [own.assignmentId]);
  const declaration = declarationOf(rows.length === 1 ? rows[0]!.result : undefined);
  if (declaration === MY_SUBMISSION_STATE_ABSENT) return notFound;
  if (declaration === "malformed") return unavailable("declaration_malformed");

  const { courseName, academicYear, assignmentTitle, workKind } = own;
  const { id, rubricVersion, selectedLevels, feedback, publishedAt } = publication;
  return {
    status: "found",
    record: {
      documentId: work.shownId,
      work: { courseName, academicYear, assignmentTitle, workKind },
      grades: history,
      justification: { id, rubricVersion, criteria, selectedLevels, feedback, publishedAt },
      submission,
      comments,
      declaration,
    },
  };
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createGradeRecordReader(withActor: WithActor): GradeRecordReader {
  return async (token, documentId) => {
    try {
      return await withWork(withActor, token, documentId, readIn);
    } catch (error) {
      if (error instanceof WorkGradeMalformed) return unavailable("grade_malformed");
      if (error instanceof AssessmentMalformed) return unavailable("justification_malformed");
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403") return notFound;
      throw error;
    }
  };
}
