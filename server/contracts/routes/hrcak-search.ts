import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { Source } from "./source-lookup.ts";
import { END } from "./teacher.ts";

// HR-1 (D-340; ductura/.github docs/plan/HRCAK-PRETRAGA.md, attack plan
// Ductus#2085; contract docs/contracts/hrcak-search-v1.md): free-text search of
// the articles of Hrcak, answered only from Ductura's own list. The text goes
// in the body, never in the address, and is stored nowhere. Off until the DPIA
// is done. No handler yet: the route is in CONTRACT_ONLY until HR-4 mounts it.

export const hrcakSearchPost = defineRoute({
  id: "sources.hrcak-search.post",
  method: "POST",
  path: "/api/v1/sources/hrcak/search",
  inventory: "app/api/sources/hrcak/search/route.ts",
  access: "signed_in",
  summary:
    "Search the public records of articles on Hrcak by title, author or journal, for a student of an institution that has the search switched on. Only Ductura's own list is searched: the text is not sent to Hrcak and is stored nowhere. Anyone else gets 403 forbidden, whether or not the search works; a student who may search gets 503 unavailable while it is switched off or has no complete list.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ query: Type.String({ minLength: 3, maxLength: 300 }) }),
  },
  responses: [
    {
      status: 200,
      description: "Up to ten matching articles, best match first; empty when nothing matches.",
      body: closed({
        results: Type.Array(
          closed({
            /** The article's own page on Hrcak; every result shown must link to it. */
            recordUrl: Type.String({
              pattern: `^https://hrcak\\.srce\\.hr/[1-9][0-9]{0,9}${END}`,
            }),
            source: Source,
            /** The language of the title as Hrcak names it; absent when it names none. */
            titleLanguage: Type.Optional(Type.String({ pattern: `^[a-z]{2,3}${END}` })),
            doi: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
          }),
          { maxItems: 10 },
        ),
        /** The day of the last successful refresh of the list. */
        refreshedOn: Type.String({
          pattern: `^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])${END}`,
        }),
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(400, "invalid_json"),
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
