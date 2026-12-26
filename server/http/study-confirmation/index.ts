// IDN-1-SRV: the HTTP edge of a student's study status at the institution
// (institution.study-status.get and .post), exactly as the contract stands. The person comes only
// from the path, the three values only from the body, the caller and the institution only from the
// session; who may is the SECURITY DEFINER RPCs'. The order of the POST: the session cookie (401),
// the path id a UUID (422), the media type (415), the bounded body (413, 408, 400), strict JSON
// (400), exactly the three values within their ranges (422); origin is pipeline step 7. The read:
// another site (403), the session (401), the path id (422). A read that was sent is recorded once
// as log_read on the institution, without the student it was about. A log line of an error carries
// the route and the error, never an id or a value.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { studyStatusGet, studyStatusPost } from "../../contracts/index.ts";
import {
  createStudyConfirmationStore,
  type StudyConfirmationStore,
  type StudyValues,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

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

/** The refusal a database error stands for, or undefined. */
const REFUSALS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);

function codeOf(error: unknown): unknown {
  try {
    return error && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function failure(response: ServerResponse, error: unknown, routeId: string): void {
  const refusal = REFUSALS.get(codeOf(error));
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), routeId);
  sendProblem(response, 503, "unavailable");
}

/** Exactly the three values of the contract, a year within the study; anything else is null. */
export function studyValuesOf(value: unknown): StudyValues | null {
  if (!Value.Check(studyStatusPost.request.body, value)) return null;
  return value.yearOfStudy <= value.programYears ? value : null;
}

export type StudyConfirmationOptions = {
  readonly store: StudyConfirmationStore;
  /** Session activity for an accepted confirmation (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createStudyConfirmationRoutes(options: StudyConfirmationOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return [
    {
      contract: studyStatusGet,
      async handle(request, response, params) {
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const userId = decodeOnce(params?.userId);
        if (!UUID.test(userId)) return sendProblem(response, 422, "invalid_input");
        try {
          const { status, viewer } = await store.read(token, userId.toLowerCase());
          const body = { status };
          if (!Value.Check(studyStatusGet.responses[0].body, body)) {
            throw new Error("study status answer outside its contract");
          }
          sendJson(response, 200, body);
          options.record?.({
            actorKind: "account",
            actorId: viewer.userId,
            actorRole: "institution_admin",
            action: "log_read",
            subjectKind: "institution",
            subjectId: viewer.institutionId,
            requestId: requestIdOf(response),
          });
        } catch (error) {
          if (!response.headersSent) return failure(response, error, studyStatusGet.id);
          reportServerError("route", error, requestIdOf(response), studyStatusGet.id);
        }
      },
    },
    {
      contract: studyStatusPost,
      async handle(request, response, params) {
        const userId = decodeOnce(params?.userId);
        const input = await readInstitutionJson(
          request,
          response,
          [userId],
          studyStatusPost.request.maxBodyBytes,
          timeoutMs,
        );
        if (input === null) return;
        const values = studyValuesOf(input.value);
        if (values === null) return sendProblem(response, 422, "invalid_input");
        try {
          const changed = await store.confirm(input.token, userId.toLowerCase(), values);
          sendJson(response, 200, { changed });
        } catch (error) {
          return failure(response, error, studyStatusPost.id);
        }
        // Only an accepted answer counts, once written; a failure costs only the touch.
        void options.recordActivity(input.token).catch(() => undefined);
      },
    },
  ];
}

/** Both routes over the main database; server/server.ts mounts them. */
export function createStudyConfirmationRoutesFor(
  main: { readonly withActor: WithActor },
  options: Pick<StudyConfirmationOptions, "record"> = {},
): Route[] {
  return createStudyConfirmationRoutes({
    store: createStudyConfirmationStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
    ...options,
  });
}
