// PRISTUP-ROK-SRV: the HTTP edge of the end date of a role (institution.role-expiry.post), exactly
// as its contract stands. The person and the role come only from the path, the end date and the
// reason only from the body, the caller and the institution only from the session; who may is the
// SECURITY DEFINER RPC's (app.set_role_expiry). The order: the session cookie (401), the path id a
// UUID (422), the media type (415), the bounded body (413, 408, 400), strict JSON (400), the role
// teacher or admin and exactly {expiresAt, reason} within their patterns (422); origin is pipeline
// step 7. A caller who is not an administrator, or names their own role, is 403; a role not in
// force of the caller's institution reads 404. The last administrator with no end date is 409,
// whether the RPC refuses it or the check at commit does. A log line carries the route and the
// error, never an id, a date or the reason.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  EXPIRY_ROLES,
  ExpiryInstant,
  GrantReason,
  roleExpiryRoutes,
} from "../../contracts/index.ts";
import {
  createRoleExpiryStore,
  type RoleExpiryStore,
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

const [EXPIRY] = roleExpiryRoutes;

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

function failure(response: ServerResponse, error: unknown): void {
  const refusal = REFUSALS.get(codeOf(error));
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), EXPIRY.id);
  sendProblem(response, 503, "unavailable");
}

type ExpiryInput = { readonly expiresAt: string | null; readonly reason: string | null };

/** Exactly {expiresAt, reason} within the contract's patterns; anything else is no change. */
function inputOf(value: unknown): ExpiryInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "expiresAt" || keys[1] !== "reason") return null;
  const { expiresAt, reason } = value as { expiresAt?: unknown; reason?: unknown };
  if (
    expiresAt !== null &&
    (typeof expiresAt !== "string" || !Value.Check(ExpiryInstant, expiresAt))
  ) {
    return null;
  }
  // The pattern admits a calendar day that does not exist; Date rejects it, and so would the RPC.
  if (expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) return null;
  if (expiresAt !== null && new Date(expiresAt).toISOString() !== expiresAt) return null;
  if (reason !== null && (typeof reason !== "string" || !Value.Check(GrantReason, reason)))
    return null;
  return { expiresAt, reason };
}

function roleOf(value: string): (typeof EXPIRY_ROLES)[number] | null {
  return (EXPIRY_ROLES as readonly string[]).includes(value)
    ? (value as (typeof EXPIRY_ROLES)[number])
    : null;
}

export type RoleExpiryRouteOptions = {
  readonly store: RoleExpiryStore;
  /** Session activity for an accepted change (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createRoleExpiryRoutes(options: RoleExpiryRouteOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const answerBody = EXPIRY.responses[0].body;
  return [
    {
      contract: EXPIRY,
      async handle(request, response, params) {
        const userId = decodeOnce(params?.userId);
        const input = await readInstitutionJson(
          request,
          response,
          [userId],
          EXPIRY.request.maxBodyBytes ?? 4096,
          timeoutMs,
        );
        if (input === null) return;
        const role = roleOf(decodeOnce(params?.role));
        const change = inputOf(input.value);
        if (role === null || change === null) return sendProblem(response, 422, "invalid_input");
        try {
          const changed = await store.setExpiry(
            input.token,
            userId.toLowerCase(),
            role,
            change.expiresAt,
            change.reason,
          );
          const body = { changed };
          if (!Value.Check(answerBody, body)) {
            throw new Error("role expiry answer outside its contract");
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
export function createRoleExpiryRoutesFor(main: { readonly withActor: WithActor }): Route[] {
  return createRoleExpiryRoutes({
    store: createRoleExpiryStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
