// POST /api/v1/teacher/courses/{courseId}/isvu-grades/preview and
// POST /api/v1/teacher/courses/{courseId}/isvu-grades/{exportId}/confirm
// (NF-N-ISVU-OCJ-SRV; contracts teacher.isvu-grades-preview.post and
// teacher.isvu-grades-confirm.post; docs/contracts/isvu-v1.md §3).
//
// A teacher of a course exports the grades they typed to the TRIAL ISVU source
// (the synthetic adapter, server/external/isvu: invented data, no network, no
// secret). Ductura never proposes, computes, sorts or keeps a grade (PG-10):
// the grades of a preview live only in this process's memory (GradePreviews)
// until the preview expires or is confirmed; the database keeps who, when and
// how many (app.isvu_grade_export_preview / _confirm) and nothing derived from
// a grade. A restart forgets every preview, and its confirmation is then 410.
//
// Order of refusals: the session (401), the request's own shape (422), the
// database's word on the relation (403 without it: another course's teacher,
// an administrator, a student; 404 for another institution's course, another
// course's assignment, another course's or teacher's export), a practice
// assignment (409), the institution's ISVU setting (503 disabled), the source
// (404 for a course it does not know). Refusals after the database answered
// roll its step back, so nothing is kept for them.
//
// Grades go to the source only through the port's GradeConfirmation, made here
// after the teacher's confirmation and in the same transaction that records
// it; when the source refuses, the transaction rolls back and nothing is
// recorded as sent.
import { Value } from "@sinclair/typebox/value";

import { isvuGradesConfirmPost, isvuGradesPreviewPost } from "../../contracts/index.ts";
import {
  IsvuGradeRollback,
  type IsvuGradeExports,
  type IsvuGradeStep,
} from "../../database/index.ts";
import {
  confirmGradeBatch,
  GRADE_BATCH_MAX_ROWS,
  gradeBatchSha256,
  isGrade,
  type IsvuGradeRow,
  type IsvuPort,
} from "../../external/isvu/index.ts";

