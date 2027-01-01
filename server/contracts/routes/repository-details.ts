// ED-NOV-02-SRV: what a student adds to a mentored thesis before it goes into a repository: the
// titles, abstracts and keywords by language, the funding, a statement and how open the work is.
// Nothing here is part of the work, of its submission or of a grade. `required` says what the rules
// of the faculty ask for; it informs, and no write is refused because of it. Access is decided by
// the database (app.* RPCs in 20261231180000_repository_details.sql): the student owner alone.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

const NOT_BLANK = "(?=[\\s\\S]*[^ \\t\\r\\n])";
const LINE = `(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF])`;
const LINES = `(?:${CODE_POINT}|[^\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF])`;
/** 1 to `max` characters in one line, not only blanks; the database also refuses text direction marks. */
const line = (max: number) => Type.String({ pattern: `^${NOT_BLANK}${LINE}{1,${max}}${END}` });
/** The same with newline and tab allowed. */
const lines = (max: number) => Type.String({ pattern: `^${NOT_BLANK}${LINES}{1,${max}}${END}` });
const DocumentId = Type.String({
  pattern: `^(?!\\s)${LINE}{1,256}(?<!\\s)${END}`,
});
/** ISO 639: two or three small letters. */
const Language = Type.String({ pattern: `^[a-z]{2,3}${END}` });
const Day = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])${END}`,
});
/** Each language at most once; the database checks it. */
const MAX_LANGUAGES = 5;
const MAX_VERSION = Number.MAX_SAFE_INTEGER;

export const REPOSITORY_LICENCES = [
  "cc-by",
  "cc-by-sa",
  "cc-by-nc",
  "cc-by-nc-sa",
  "cc-by-nd",
  "cc-by-nc-nd",
] as const;
const Licence = Type.Union(REPOSITORY_LICENCES.map((licence) => Type.Literal(licence)));

const FIELDS = {
  /** The language of the work; null while not chosen. */
  language: Type.Union([Language, Type.Null()]),
  titles: Type.Array(closed({ language: Language, text: line(512) }), {
    maxItems: MAX_LANGUAGES,
  }),
  abstracts: Type.Array(closed({ language: Language, text: lines(5000) }), {
    maxItems: MAX_LANGUAGES,
  }),
  keywords: Type.Array(
    closed({ language: Language, words: Type.Array(line(100), { minItems: 1, maxItems: 20 }) }),
    { maxItems: MAX_LANGUAGES },
  ),
  funding: Type.Union([lines(1000), Type.Null()]),
  statement: Type.Union([lines(2000), Type.Null()]),
  /** Null while not chosen; an embargo ends on `until`, and the licence may wait until then. */
  access: Type.Union([
    closed({ kind: Type.Literal("open"), licence: Licence }),
    closed({
      kind: Type.Literal("embargo"),
      until: Day,
      licence: Type.Union([Licence, Type.Null()]),
    }),
    Type.Null(),
  ]),
};
export const RepositoryDetails = closed(FIELDS);
const Bound = Type.Union([Type.Integer({ minimum: 1, maximum: MAX_VERSION }), Type.Null()]);
const Required = closed({
  field: Type.Union([Type.Literal("abstracts"), Type.Literal("keywords")]),
  /** Empty: the rule names no language, or the language of the work. */
  languages: Type.Array(Language, { maxItems: MAX_LANGUAGES }),
  min: Bound,
  max: Bound,
  /** Characters count with the spaces. */
  unit: Type.Union([Type.Literal("words"), Type.Literal("characters"), Type.Literal("items")]),
  /** The faculty recommends it, and does not ask for it. */
  recommended: Type.Boolean(),
  /** The rule in the words of its source. */
  text: lines(300),
  source: closed({ title: lines(300), locator: Type.Union([lines(300), Type.Null()]) }),
});
const Kept = closed({
  /** 0 while nothing was saved; raised by one with every write. */
  version: Type.Integer({ minimum: 0, maximum: MAX_VERSION }),
  details: RepositoryDetails,
  required: Type.Array(Required, { maxItems: 8 }),
});
export const RepositoryDetailsInput = closed({
  /** The version the device read last. */
  expectedVersion: Type.Integer({ minimum: 0, maximum: MAX_VERSION }),
  ...FIELDS,
});

const readErrors = [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")];
const writeErrors = [
  ...MUTATION_GUARD,
  ...readErrors,
  error(400, "invalid_json"),
  error(409, "conflict"),
  error(415, "unsupported_media_type"),
  error(422, "invalid_input"),
];
const noStore = ["cache-control"];
const work = closed({ documentId: DocumentId });

export const workRepositoryDetailsGet = defineRoute({
  id: "work.repository-details.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/repository-details",
  inventory: "app/api/works/[documentId]/repository-details/route.ts",
  access: "student_owner",
  summary:
    "What the student keeps with this thesis for the repository, its version (0 and an empty record while nothing was saved) and what the rules of the faculty ask for. For the student owner of a mentored thesis; the mentor, the administrator, anyone else and a work that is not a mentored thesis read 404.",
  request: { params: work },
  responses: [{ status: 200, description: "The record", body: Kept, headers: noStore }],
  errors: readErrors,
});

export const workRepositoryDetailsPut = defineRoute({
  id: "work.repository-details.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/repository-details",
  inventory: "app/api/works/[documentId]/repository-details/route.ts",
  access: "student_owner",
  summary:
    "The student owner replaces the whole record, only at the version the device read last (409 otherwise). Each language stands at most once in a field. The rules of the faculty never refuse a record: an incomplete one is kept as it is.",
  request: {
    params: work,
    body: RepositoryDetailsInput,
    contentType: "application/json",
    maxBodyBytes: 262_144,
  },
  responses: [{ status: 200, description: "The record as kept", body: Kept, headers: noStore }],
  errors: writeErrors,
});

export const repositoryDetailsRoutes = [
  workRepositoryDetailsGet,
  workRepositoryDetailsPut,
] as const;
