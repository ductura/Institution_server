// SRV-V17-RUBRIC-LEVEL (Ductus#2055, val 17): the HTTP edge of the teacher's marks of a level per
// criterion of an assignment's rubric, on one work. The session decides who asks; the RPCs decide
// the relation to the work. Nothing of the work is read, and the answer never reaches a student:
// a student, another teacher, an unknown work and a criterion outside the latest rubric version
// all read the same 404. Input outside the contract is 422, an answer outside it or a throw is
// 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import {
  ADMIN_FORBIDDEN,
  ROUTES,
  secondFactorReasonKey,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createAssessmentPublication,
  createCourseWorkGrades,
  createExerciseRubricPublication,
  createWorkGrade,
  createWorkRubric,
  type AssessmentDraftItem,
  type AssessmentPublicationInput,
  type ExerciseRubricPublicationInput,
  type WorkGradeInput,
  type WithActor,
  type WorkRubricLevel,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  sendProblemWith,
  type Route,
  type TeachingRecord,
} from "../index.ts";

import { createWorkRubricAidRoutesFor } from "./aid.ts";

const LIST = ROUTES.find((route) => route.id === "teacher.work-rubric.get")!;
const SAVE = ROUTES.find((route) => route.id === "teacher.work-rubric-mark.put")!;
const SAVE_FOR_SUBMISSION = ROUTES.find(
  (route) => route.id === "teacher.work-rubric-mark-for-submission.put",
)!;
const SAVE_FOR_DRAFT = ROUTES.find(
  (route) => route.id === "teacher.work-rubric-mark-for-draft.put",
)!;
const PUBLISH_EXERCISE = ROUTES.find(
  (route) => route.id === "teacher.exercise-rubric-publication.put",
)!;
const READ_EXERCISE = ROUTES.find(
  (route) => route.id === "student.exercise-rubric-publication.get",
)!;
const EXERCISE_DEFINITION = ROUTES.find(
  (route) => route.id === "teacher.exercise-rubric-definition.get",
)!;
const EXERCISE_DEFINITION_BODY = EXERCISE_DEFINITION.responses.find(
  (response) => response.status === 200,
)!.body!;
const PUBLISH_ASSESSMENT = ROUTES.find(
  (route) => route.id === "teacher.assessment-publication.post",
)!;
const PUBLISH_DRAFTS = ROUTES.find((route) => route.id === "teacher.assessment-publications.post")!;
const READ_ASSESSMENT = ROUTES.find((route) => route.id === "student.assessment-publication.get")!;
const bodyOf = (route: typeof LIST) => route.responses.find((r) => r.status === 200)!.body!;
const PUBLISH_ASSESSMENT_BODY = bodyOf(PUBLISH_ASSESSMENT);
const PUBLISH_DRAFTS_BODY = bodyOf(PUBLISH_DRAFTS);
const READ_ASSESSMENT_BODY = bodyOf(READ_ASSESSMENT);
const GRADE_HISTORY = ROUTES.find((route) => route.id === "teacher.work-grade.get")!;
const PUT_GRADE = ROUTES.find((route) => route.id === "teacher.work-grade.put")!;
const READ_GRADE = ROUTES.find((route) => route.id === "student.work-grade.get")!;
const COURSE_GRADES = ROUTES.find((route) => route.id === "teacher.course-work-grades.get")!;
const COURSE_GRADES_BODY = bodyOf(COURSE_GRADES);
const GRADE_HISTORY_BODY = bodyOf(GRADE_HISTORY);
const PUT_GRADE_BODY = bodyOf(PUT_GRADE);
const READ_GRADE_BODY = bodyOf(READ_GRADE);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LIST_BODY = LIST.responses.find((response) => response.status === 200)!.body!;
const SAVE_BODY = SAVE.responses.find((response) => response.status === 200)!.body!;
const PUBLISH_EXERCISE_BODY = PUBLISH_EXERCISE.responses.find(
  (response) => response.status === 200,
)!.body!;
const READ_EXERCISE_BODY = READ_EXERCISE.responses.find(
  (response) => response.status === 200,
)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

