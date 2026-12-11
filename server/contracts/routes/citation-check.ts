import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-CITAT-PROVJERA: a proxy to Crossref for the existence check of a reference
// and for the enrichment of a bibliography. The answer shapes follow Lekta
// (citations/verify-existence.ts ExistenceResult and
// bibliography-enrichment.ts BibliographyEnrichmentCandidate). Only the DOI,
// title, authors, year and container of one reference leave the server.

const Part = (max: number) => Type.String({ minLength: 1, maxLength: max });

const MAX_AUTHORS = 4000;

const referenceQuery = {
  doi: Type.Optional(Part(300)),
  title: Type.Optional(Part(1000)),
  authors: Type.Optional(Part(1000)),
  year: Type.Optional(Type.String({ pattern: "^\\d{4}$" })),
  container: Type.Optional(Part(500)),
};

const ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
  error(503, "timeout"),
] as const;

const Retraction = closed({
  kind: Type.Union([Type.Literal("retracted"), Type.Literal("partial"), Type.Literal("concern")]),
  source: Type.String({ maxLength: 100 }),
  noticeDoi: Type.String({ maxLength: 300 }),
  date: Type.String({ maxLength: 10 }),
});

export const citationVerifyExistenceGet = defineRoute({
  id: "citations.verify-existence.get",
  method: "GET",
  path: "/api/v1/citations/verify-existence",
  inventory: "app/api/citations/verify-existence/route.ts",
  access: "signed_in",
  summary:
    "Asks Crossref whether one reference exists: by DOI (found or not-found, with a retraction notice when Crossref has one) or by title, authors, year and container (found, weak, not-found, or not-indexed for a reference that looks Croatian, which Crossref indexes poorly). A fact, never a verdict of invention. At least a doi or a title is needed; only the given reference leaves the server. Answers are kept for an hour. Local development only (D-201, D-232): a caller outside it is 403 or 503; a second Crossref call within a second is 429 with Retry-After; Crossref that does not answer is 503 (unavailable or timeout).",
  request: { query: closed(referenceQuery) },
  responses: [
    {
      status: 200,
      description: "the existence of the reference",
      body: closed({
        verdict: Type.Union([
          Type.Literal("found"),
          Type.Literal("weak"),
          Type.Literal("not-found"),
          Type.Literal("not-indexed"),
        ]),
        score: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
        matchedTitle: Type.Optional(Type.String({ maxLength: 1000 })),
        doiResolved: Type.Optional(Type.Boolean()),
        retraction: Type.Optional(Retraction),
      }),
    },
  ],
  errors: ERRORS,
});

export const citationEnrichGet = defineRoute({
  id: "citations.enrich.get",
  method: "GET",
  path: "/api/v1/citations/enrich",
  inventory: "app/api/citations/enrich/route.ts",
  access: "signed_in",
  summary:
    "Asks Crossref for the bibliographic fields (authors, title, year, container, doi) of one reference, by DOI or by title, authors, year and container: the best candidate with a score 0..1 and its provenance, or null when there is none. At least a doi or a title is needed; only the given reference leaves the server. Answers are kept for an hour. Same gate and errors as citations.verify-existence.get.",
  request: { query: closed(referenceQuery) },
  responses: [
    {
      status: 200,
      description: "the best candidate, or null",
      body: closed({
        candidate: Type.Union([
          closed({
            provider: Type.Literal("crossref"),
            score: Type.Number({ minimum: 0, maximum: 1 }),
            // Up to 50 authors of 401 characters each would not fit 1000, so authors has its own bound.
            fields: closed({ ...referenceQuery, authors: Type.Optional(Part(MAX_AUTHORS)) }),
            provenance: closed({ url: Type.String({ maxLength: 2048 }), label: Type.String() }),
          }),
          Type.Null(),
        ]),
      }),
    },
  ],
  errors: ERRORS,
});

export const citationCheckRoutes = [citationVerifyExistenceGet, citationEnrichGet] as const;
