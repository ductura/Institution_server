// PRISTUP-ODLAZAK-SRV: the HTTP edge of a person leaving the institution
// (institution.person-offboarding.post), exactly as its contract stands. The person comes only
// from the path, the reason only from the body, the caller and the institution only from the
// session; who may is the SECURITY DEFINER RPC's (app.offboard_person). The order: the session
// cookie (401), the path id a UUID (422), the media type (415), the bounded body (413, 408, 400),
// strict JSON (400) and exactly {reason} within its pattern (422); origin is pipeline step 7. A
// caller who is not an administrator, or names themself, is 403; a person who is not of the
// caller's institution reads 404, as a missing one. A log line carries the route and the error,
// never an id or the reason.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { OffboardingReason, personOffboardingRoutes } from "../../contracts/index.ts";
import {
  createPersonOffboardingStore,
  type PersonOffboardingStore,
  type WithActor,
} from "../../database/index.ts";
import { recordActivity } from "../../session/index.ts";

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

const [OFFBOARD] = personOffboardingRoutes;

/** The refusal a database error stands for, or undefined. */
const REFUSALS = new Map<unknown, readonly [number, string]>([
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

function failure(response: ServerResponse, error: unknown): void {
  const refusal = REFUSALS.get(codeOf(error));
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), OFFBOARD.id);
  sendProblem(response, 503, "unavailable");
}

/** Exactly {reason} within the contract's pattern; anything else is not an offboarding. */
function reasonOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  const reason = (value as { reason?: unknown }).reason;
  if (keys.length !== 1 || keys[0] !== "reason" || typeof reason !== "string") return null;
  return Value.Check(OffboardingReason, reason) ? reason : null;
}

export type PersonOffboardingRouteOptions = {
  readonly store: PersonOffboardingStore;
  /** Session activity for an accepted offboarding (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createPersonOffboardingRoutes(options: PersonOffboardingRouteOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const answerBody = OFFBOARD.responses[0].body;
  return [
    {
      contract: OFFBOARD,
      async handle(request, response, params) {
        const userId = decodeOnce(params?.userId);
        const input = await readInstitutionJson(
          request,
          response,
          [userId],
          OFFBOARD.request.maxBodyBytes ?? 4096,
          timeoutMs,
        );
        if (input === null) return;
        const reason = reasonOf(input.value);
        if (reason === null) return sendProblem(response, 422, "invalid_input");
        try {
          const outcome = await store.offboard(input.token, userId.toLowerCase(), reason);
          const body = {
            offboardingId: outcome.offboardingId,
            revokedRoles: outcome.revokedRoles,
            closedSessions: outcome.closedSessions,
          };
          if (!Value.Check(answerBody, body)) {
            throw new Error("person offboarding answer outside its contract");
          }
          sendJson(response, 200, body);
        } catch (error) {
          return failure(response, error);
        }
        // Only an accepted answer counts, once written; a failure costs only the touch.
        void options.recordActivity(input.token).catch(() => undefined);
      },
    },
  ];
}

/** The route over the main database; server/server.ts mounts it. */
export function createPersonOffboardingRoutesFor(main: { readonly withActor: WithActor }): Route[] {
  return createPersonOffboardingRoutes({
    store: createPersonOffboardingStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
