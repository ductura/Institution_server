// OC-85: a sensitive action (FRESH_SECOND_FACTOR_ROUTE_IDS) asks a person with
// an active second factor for a confirmation at most 15 minutes old, whatever
// their role. The second-factor gate (second-factor-gate.ts) stays as it is and
// runs first; this check only adds the age of the confirmation.
//
// - no session cookie: the handler answers it as before (401);
// - a session cookie this browser marked ended, or a session no longer live: 401;
// - the state cannot be read: 503 unavailable, never through (fail closed);
// - confirmed in the last 15 minutes: the handler runs;
// - a person with no second factor: the handler runs as before, unless their
//   institution requires it of its teachers (second_factor_enrolment_required);
// - otherwise 403 forbidden with the reason second_factor_required, and the
//   handler never runs. Nothing of the record asked for is read before that, so
//   the refusal says nothing about it.
import {
  FRESH_SECOND_FACTOR_ROUTE_IDS,
  secondFactorReasonKey,
  type ErrorSpec,
} from "../contracts/index.ts";
import type { FreshSecondFactorReader } from "../database/index.ts";
import { liveSessionTokenFromCookie, sessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblemWith } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import type { Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

/** The route's 403 forbidden, which must declare the reason this check answers. */
function forbiddenOf(route: Route): ErrorSpec {
  const { id, errors } = route.contract;
  const spec = errors.find((e) => e.status === 403 && e.code === "forbidden");
  const body = spec?.body;
  if (spec === undefined || typeof body !== "object" || !("reason" in (body.properties ?? {})))
    throw new Error(`fresh second factor: ${id} has no 403 forbidden with a reason`);
  return spec;
}

function fresh(route: Route, read: FreshSecondFactorReader): Route {
  const forbidden = forbiddenOf(route);
  const handle: Route["handle"] = async (request, response, params) => {
    if (sessionTokenFromCookie(request.headers.cookie) === undefined) {
      return route.handle(request, response, params);
    }
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return refuse(response, 401, "unauthorized");
    let result: Awaited<ReturnType<FreshSecondFactorReader>>;
    try {
      result = await read(token);
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), route.contract.id);
      return refuse(response, 503, "unavailable");
    }
    if (result.status === "unauthenticated") return refuse(response, 401, "unauthorized");
    if (result.status !== "read") return refuse(response, 503, "unavailable");
    if (result.refusal === null) return route.handle(request, response, params);
    return sendProblemWith(response, forbidden, {
      reason: result.refusal,
      reasonKey: secondFactorReasonKey(result.refusal),
    });
  };
  return { contract: route.contract, handle };
}

/** The mounted routes, with the check around each sensitive action; the others stay as they are. */
export function withFreshSecondFactor(
  routes: readonly Route[],
  read: FreshSecondFactorReader,
): Route[] {
  return routes.map((route) =>
    FRESH_SECOND_FACTOR_ROUTE_IDS.has(route.contract.id) ? fresh(route, read) : route,
  );
}