function validNoteText(text: string | null): boolean {
  return (
    text === null ||
    (text.trim() !== "" &&
      text === text.normalize("NFC") &&
      !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
      !BIDI.test(text))
  );
}

function unavailable(response: Parameters<typeof sendProblem>[0], id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

type Response = Parameters<typeof sendProblem>[0];
type Request = Parameters<Route["handle"]>[0];

/** The JSON body of a publishing route, or a refusal already sent; null when sent. */
async function jsonBody(request: Request, response: Response, maxBytes: number) {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, maxBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  return { value: json.value };
}

/** The answer to a refused publication of an assessment (teacher routes: one 403 for C-23). */
function refusedPublication(response: Response, id: string, kind: string) {
  if (kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (kind === "forbidden") return sendProblem(response, 403, "forbidden");
  if (kind === "invalid") return sendProblem(response, 422, "invalid_input");
  if (kind === "conflict") return sendProblem(response, 409, "conflict");
  return unavailable(response, id, new Error("assessment publication unavailable"));
}

/** grade_given for a first level, grade_changed for another or no level after one, else nothing. */
export function gradeActionOf(
  previous: WorkRubricLevel | null,
  saved: WorkRubricLevel | null,
): "grade_given" | "grade_changed" | null {
  if (previous === saved) return null;
  return previous === null ? "grade_given" : "grade_changed";
}

export function createWorkRubricRoutesFor(
  { withActor }: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const rubric = createWorkRubric(withActor);
  const publication = createExerciseRubricPublication(withActor);
  const assessment = createAssessmentPublication(withActor);
  const grade = createWorkGrade(withActor);
  const courseGrades = createCourseWorkGrades(withActor);
  return [
    ...createWorkRubricAidRoutesFor({ withActor }),
    {
      contract: LIST,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await rubric.list(token, documentId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "unavailable") {
            return unavailable(response, LIST.id, new Error("work rubric unavailable"));
          }
          return sendProblem(response, 404, "not_found");
        }
        const body = {
          rubricVersion: result.rubricVersion,
          marks: result.marks.map(({ criterionId, level, note }) => ({ criterionId, level, note })),
        };
        if (!Value.Check(LIST_BODY, body)) {
          return unavailable(response, LIST.id, new Error("invalid work rubric"));
        }
        sendJson(response, 200, body);
      },
    },
    // ARH-C1: one handler for the three contracts; the second one takes and compares the
    // submission, the third one saves only while there is none.
    ...[SAVE, SAVE_FOR_SUBMISSION, SAVE_FOR_DRAFT].map((contract): Route => ({
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = workIdFromPath(params?.documentId ?? "");
        const criterionId = params?.criterionId ?? "";
        if (documentId === null || !CRITERION_ID.test(criterionId)) {
          return sendProblem(response, 404, "not_found");
        }
        if (!Value.Check(contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { level, note, expectedSubmissionId, requestKey } = json.value as {
          level: WorkRubricLevel | null;
          note: string | null;
          expectedSubmissionId?: string;
          requestKey?: string;
        };
        if (!validNoteText(note)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await rubric.save(
          token,
          documentId,
          criterionId,
          level,
          note,
          contract === SAVE_FOR_DRAFT ? null : expectedSubmissionId,
          requestKey?.toLowerCase(),
        );
        if (result.status !== "saved") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "conflict") return sendProblem(response, 409, "conflict");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, contract.id, new Error("work rubric mark unavailable"));
        }
        const { criterionId: id, level: saved, note: savedNote } = result.mark;
        const body = { criterionId: id, level: saved, note: savedNote };
        if (!Value.Check(SAVE_BODY, body)) {
          return unavailable(response, contract.id, new Error("invalid work rubric mark"));
        }
        sendJson(response, 200, body);
        void recordActivity(token, withActor).catch(() => undefined);
        // KONZ-NASTAVA-SRV: the first level of a criterion is a grade given; any later
        // change or removal of it a grade changed; a note alone is no grade. A repeated request
        // (ARH-C1) saved nothing, so it is no second action.
        const gradeAction = result.replayed ? null : gradeActionOf(result.previousLevel, saved);
        if (gradeAction !== null) recordTeaching(token, response, gradeAction, "work", documentId);
      },
    })),
    {
      contract: PUBLISH_EXERCISE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          PUBLISH_EXERCISE.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUBLISH_EXERCISE.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { expectedSubmissionId, ...input } = json.value as ExerciseRubricPublicationInput & {
          expectedSubmissionId?: string | null;
        };
        if (!validNoteText(input.feedback)) return sendProblem(response, 422, "invalid_input");
        const result = await publication.publish(token, documentId, input, expectedSubmissionId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "not_found") return sendProblem(response, 404, "not_found");
        if (result.kind === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.kind === "conflict") return sendProblem(response, 409, "conflict");
        if (result.kind !== "ok" || !Value.Check(PUBLISH_EXERCISE_BODY, result.value)) {
          return unavailable(
            response,
            PUBLISH_EXERCISE.id,
            new Error("exercise rubric publication unavailable"),
          );
        }
        sendJson(response, 200, result.value);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: READ_EXERCISE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await publication.read(token, documentId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "not_found") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(READ_EXERCISE_BODY, result.value)) {
          return unavailable(
            response,
            READ_EXERCISE.id,
            new Error("exercise rubric publication unavailable"),
          );
        }
        sendJson(response, 200, result.value);
      },
    },
    {
      contract: EXERCISE_DEFINITION,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await publication.definition(token, documentId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "not_found") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(EXERCISE_DEFINITION_BODY, result.value)) {
          return unavailable(
            response,
            EXERCISE_DEFINITION.id,
            new Error("exercise rubric definition unavailable"),
          );
        }
        sendJson(response, 200, result.value);
      },
    },
    {
      contract: PUBLISH_ASSESSMENT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await jsonBody(
          request,
          response,
          PUBLISH_ASSESSMENT.request.maxBodyBytes ?? 0,
        );
        if (body === null) return;
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUBLISH_ASSESSMENT.request.body!, body.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { requestKey, ...input } = body.value as AssessmentPublicationInput & {
          expectedSubmissionId?: string | null;
          expectedPublicationId?: string | null;
          requestKey?: string;
          unassessedConfirmed?: boolean;
        };
        if (
          !validNoteText(input.feedback) ||
          input.criterionExplanations?.some(({ explanation }) => !validNoteText(explanation))
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await assessment.publish(
          token,
          documentId,
          input,
          requestKey?.toLowerCase(),
        );
        if (result.kind !== "ok") {
          return refusedPublication(response, PUBLISH_ASSESSMENT.id, result.kind);
        }
        if (!Value.Check(PUBLISH_ASSESSMENT_BODY, result.value)) {
          return unavailable(response, PUBLISH_ASSESSMENT.id, new Error("invalid publication"));
        }
        sendJson(response, 200, result.value);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: PUBLISH_DRAFTS,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await jsonBody(request, response, PUBLISH_DRAFTS.request.maxBodyBytes ?? 0);
        if (body === null) return;
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUBLISH_DRAFTS.request.body!, body.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { rubricVersion, works, expectedSubmissionIds, requestKey } = body.value as {
          rubricVersion: number;
          works: AssessmentDraftItem[];
          expectedSubmissionIds?: (string | null)[];
          requestKey?: string;
        };
        const ids = works.map(({ documentId }) => documentId);
        if (
          new Set(ids).size !== ids.length ||
          (expectedSubmissionIds !== undefined && expectedSubmissionIds.length !== works.length) ||
          works.some(({ feedback }) => !validNoteText(feedback))
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await assessment.publishDrafts(
          token,
          assignmentId,
          rubricVersion,
          works.map(({ documentId, feedback }) => ({ documentId, feedback })),
          expectedSubmissionIds,
          requestKey?.toLowerCase(),
        );
        if (result.kind !== "ok") {
          return refusedPublication(response, PUBLISH_DRAFTS.id, result.kind);
        }
        const answer = { publications: result.value };
        if (!Value.Check(PUBLISH_DRAFTS_BODY, answer)) {
          return unavailable(response, PUBLISH_DRAFTS.id, new Error("invalid publications"));
        }
        sendJson(response, 200, answer);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: READ_ASSESSMENT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await assessment.read(token, documentId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "forbidden") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(READ_ASSESSMENT_BODY, result.value)) {
          return unavailable(
            response,
            READ_ASSESSMENT.id,
            new Error("assessment publication unavailable"),
          );
        }
        sendJson(response, 200, result.value);
      },
    },
    // NF-N-OCJENA-SRV: the working grade of a graded work, never the official one (ISVU).
    {
      contract: GRADE_HISTORY,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await grade.history(token, documentId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "forbidden") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(GRADE_HISTORY_BODY, result.value)) {
          return unavailable(response, GRADE_HISTORY.id, new Error("work grade unavailable"));
        }
        sendJson(response, 200, result.value);
      },
    },
    {
      contract: PUT_GRADE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await jsonBody(request, response, PUT_GRADE.request.maxBodyBytes ?? 0);
        if (body === null) return;
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUT_GRADE.request.body!, body.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const {
          grade: value,
          reason,
          publish,
          points,
          expectedSubmissionId,
          expectedNoSubmission,
          requestKey,
          rubricVersion,
        } = body.value as Omit<WorkGradeInput, "expectedSubmissionId"> & {
          expectedSubmissionId?: string;
          expectedNoSubmission?: true;
        };
        if (!validNoteText(reason)) return sendProblem(response, 422, "invalid_input");
        if (expectedNoSubmission && expectedSubmissionId !== undefined) {
          return sendProblem(response, 422, "invalid_input");
        }
        const shown = expectedNoSubmission ? null : expectedSubmissionId;
        // OCJ-BODOVI-SRV: points only when sent; without the field the latest points stay.
        const input = {
          grade: value,
          reason,
          publish,
          ...(points === undefined ? {} : { points }),
          ...(shown === undefined ? {} : { expectedSubmissionId: shown }),
          ...(requestKey === undefined ? {} : { requestKey: requestKey.toLowerCase() }),
          ...(rubricVersion === undefined ? {} : { rubricVersion }),
        };
        const result = await grade.put(token, documentId, input);
        // OC-85: a change of a published grade asks for a confirmation at most 15 minutes old.
        if (
          result.kind === "second_factor_required" ||
          result.kind === "second_factor_enrolment_required"
        ) {
          return sendProblemWith(response, ADMIN_FORBIDDEN, {
            reason: result.kind,
            reasonKey: secondFactorReasonKey(result.kind),
          });
        }
        if (result.kind !== "ok") return refusedPublication(response, PUT_GRADE.id, result.kind);
        if (!Value.Check(PUT_GRADE_BODY, result.value)) {
          return unavailable(response, PUT_GRADE.id, new Error("invalid work grade"));
        }
        sendJson(response, 200, result.value);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: READ_GRADE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await grade.read(token, documentId);
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "forbidden") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(READ_GRADE_BODY, result.value)) {
          return unavailable(response, READ_GRADE.id, new Error("work grade unavailable"));
        }
        sendJson(response, 200, result.value);
      },
    },
    // SRV-OCJENE-KOLEGIJ-POPIS: the working grades already written in one course; read only.
    {
      contract: COURSE_GRADES,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const result = await courseGrades(token, params?.courseId ?? "");
        if (result.kind === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "not_found") return sendProblem(response, 404, "not_found");
        if (result.kind !== "ok" || !Value.Check(COURSE_GRADES_BODY, result.value)) {
          return unavailable(response, COURSE_GRADES.id, new Error("course grades unavailable"));
        }
        sendJson(response, 200, result.value);
      },
    },
  ];
}
