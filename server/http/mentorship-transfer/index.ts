// NF-A-MENTOR-PRIJENOS-SRV (Ductus#2071): the HTTP edge of the transfer of a leaving mentor's work
// (mentorship.transfer-preview.get, mentorship.transfer.post) and of the student's notices
// (mentorship.mentor-changes.list.get), exactly as their contracts stand. The person comes only
// from the path, the new teacher only from the body, the caller and the institution only from the
// session; who may is the SECURITY DEFINER RPC's (migration 20261223170000). The administrator
// routes: the session cookie (401), the path id a UUID (422), then for the transfer the media type
// (415), the bounded body (413, 408, 400), strict JSON (400) and exactly {toTeacherId} (422); origin
// is pipeline step 7. A caller who is not an administrator is 403; a person who is not of the
// caller's institution reads 404, as a missing one. A log line carries the route and the error,
// never an id.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  MENTOR_CHANGES_PAGE_SIZE,
  MentorChangeNotificationsPage,
  mentorshipTransferRoutes,
} from "../../contracts/index.ts";
import {
  createMentorshipTransferStore,
  type MentorshipTransferStore,
  type WithActor,
} from "../../database/index.ts";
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

const [PREVIEW, TRANSFER, CHANGES] = mentorshipTransferRoutes;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const NOTIFICATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The refusal a database error stands for on an administrator route, or undefined. */
const ADMIN_REFUSALS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD422", [422, "invalid_input"]],
]);

function codeOf(error: unknown): unknown {
  try {
    return error && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function failure(
  response: ServerResponse,
  error: unknown,
  operation: string,
  refusals: ReadonlyMap<unknown, readonly [number, string]>,
): void {
  const refusal = refusals.get(codeOf(error));
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), operation);
  sendProblem(response, 503, "unavailable");
}

/** Exactly {toTeacherId} with a UUID in any case; anything else is not a transfer. */
function toTeacherOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  const toTeacherId = (value as { toTeacherId?: unknown }).toTeacherId;
  if (keys.length !== 1 || keys[0] !== "toTeacherId" || typeof toTeacherId !== "string")
    return null;
  return UUID.test(toTeacherId) ? toTeacherId.toLowerCase() : null;
}

export type MentorshipTransferRouteOptions = {
  readonly store: MentorshipTransferStore;
  /** Session activity for an accepted transfer (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createMentorshipTransferRoutes(options: MentorshipTransferRouteOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const previewBody = PREVIEW.responses[0].body;
  const transferBody = TRANSFER.responses[0].body;
  return [
    {
      contract: PREVIEW,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const teacherId = decodeOnce(params?.teacherId);
        if (!UUID.test(teacherId)) return sendProblem(response, 422, "invalid_input");
        try {
          const preview = await store.preview(token, teacherId.toLowerCase());
          if (preview === null) return sendProblem(response, 404, "not_found");
          if (!Value.Check(previewBody, preview)) {
            throw new Error("mentorship transfer preview outside its contract");
          }
          sendJson(response, 200, preview);
        } catch (error) {
          failure(response, error, PREVIEW.id, ADMIN_REFUSALS);
        }
      },
    },
    {
      contract: TRANSFER,
      async handle(request, response, params) {
        const teacherId = decodeOnce(params?.teacherId);
        const input = await readInstitutionJson(
          request,
          response,
          [teacherId],
          TRANSFER.request.maxBodyBytes ?? 1024,
          timeoutMs,
        );
        if (input === null) return;
        const toTeacherId = toTeacherOf(input.value);
        if (toTeacherId === null) return sendProblem(response, 422, "invalid_input");
        try {
          const outcome = await store.transfer(input.token, teacherId.toLowerCase(), toTeacherId);
          const body = {
            transferId: outcome.transferId,
            mentorships: outcome.mentorships,
            committees: outcome.committees,
          };
          if (!Value.Check(transferBody, body)) {
            throw new Error("mentorship transfer answer outside its contract");
          }
          sendJson(response, 200, body);
        } catch (error) {
          return failure(response, error, TRANSFER.id, ADMIN_REFUSALS);
        }
        // Only an accepted answer counts, once written; a failure costs only the touch.
        void options.recordActivity(input.token).catch(() => undefined);
      },
    },
    {
      contract: CHANGES,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (
          query.size > Number(before !== null) ||
          (before !== null && !NOTIFICATION_ID.test(before))
        )
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await store.mentorChanges(token, before?.toLowerCase() ?? null);
          const page = rows.slice(0, MENTOR_CHANGES_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? (page.at(-1)?.id ?? null) : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(MentorChangeNotificationsPage, body))
            throw new Error("mentor change inbox response outside its contract");
          sendJson(response, 200, body);
        } catch (error) {
          // A cursor that is not the caller's own of this kind reads as not there.
          failure(
            response,
            error,
            CHANGES.id,
            new Map([
              ["ZD401", [401, "unauthorized"]],
              ["ZD403", [404, "not_found"]],
            ]),
          );
        }
      },
    },
  ];
}

/** The routes over the main database; server/server.ts mounts them. */
export function createMentorshipTransferRoutesFor(main: {
  readonly withActor: WithActor;
}): Route[] {
  return createMentorshipTransferRoutes({
    store: createMentorshipTransferStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
