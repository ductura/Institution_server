import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createMyAccountReader,
  createWorkSources,
  referenceQuery,
  verdictFromCandidates,
  type ReferenceToCheck,
  type WithActor,
  type WorkSourceRecordV5,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { createSourceSearch, parseSourceQuery } from "../../source-lookup/index.ts";

import {
  CROSSREF_GATE,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const EXISTENCE = ROUTES.find((route) => route.id === "student.work-sources.existence.post")!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CONTACT = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;

/**
 * ED-FAK-04-SRV: a catalogue of publications holds none of these, and the title of a case or an
 * interview can name a person, so nothing of such a source is sent to it.
 */
const NOT_SEARCHED: ReadonlySet<string> = new Set([
  "legislation",
  "caseLaw",
  "archival",
  "interview",
]);

function pathId(segment: string | undefined, pattern: RegExp): string | undefined {
  const id = workIdFromPath(segment ?? "");
  return id !== null && pattern.test(id) ? id : undefined;
}

/**
 * The reference the domain verdict reads, from the stored record: title, family names (or the
 * name of an organization) and the year, each when the source has it. Publisher, place, journal
 * and the institution of a thesis only tell a domestic source from a foreign one; referenceQuery never sends them.
 */
export function referenceOfSource(source: Pick<WorkSourceRecordV5, "record">): ReferenceToCheck {
  const record = source.record;
  const authors = (record.authors ?? []).map((author) =>
    author.kind === "person" ? author.family : author.name,
  );
  const publisher = record.publisher ?? record.journal ?? record.institution;
  const { place, year } = record;
  return {
    title: record.title,
    authors,
    ...(year === undefined ? {} : { year }),
    ...(publisher === undefined ? {} : { publisher }),
    ...(place === undefined ? {} : { place }),
  };
}

/**
 * SRV-LEKTA-REFERENCA-RUTA: POST .../sources/{sourceId}/existence. For a source of the caller's
 * work with neither DOI nor ISBN, searches Crossref by the title, family names and year of the
 * stored record (referenceQuery) and answers the verdict of server/domain/sources: found,
 * probable, not_found or not_indexed, never "fabricated". Nothing else leaves the server: not the
 * work, not the student, not the publisher. The same right and gate as the check route (D-201,
 * D-232): the local fake identity only, until the DPIA; no external call when the work or source
 * is not the caller's, and nothing is stored.
 */
export function createWorkSourceExistenceRouteFor(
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
  const search = enabled
    ? createSourceSearch(contact, { fetcher, crossrefGate: CROSSREF_GATE })
    : undefined;
  const workSources = createWorkSources(main.withActor);
  const readAccount = createMyAccountReader(main.withActor);
  return {
    contract: EXISTENCE,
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

        if (source.record.doi !== undefined || source.record.isbn !== undefined) {
          return sendJson(response, 200, { sourceId, outcome: "has_identifier" });
        }
        if (NOT_SEARCHED.has(source.record.type)) {
          return sendJson(response, 200, { sourceId, outcome: "unchecked" });
        }
        const reference = referenceOfSource(source);
        const raw = referenceQuery(reference);
        const query = raw === null ? null : parseSourceQuery(raw);
        if (query === null) return sendJson(response, 200, { sourceId, outcome: "unchecked" });

        const account = await readAccount(token);
        if (!account.ok) return sendProblem(response, 401, "unauthorized");
        if (search === undefined) return sendProblem(response, 503, "unavailable");
        if (
          account.value.institution.slug !== "demo-fakultet" ||
          !account.value.roles.includes("student")
        ) {
          return sendProblem(response, 403, "forbidden");
        }

        const result = await search(query);
        switch (result.kind) {
          case "found": {
            const verdict = verdictFromCandidates(
              reference,
              result.hits.map((hit) => hit.source),
            );
            // No score on the wire: an outcome for a person, not a percentage (C-6..C-9).
            const matched =
              (verdict.verdict === "found" || verdict.verdict === "probable") &&
              verdict.matchedTitle !== undefined
                ? { matchedTitle: verdict.matchedTitle }
                : {};
            return sendJson(response, 200, { sourceId, outcome: verdict.verdict, ...matched });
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
        reportServerError("route", error, requestIdOf(response), EXISTENCE.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