import {
  decodeOnce,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_COURSE_KEY = /^[A-Za-z0-9._-]{1,64}$/;
/** At most this many previews held at once; past it a new one is 503. */
export const GRADE_PREVIEWS_MAX = 1000;

export type GradeInput = {
  readonly sourceCourseKey: string;
  readonly assignmentId: string | null;
  readonly grades: readonly { readonly studentId: string; readonly grade: number }[];
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

/**
 * Exactly {sourceCourseKey, grades, assignmentId?}: a valid key, 1 to 1000
 * rows of exactly {studentId, grade} with a UUID and a whole number 1 to 5,
 * no student twice (ids compared in lower case), assignmentId a UUID or null.
 * Ids come back in lower case. Null for anything else (422).
 */
export function parseGradePreviewBody(value: unknown): GradeInput | null {
  if (!isObject(value) || !hasExactly(value, ["sourceCourseKey", "grades"], ["assignmentId"])) {
    return null;
  }
  const { sourceCourseKey, grades } = value;
  const assignmentId = value.assignmentId ?? null;
  if (typeof sourceCourseKey !== "string" || !SOURCE_COURSE_KEY.test(sourceCourseKey)) return null;
  if (assignmentId !== null && (typeof assignmentId !== "string" || !UUID.test(assignmentId))) {
    return null;
  }
  if (!Array.isArray(grades) || grades.length < 1 || grades.length > GRADE_BATCH_MAX_ROWS) {
    return null;
  }
  const seen = new Set<string>();
  const rows: { studentId: string; grade: number }[] = [];
  for (const row of grades as unknown[]) {
    if (!isObject(row) || !hasExactly(row, ["studentId", "grade"])) return null;
    const { studentId, grade } = row;
    if (typeof studentId !== "string" || !UUID.test(studentId) || !isGrade(grade)) return null;
    const id = studentId.toLowerCase();
    if (seen.has(id)) return null;
    seen.add(id);
    rows.push({ studentId: id, grade });
  }
  return {
    sourceCourseKey,
    assignmentId: assignmentId === null ? null : (assignmentId as string).toLowerCase(),
    grades: rows,
  };
}

/** Exactly {requestKey} with a UUID, in lower case; null for anything else (422). */
export function parseGradeConfirmBody(value: unknown): { readonly requestKey: string } | null {
  if (!isObject(value) || !hasExactly(value, ["requestKey"])) return null;
  const key = value.requestKey;
  return typeof key === "string" && UUID.test(key) ? { requestKey: key.toLowerCase() } : null;
}

type HeldPreview = {
  readonly courseId: string;
  readonly sourceCourseKey: string;
  readonly expiresAtMs: number;
  /** Only the ready rows: the ones a confirmation sends. */
  readonly ready: readonly IsvuGradeRow[];
  /**
   * The source already received this batch in a confirmation whose
   * transaction did not commit: a retry records the confirmation and does not
   * send it again.
   */
  readonly delivered?: true;
};

/**
 * The previews of this process, by export id, each until its expiry. The only
 * place a grade is held; it is never written anywhere. Expired previews are
 * dropped on every hold and by a timer every `sweepEveryMs`, so an abandoned
 * preview's grades leave memory at most that long after its expiry even when
 * no request comes.
 */
export type GradePreviews = {
  hold(exportId: string, preview: HeldPreview): boolean;
  take(exportId: string, courseId: string): HeldPreview | undefined;
  /** Marks a held preview's batch as received by the source. */
  delivered(exportId: string): void;
  forget(exportId: string): void;
  /** Drops every expired preview now. */
  sweep(): void;
  /** How many previews are held; for tests. */
  size(): number;
  /** Stops the timer. */
  close(): void;
};

/** How often expired previews are dropped without a request. */
export const GRADE_PREVIEWS_SWEEP_MS = 60_000;

export function createGradePreviews(
  now: () => number = Date.now,
  max = GRADE_PREVIEWS_MAX,
  sweepEveryMs = GRADE_PREVIEWS_SWEEP_MS,
): GradePreviews {
  const held = new Map<string, HeldPreview>();
  const sweep = () => {
    const at = now();
    for (const [id, preview] of held) if (preview.expiresAtMs <= at) held.delete(id);
  };
  // unref: the timer never keeps the process alive on its own.
  const timer = setInterval(sweep, sweepEveryMs);
  timer.unref();
  return {
    hold(exportId, preview) {
      sweep();
      if (held.size >= max) return false;
      held.set(exportId, preview);
      return true;
    },
    take(exportId, courseId) {
      const preview = held.get(exportId);
      if (preview === undefined) return undefined;
      if (preview.expiresAtMs <= now()) {
        held.delete(exportId);
        return undefined;
      }
      return preview.courseId === courseId ? preview : undefined;
    },
    delivered(exportId) {
      const preview = held.get(exportId);
      if (preview !== undefined) held.set(exportId, { ...preview, delivered: true });
    },
    forget(exportId) {
      held.delete(exportId);
    },
    sweep,
    size: () => held.size,
    close: () => clearInterval(timer),
  };
}

export type IsvuGradeRouteOptions = {
  readonly exports: IsvuGradeExports;
  /** The port of an institution: null when its setting is off (503 disabled). */
  readonly portFor: (institutionSlug: string | null) => IsvuPort | null;
  readonly previews: GradePreviews;
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

type Refused = { readonly refused: readonly [number, string] };
const REFUSED = {
  disabled: { refused: [503, "disabled"] },
  notFound: { refused: [404, "not_found"] },
  unavailable: { refused: [503, "unavailable"] },
  alreadyConfirmed: { refused: [409, "already_confirmed"] },
  expired: { refused: [410, "import_expired"] },
} as const satisfies Record<string, Refused>;

const STEP_REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid", [422, "invalid_input"]],
  ["practice_assignment", [409, "practice_assignment"]],
] as const);

type Answer = { readonly body: Readonly<Record<string, unknown>> } | Refused;

/** The answer of a step: its body, or the status and code of its refusal. */
function answerOf(step: IsvuGradeStep<Answer>): Answer {
  if (step.status === "done" || step.status === "rolled_back") return step.value;
  return { refused: STEP_REFUSALS.get(step.status) ?? [503, "unavailable"] };
}

export function createIsvuGradeRoutes(options: IsvuGradeRouteOptions): Route[] {
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const touch = (token: string) => void options.recordActivity(token).catch(() => undefined);
  const previewBody = isvuGradesPreviewPost.responses[0].body;
  const confirmBody = isvuGradesConfirmPost.responses[0].body;

  const send = (response: Parameters<Route["handle"]>[1], answer: Answer, schema: unknown) => {
    if ("refused" in answer) return sendProblem(response, answer.refused[0], answer.refused[1]);
    if (!Value.Check(schema as Parameters<typeof Value.Check>[0], answer.body)) {
      throw new Error("answer outside the contract");
    }
    sendJson(response, 200, answer.body);
  };

  const preview: Route = {
    contract: isvuGradesPreviewPost,
    async handle(request, response, params) {
      const courseId = decodeOnce(params?.courseId);
      const maxBytes = isvuGradesPreviewPost.request.maxBodyBytes ?? 131072;
      const input = await readInstitutionJson(request, response, [courseId], maxBytes, timeoutMs);
      if (input === null) return;
      const body = parseGradePreviewBody(input.value);
      if (body === null) return sendProblem(response, 422, "invalid_input");
      const course = courseId.toLowerCase();
      try {
        const step = await options.exports.preview<Answer>(
          input.token,
          {
            courseId: course,
            assignmentId: body.assignmentId,
            studentIds: body.grades.map((g) => g.studentId),
          },
          async (previewed) => {
            const port = options.portFor(previewed.institutionSlug);
            if (port === null) throw new IsvuGradeRollback<Answer>(REFUSED.disabled);
            const roster = await port.listEnrolled(body.sourceCourseKey);
            if (roster === null) throw new IsvuGradeRollback<Answer>(REFUSED.notFound);
            const listed = new Set(roster.map((row) => row.identifier.toLowerCase()));
            const identifiers = new Map(previewed.students.map((s) => [s.studentId, s.identifier]));
            const rows = body.grades.map((g) => {
              const identifier = identifiers.get(g.studentId);
              const ready = identifier !== undefined && listed.has(identifier);
              return {
                ...g,
                identifier,
                rowStatus: ready ? ("ready" as const) : ("not_enrolled" as const),
              };
            });
            const ready = rows.flatMap((row) =>
              row.rowStatus === "ready" && row.identifier !== undefined
                ? [{ identifier: row.identifier, grade: row.grade }]
                : [],
            );
            const held = options.previews.hold(previewed.exportId, {
              courseId: course,
              sourceCourseKey: body.sourceCourseKey,
              expiresAtMs: Date.parse(previewed.expiresAt),
              ready,
            });
            if (!held) throw new IsvuGradeRollback<Answer>(REFUSED.unavailable);
            return {
              body: {
                exportId: previewed.exportId,
                mode: port.mode,
                expiresAt: previewed.expiresAt,
                counts: { ready: ready.length, notEnrolled: rows.length - ready.length },
                rows: rows.map((row) => ({
                  studentId: row.studentId,
                  grade: row.grade,
                  rowStatus: row.rowStatus,
                })),
              },
            };
          },
        );
        send(response, answerOf(step), previewBody);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), isvuGradesPreviewPost.id);
        return sendProblem(response, 503, "unavailable");
      }
      touch(input.token);
    },
  };

  const confirm: Route = {
    contract: isvuGradesConfirmPost,
    async handle(request, response, params) {
      const courseId = decodeOnce(params?.courseId);
      const exportId = decodeOnce(params?.exportId);
      const maxBytes = isvuGradesConfirmPost.request.maxBodyBytes ?? 1024;
      const input = await readInstitutionJson(
        request,
        response,
        [courseId, exportId],
        maxBytes,
        timeoutMs,
      );
      if (input === null) return;
      const body = parseGradeConfirmBody(input.value);
      if (body === null) return sendProblem(response, 422, "invalid_input");
      const course = courseId.toLowerCase();
      const id = exportId.toLowerCase();
      const held = options.previews.take(id, course);
      try {
        const step = await options.exports.confirm<Answer>(
          input.token,
          {
            courseId: course,
            exportId: id,
            requestKey: body.requestKey,
            sent: held?.ready.length ?? null,
          },
          async (confirmation) => {
            const port = options.portFor(confirmation.institutionSlug);
            if (port === null) throw new IsvuGradeRollback<Answer>(REFUSED.disabled);
            if (confirmation.outcome === "expired") return REFUSED.expired;
            if (confirmation.outcome === "already_confirmed") return REFUSED.alreadyConfirmed;
            // The database holds this export's row locked (FOR UPDATE) from here
            // to the commit, so the preview is read again: a confirmation that
            // waited for the lock sees the delivery of one that held it and
            // rolled back, and does not send the same grades twice.
            const current =
              confirmation.outcome === "confirmed" ? options.previews.take(id, course) : undefined;
            if (confirmation.outcome === "confirmed" && current === undefined) {
              // Expired in memory since it was read: nothing recorded, nothing sent.
              throw new IsvuGradeRollback<Answer>(REFUSED.expired);
            }
            if (current !== undefined && current.ready.length > 0 && current.delivered !== true) {
              const batch = current.ready;
              const outcome = await port.submitGrades(
                current.sourceCourseKey,
                batch,
                confirmGradeBatch({
                  sourceCourseKey: current.sourceCourseKey,
                  batchSha256: gradeBatchSha256(batch),
                }),
              );
              if (!outcome.ok || outcome.sent !== batch.length) {
                throw new IsvuGradeRollback<Answer>(REFUSED.unavailable);
              }
              // Received: should the commit fail now, a retry must not send again.
              options.previews.delivered(id);
            }
            return {
              body: {
                sent: confirmation.sentCount,
                mode: port.mode,
                confirmedAt: confirmation.confirmedAt,
                replayed: confirmation.outcome === "replayed",
              },
            };
          },
        );
        const answer = answerOf(step);
        // Only once the confirmation committed: until then a retry needs the preview.
        if (step.status === "done" && "body" in answer) options.previews.forget(id);
        send(response, answer, confirmBody);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), isvuGradesConfirmPost.id);
        return sendProblem(response, 503, "unavailable");
      }
      touch(input.token);
    },
  };

  return [preview, confirm];
}
