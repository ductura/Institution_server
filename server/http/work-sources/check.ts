import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  compareWithCatalogue,
  createMyAccountReader,
  createWorkSources,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { createSourceLookup, parseSourceIdentifier } from "../../source-lookup/index.ts";

import {
  CROSSREF_GATE,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const CHECK = ROUTES.find((route) => route.id === "student.work-sources.check.post")!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTACT = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;

function pathId(segment: string | undefined, pattern: RegExp): string | undefined {
  const id = workIdFromPath(segment ?? "");
  return id !== null && pattern.test(id) ? id : undefined;
}

/**
 * NF-IZVORI-PROVJERA: POST .../sources/{sourceId}/check. Only the DOI or ISBN of the source goes
 * to the catalogue (never the title, the work or the student). The same gate as the Quick source
 * (D-201, D-232): the local fake identity only, until the DPIA. No external call when the work or
 * source is not the caller's, and nothing is stored.
 */
export function createWorkSourceCheckRouteFor(
  main: { withActor: WithActor },
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
): Route {
  const contact = env.SOURCE_LOOKUP_CONTACT;
  const enabled =
    env.NODE_ENV === "development" &&
    env.DUCTUS_AUTH_PROVIDER === "fake-oidc" &&
    contact !== undefined &&
    contact.length <= 254 &&
    CONTACT.test(contact);
  const lookup = enabled
    ? createSourceLookup(contact, { fetcher, crossrefGate: CROSSREF_GATE })
    : undefined;
  const workSources = createWorkSources(main.withActor);
  const readAccount = createMyAccountReader(main.withActor);
  return {
    contract: CHECK,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const assignmentId = pathId(params?.assignmentId, UUID);
      const sourceId = pathId(params?.sourceId, SOURCE_ID);
      if (assignmentId === undefined || sourceId === undefined) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const list = await workSources.listEntries(token, assignmentId);
        if (list.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (list.status !== "read") return sendProblem(response, 404, "not_found");
        const source = list.sources.find((candidate) => candidate.id === sourceId);
        if (source === undefined) return sendProblem(response, 404, "not_found");

        const { doi, isbn } = source.record;
        const identifier =
          doi !== undefined
            ? parseSourceIdentifier("doi", doi)
            : isbn !== undefined
              ? parseSourceIdentifier("isbn", isbn)
              : null;
        if (identifier === null) {
          return sendJson(response, 200, {
            sourceId,
            via: null,
            status: "no_identifier",
            differences: [],
          });
        }

        const account = await readAccount(token);
        if (!account.ok) return sendProblem(response, 401, "unauthorized");
        if (lookup === undefined) return sendProblem(response, 503, "unavailable");
        if (
          account.value.institution.slug !== "demo-fakultet" ||
          !account.value.roles.includes("student")
        ) {
          return sendProblem(response, 403, "forbidden");
        }

        const result = await lookup(identifier);
        switch (result.kind) {
          case "found":
          case "missing": {
            const fact = compareWithCatalogue(
              source,
              result.kind === "found" ? result.source : null,
            );
            return sendJson(response, 200, {
              sourceId,
              via: identifier.kind,
              status: fact.status,
              differences: fact.differences,
            });
          }
          case "limited":
            response.setHeader("Retry-After", String(result.retryAfter));
            return sendProblem(response, 429, "too_many_requests");
          case "timeout":
            return sendProblem(response, 503, "timeout");
          case "unavailable":
            return sendProblem(response, 503, "unavailable");
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CHECK.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
