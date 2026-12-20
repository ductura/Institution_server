import { Value } from "@sinclair/typebox/value";

import { citationEnrichGet, citationVerifyExistenceGet } from "../contracts/index.ts";
import { createMyAccountReader } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";
import {
  type CitationReference,
  createCitationCheck,
  isDoi,
  normalizeDoi,
} from "../source-lookup/index.ts";
import { CROSSREF_GATE, OPENALEX_GATE } from "./crossref-gate.ts";

import type { Databases } from "./databases.ts";
import { sendProblem } from "./problem.ts";
import { type Route, sendJson } from "./router.ts";

const CONTACT = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;

function clean(value: string | undefined): string | undefined {
  const text = value
    ?.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return text === undefined || text === "" ? undefined : text;
}

/** The reference of the query, or null when it is malformed or has neither a DOI nor a title. */
function referenceOf(url: string | undefined, schema: Parameters<typeof Value.Check>[0]) {
  const target = url ?? "";
  const start = target.indexOf("?");
  const params = new URLSearchParams(start < 0 ? "" : target.slice(start + 1));
  const query = Object.fromEntries(params);
  if (params.size !== Object.keys(query).length || !Value.Check(schema, query)) return null;
  const raw = query as Record<string, string | undefined>;
  const doi = raw.doi === undefined ? "" : normalizeDoi(raw.doi);
  if (raw.doi !== undefined && !isDoi(doi)) return null;
  const title = clean(raw.title);
  if (doi === "" && title === undefined) return null;
  const authors = clean(raw.authors);
  const container = clean(raw.container);
  const reference: CitationReference = {
    ...(doi !== "" && { doi }),
    ...(title !== undefined && { title }),
    ...(authors !== undefined && { authors }),
    ...(raw.year !== undefined && { year: raw.year }),
    ...(container !== undefined && { container }),
  };
  return reference;
}

export function createCitationCheckRoutesFor(
  main: Pick<Databases["main"], "withActor">,
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
): Route[] {
  // D-201, D-232: the reference leaves only for the local fake identity until DPIA.
  const contact = env.SOURCE_LOOKUP_CONTACT;
  const enabled =
    env.NODE_ENV === "development" &&
    env.DUCTUS_AUTH_PROVIDER === "fake-oidc" &&
    contact !== undefined &&
    contact.length <= 254 &&
    CONTACT.test(contact);
  const check = enabled
    ? createCitationCheck(contact, {
        fetcher,
        crossrefGate: CROSSREF_GATE,
        openAlexGate: OPENALEX_GATE,
      })
    : undefined;
  const readAccount = createMyAccountReader(main.withActor);

  const route = (
    contract: typeof citationVerifyExistenceGet | typeof citationEnrichGet,
  ): Route => ({
    contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const reference = referenceOf(request.url, contract.request.query);
      if (reference === null) return sendProblem(response, 422, "invalid_input");

      const account = await readAccount(token).catch(() => null);
      if (account === null) return sendProblem(response, 503, "unavailable");
      if (!account.ok) return sendProblem(response, 401, "unauthorized");
      if (check === undefined) return sendProblem(response, 503, "unavailable");
      if (
        account.value.institution.slug !== "demo-fakultet" ||
        !account.value.roles.includes("student")
      ) {
        return sendProblem(response, 403, "forbidden");
      }

      const result =
        contract === citationEnrichGet
          ? await check.enrich(reference)
          : await check.verify(reference);
      if (result.kind === "limited") {
        response.setHeader("Retry-After", String(result.retryAfter));
        return sendProblem(response, 429, "too_many_requests");
      }
      if (result.kind === "timeout") return sendProblem(response, 503, "timeout");
      if (result.kind === "unavailable") return sendProblem(response, 503, "unavailable");
      if (result.kind === "answer" && "candidate" in result) {
        return sendJson(response, 200, { candidate: result.candidate });
      }
      return sendJson(response, 200, { ...result, kind: undefined });
    },
  });

  return [route(citationVerifyExistenceGet), route(citationEnrichGet)];
}
