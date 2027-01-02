// FAK-16-SRV: the HTTP edge of a student's studies at the faculties of one institution, exactly as
// the contract stands (server/contracts/routes/unit-studies.ts). The person and the unit come only
// from the path, the values only from the body, the caller and the institution only from the
// session; who may is the SECURITY DEFINER RPCs'. What goes out is checked against the contract.
// The administrator's read is recorded once as log_read on the institution, without the student it
// was about. A log line of an error carries the route and the error, never an id or a value.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  mentorshipRequestUnitsGet,
  ownUnitStudiesGet,
  unitMentorshipRequestPost,
  unitStudiesGet,
  unitStudyPut,
  UnitId,
} from "../../contracts/index.ts";
import {
  createUnitStudyStore,
  type StudyValues,
  type UnitStudyStore,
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

function failure(response: ServerResponse, error: unknown, routeId: string): void {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  // Not being allowed to ask reads as not existing, as in mentorship.requests.post.
  const refusal =
    code === "ZD403" && routeId === unitMentorshipRequestPost.id
      ? ([404, "not_found"] as const)
      : REFUSALS.get(code);
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), routeId);
  sendProblem(response, 503, "unavailable");
}

/** The session of a read from this site, or null when it already answered. */
function readerOf(request: IncomingMessage, response: ServerResponse): string | null {
  const site = request.headersDistinct["sec-fetch-site"];
  if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
    sendProblem(response, 403, "forbidden");
    return null;
  }
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token !== undefined) return token;
  sendProblem(response, 401, "unauthorized");
  return null;
}

/** The study of the body, null to end it; undefined for a body outside the contract. */
export function studyOf(value: unknown): StudyValues | null | undefined {
  if (!Value.Check(unitStudyPut.request.body, value)) return undefined;
  const { study } = value;
  return study === null || study.yearOfStudy <= study.programYears ? study : undefined;
}

export type UnitStudyOptions = {
  readonly store: UnitStudyStore;
  /** Session activity for an accepted change (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createUnitStudyRoutes(options: UnitStudyOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const touch = (token: string) => void options.recordActivity(token).catch(() => undefined);

  /** A read without ids in the path. */
  const ownRead = (
    contract: Route["contract"] & { readonly responses: readonly { readonly body?: TSchema }[] },
    read: (token: string) => Promise<unknown>,
  ): Route => ({
    contract,
    async handle(request, response) {
      const token = readerOf(request, response);
      if (token === null) return;
      try {
        const body = await read(token);
        if (!Value.Check(contract.responses[0]!.body!, body)) {
          throw new Error("unit study answer outside its contract");
        }
        sendJson(response, 200, body);
      } catch (error) {
        failure(response, error, contract.id);
      }
    },
  });

  return [
    {
      contract: unitStudiesGet,
      async handle(request, response, params) {
        const token = readerOf(request, response);
        if (token === null) return;
        const userId = decodeOnce(params?.userId);
        if (!UUID.test(userId)) return sendProblem(response, 422, "invalid_input");
        try {
          const { studies, viewer } = await store.list(token, userId.toLowerCase());
          const body = { studies };
          if (!Value.Check(unitStudiesGet.responses[0].body, body)) {
            throw new Error("unit study answer outside its contract");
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
          if (!response.headersSent) return failure(response, error, unitStudiesGet.id);
          reportServerError("route", error, requestIdOf(response), unitStudiesGet.id);
        }
      },
    },
    {
      contract: unitStudyPut,
      async handle(request, response, params) {
        const userId = decodeOnce(params?.userId);
        const unitId = decodeOnce(params?.unitId);
        const input = await readInstitutionJson(
          request,
          response,
          [userId],
          unitStudyPut.request.maxBodyBytes,
          timeoutMs,
        );
        if (input === null) return;
        const study = studyOf(input.value);
        if (study === undefined || !Value.Check(UnitId, unitId)) {
          return sendProblem(response, 422, "invalid_input");
        }
        try {
          const changed = await store.set(input.token, userId.toLowerCase(), unitId, study);
          sendJson(response, 200, { changed });
        } catch (error) {
          return failure(response, error, unitStudyPut.id);
        }
        touch(input.token);
      },
    },
    ownRead(ownUnitStudiesGet, async (token) => ({ studies: await store.own(token) })),
    {
      contract: unitMentorshipRequestPost,
      async handle(request, response, params) {
        const unitId = decodeOnce(params?.unitId);
        const input = await readInstitutionJson(
          request,
          response,
          [],
          unitMentorshipRequestPost.request.maxBodyBytes,
          timeoutMs,
        );
        if (input === null) return;
        const { token, value } = input;
        if (
          !Value.Check(unitMentorshipRequestPost.request.body, value) ||
          !Value.Check(UnitId, unitId)
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        try {
          const teacherId = value.teacherId.toLowerCase();
          const requestId = await store.request(token, unitId, teacherId, value.workType);
          sendJson(response, 201, { requestId, state: "requested" });
        } catch (error) {
          return failure(response, error, unitMentorshipRequestPost.id);
        }
        touch(token);
      },
    },
    ownRead(mentorshipRequestUnitsGet, async (token) => ({
      requests: await store.requestUnits(token),
    })),
  ];
}

/** The five routes over the main database; server/server.ts mounts them. */
export function createUnitStudyRoutesFor(
  main: { readonly withActor: WithActor },
  options: Pick<UnitStudyOptions, "record"> = {},
): Route[] {
  return createUnitStudyRoutes({
    store: createUnitStudyStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
    ...options,
  });
}
