import {
  INSTITUTION_USAGE_SLUG_PATTERN,
  institutionUsageGet,
  type InstitutionUsage,
} from "../../contracts/index.ts";
import { createInstitutionUsageReader, type WithActor } from "../../database/index.ts";
import { toInstitutionUsage, usageMonthStart } from "../../metrics/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const SLUG_RE = new RegExp(INSTITUTION_USAGE_SLUG_PATTERN, "u");

/** The `month` of the query, undefined without one; null for any other query. */
function monthQuery(target: string): string | undefined | null {
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return undefined;
  const query = new URLSearchParams(target.slice(queryAt + 1));
  const keys = [...query.keys()];
  if (keys.length === 0) return undefined;
  if (keys.length !== 1 || keys[0] !== "month") return null;
  return query.get("month") ?? null;
}

/**
 * GET /api/v1/ops/institutions/{institutionSlug}/usage (NF-O-POTROSNJA-SRV).
 * An operator path: step 8 of the pipeline lets only a listed operator with a
 * confirmed second factor reach this handler. The handler adds the
 * same-origin read, the month of the query and the institution's totals of
 * the database, which server/metrics checks field by field.
 */
export function createInstitutionUsageRouteFor({ withActor }: { withActor: WithActor }): Route {
  const read = createInstitutionUsageReader(withActor);
  return {
    contract: institutionUsageGet,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      const month = monthQuery(request.url ?? "");
      if (month === null) return sendProblem(response, 422, "invalid_input");
      const asked = usageMonthStart(month);
      if (asked === undefined) return sendProblem(response, 422, "invalid_input");
      const slug = params?.institutionSlug;
      if (slug === undefined || !SLUG_RE.test(slug)) return sendProblem(response, 404, "not_found");
      try {
        const result = await read(token, slug, asked.monthStart);
        if (result.status === "unauthenticated") {
          return sendProblem(response, 401, "unauthenticated");
        }
        // Step 8 already passed; the database checks the operator again.
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        // A month after the current one in Zagreb, by the database's clock.
        if (result.status === "invalid_month") return sendProblem(response, 422, "invalid_input");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        // The service checks every total; the type ties its answer to the contract.
        const body: InstitutionUsage = toInstitutionUsage(result.usage, asked.monthStart);
        sendJson(response, 200, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), institutionUsageGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
