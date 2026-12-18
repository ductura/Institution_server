// IDE-2FA-SRV-PROVEDBA: every route of an institution's administrator
// (contract access "institution_admin", and the signed_in routes of
// SIGNED_IN_ADMIN_ROUTE_IDS that give an administrator more) needs a confirmed second factor in
// THIS session, a TOTP code or a security key (WebAuthn). server/server.ts
// wraps the mounted routes once with withSecondFactorGate, so such a route
// cannot be mounted without it. The operator keeps its own WebAuthn check.
//
// IDE-2FA-SRV-NASTAVNIK: a teacher's route (needsTeacherSecondFactorRoute) is
// gated the same way, but asks for the factor only of a confirmed teacher of an
// institution whose administrator turned "teachers must use two-step sign-in"
// ON (teacherRequired); while it is OFF a teacher's route runs as before. A
// teacher's route without a declared 403 forbidden still answers the same
// ADMIN_FORBIDDEN problem when it refuses.
//
// Before the handler the gate reads the session's second-factor state
// (app.my_second_factor, the same reader as GET /api/v1/auth/second-factor):
// - no session cookie: the handler answers it as before (401);
// - the session is not live: 401 unauthorized;
// - the state cannot be read: 503 unavailable, never through (fail closed);
// - no second factor is required of the account for this route (an
//   administrator's route: not an administrator; a teacher's route: not a
//   teacher, or the setting OFF): the handler decides as before;
// - required and confirmed in this session: the handler runs;
// - required and not confirmed: 403 forbidden with the reason
//   second_factor_enrolment_required (nothing enrolled) or
//   second_factor_required (confirm the factor), and the handler never runs.
// The confirmation lasts as long as the database keeps the session's proof
// (a TOTP proof the whole session); a fresher proof for sensitive actions is a
// later step-up task. Routes to get the proof (/api/v1/auth/*), logout and
// health are never an administrator's route, which wrap time checks.
import {
  ADMIN_FORBIDDEN,
  needsSecondFactorRoute,
  needsTeacherSecondFactorRoute,
  ROUTES,
  secondFactorReasonKey,
  type ErrorSpec,
  type SecondFactorReason,
} from "../contracts/index.ts";
import type { SecondFactorStatus, SecondFactorStatusReader } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblemWith } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import type { Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

const BY_ID: ReadonlyMap<string, (typeof ROUTES)[number]> = new Map(
  ROUTES.map((route) => [route.id, route]),
);

/** Paths that must stay reachable without the proof: getting it, logout and health. */
const EXEMPT_PREFIXES = ["/api/v1/auth/", "/api/v1/health", "/api/v1/platform/"] as const;

/** Whether the gate covers the route of this id as an administrator's route (needsSecondFactorRoute). */
export function needsSecondFactor(id: string): boolean {
  const route = BY_ID.get(id);
  return route !== undefined && needsSecondFactorRoute(route);
}

/** Whether the gate covers the route of this id as a teacher's route (needsTeacherSecondFactorRoute). */
export function needsTeacherSecondFactor(id: string): boolean {
  const route = BY_ID.get(id);
  return route !== undefined && needsTeacherSecondFactorRoute(route);
}

/** The reason of a refusal, from the session's state. */
export function secondFactorReason(state: SecondFactorStatus): SecondFactorReason {
  return state.totp !== "active" && !state.webauthn
    ? "second_factor_enrolment_required"
    : "second_factor_required";
}

function forbiddenOf(id: string, teacher: boolean): ErrorSpec {
  const spec = BY_ID.get(id)?.errors.find((e) => e.status === 403 && e.code === "forbidden");
  if (spec !== undefined && (!teacher || spec === ADMIN_FORBIDDEN)) return spec;
  if (teacher) return ADMIN_FORBIDDEN;
  throw new Error(`second-factor gate: ${id} has no 403 forbidden`);
}

function gated(route: Route, status: SecondFactorStatusReader, teacher: boolean): Route {
  const id = route.contract.id;
  const forbidden = forbiddenOf(id, teacher);
  const requiredOf = (state: SecondFactorStatus): boolean =>
    teacher ? state.teacherRequired : state.adminRequired;
  const handle: Route["handle"] = async (request, response, params) => {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    // No session: the handler refuses it as before, and nothing runs.
    if (token === undefined) return route.handle(request, response, params);
    let result: Awaited<ReturnType<SecondFactorStatusReader>>;
    try {
      result = await status(token);
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
      return refuse(response, 503, "unavailable");
    }
    if (result.status === "unauthenticated") return refuse(response, 401, "unauthorized");
    if (result.status !== "read") return refuse(response, 503, "unavailable");
    const state = result.value;
    if (!requiredOf(state) || state.confirmed) return route.handle(request, response, params);
    const reason = secondFactorReason(state);
    return sendProblemWith(response, forbidden, {
      reason,
      reasonKey: secondFactorReasonKey(reason),
    });
  };
  return { contract: route.contract, handle };
}

/**
 * The mounted routes with the gate around each route of an institution's
 * administrator and each teacher's route; every other route is returned as it is.
 */
export function withSecondFactorGate(
  routes: readonly Route[],
  status: SecondFactorStatusReader,
): Route[] {
  return routes.map((route) => {
    const teacher = needsTeacherSecondFactor(route.contract.id);
    if (!teacher && !needsSecondFactor(route.contract.id)) return route;
    const path = route.contract.path;
    if (EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix)) || path.includes("logout")) {
      throw new Error(`second-factor gate: ${route.contract.id} must stay reachable`);
    }
    return gated(route, status, teacher);
  });
}
