import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { MUTATION_GUARD } from "./shared.ts";

const Text = Type.String({ minLength: 1, maxLength: 1000 });
const OptionalText = Type.Optional(Text);
export const Source = closed({
  type: Type.Union([
    Type.Literal("book"),
    Type.Literal("chapter"),
    Type.Literal("article"),
    Type.Null(),
  ]),
  title: Text,
  authors: Type.Array(closed({ name: Text, family: OptionalText, given: OptionalText }), {
    maxItems: 50,
  }),
  year: Type.Optional(Type.Integer({ minimum: 1000, maximum: 9999 })),
  journal: OptionalText,
  bookTitle: OptionalText,
  publisher: OptionalText,
  place: OptionalText,
  volume: OptionalText,
  issue: OptionalText,
  pages: OptionalText,
});

export const sourceLookupPost = defineRoute({
  id: "sources.lookup.post",
  method: "POST",
  path: "/api/v1/sources/lookup",
  inventory: "app/api/sources/lookup/route.ts",
  access: "signed_in",
  summary:
    "Find bibliographic metadata for one DOI or ISBN in a catalogue, for synthetic students in local development.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      kind: Type.Union([Type.Literal("doi"), Type.Literal("isbn")]),
      identifier: Type.String({ minLength: 1, maxLength: 512 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "Metadata for the source, or null when the catalogue has no record.",
      body: closed({ source: Type.Union([Source, Type.Null()]) }),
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
    error(503, "timeout"),
  ],
});

export const sourceLookupUrlPost = defineRoute({
  id: "sources.lookup-url.post",
  method: "POST",
  path: "/api/v1/sources/lookup-url",
  inventory: "app/api/sources/lookup-url/route.ts",
  access: "signed_in",
  summary:
    "Find bibliographic metadata for the DOI or ISBN written in a web address, for synthetic students in local development. The address is never opened: only the DOI or ISBN in it is looked up, and an address without one returns 422.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ url: Type.String({ minLength: 1, maxLength: 512 }) }),
  },
  responses: sourceLookupPost.responses,
  errors: sourceLookupPost.errors,
});

export const sourceSearchPost = defineRoute({
  id: "sources.search.post",
  method: "POST",
  path: "/api/v1/sources/search",
  inventory: "app/api/sources/search/route.ts",
  access: "signed_in",
  summary:
    "Search a public catalogue for sources by free text (title, author, year), for synthetic students in local development.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ query: Type.String({ minLength: 3, maxLength: 300 }) }),
  },
  responses: [
    {
      status: 200,
      description: "Up to ten matching sources, best match first; empty when nothing matches.",
      body: closed({
        results: Type.Array(
          closed({
            source: Source,
            doi: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
          }),
          { maxItems: 10 },
        ),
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
    error(503, "timeout"),
  ],
});
