import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, problemFields } from "../schema/index.ts";

import { UnitId } from "./course-units.ts";
import { MUTATION_GUARD } from "./shared.ts";

// FAK-10-SRV, part 2a (attack plan Ductus#2086; owner decisions D-340 and D-341): the institution's
// administrator reads and publishes, per faculty (unit), what the faculty itself prescribes or
// recommends about the use of AI in students' works, and notes that the source was compared again.
// Database: 20261227550000, which also refuses what a schema cannot say (invisible characters, a level
// the record does not define, a day that does not exist).

const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Version = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const orNull = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const PersonName = orNull(Type.String({ minLength: 1, maxLength: 511 }));

const RecordDocument = closed({
  name: text(300),
  /** Who adopted it, and the day; null where the document does not say. */
  body: orNull(text(200)),
  dated: orNull(Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" })),
  url: Type.String({ maxLength: 2048, pattern: "^https://[!-;=?-~]+$" }),
});
const words = <const W extends readonly string[]>(all: W) =>
  Type.Union(all.map((word) => Type.Literal(word as W[number])));
const RecordItem = closed({
  topic: words([
    "level",
    "allowed",
    "not_allowed",
    "default",
    "declaration",
    "approval",
    "precedence",
    "personal_data",
    "accessibility",
    "earlier_works",
    "other",
  ]),
  applies: words(["all", "course", "assessment", "thesis"]),
  /** Whether the document binds or only advises; each item says it for itself. */
  force: words(["required", "recommended"]),
  /** The text is the faculty's own, word for word. */
  quote: Type.Boolean(),
  level: orNull(Type.Integer({ minimum: 0, maximum: 9 })),
  heading: orNull(text(200)),
  text: text(2000),
  /** The place of the document in documents, from 0. */
  document: Type.Integer({ minimum: 0, maximum: 4 }),
  /** The article, point or chapter of it. */
  place: text(100),
});
/** The record itself, beside the other fields in both directions. */
const RECORD = {
  documents: Type.Array(RecordDocument, { minItems: 1, maxItems: 5 }),
  items: Type.Array(RecordItem, { minItems: 1, maxItems: 100 }),
};

export const adminAiRecordsGet = defineRoute({
  id: "institution.admin-ai-records.get",
  method: "GET",
  path: "/api/v1/institution/admin/ai-records",
  inventory: "app/api/institution/admin/ai-records/route.ts",
  access: "institution_admin",
  summary:
    "What each faculty (unit) of the session's institution prescribes or recommends about AI in students' works, for its administrator: every unit by name (hr collation) with the version in force, or record null where nobody published one; no other faculty's text and no default stands in for it. checkedAt is when somebody last compared the version with its source (publishing counts). The names are null when no name is known. Anyone who is not a confirmed administrator is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the record of every unit",
      body: closed({
        units: Type.Array(
          closed({
            unitId: UnitId,
            name: Type.String({ minLength: 1 }),
            record: orNull(
              closed({
                version: Version,
                ...RECORD,
                publishedByName: PersonName,
                publishedAt: Instant,
                checkedByName: PersonName,
                checkedAt: Instant,
              }),
            ),
          }),
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const AiRecordInput = closed({
  unitId: UnitId,
  /** The version the administrator saw; 0 for none. */
  expectedVersion: Type.Integer({ minimum: 0, maximum: 2_147_483_646 }),
  ...RECORD,
});

/** The 422 of institution.admin-ai-record.put, with the items to put as a quote. */
const INVALID_RECORD = error(
  422,
  "invalid_input",
  closed({
    error: Type.Literal("invalid_input"),
    ...problemFields("invalid_input", 422),
    unquoted: Type.Optional(
      Type.Array(
        closed({
          item: Type.Integer({ minimum: 0, maximum: 99 }),
          field: Type.Union([Type.Literal("heading"), Type.Literal("text")]),
        }),
        { minItems: 1, maxItems: 200 },
      ),
    ),
  }),
);

export const adminAiRecordPut = defineRoute({
  id: "institution.admin-ai-record.put",
  method: "PUT",
  path: "/api/v1/institution/admin/ai-records",
  inventory: "app/api/institution/admin/ai-records/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator publishes the next version of one faculty's record, exactly {unitId, expectedVersion, documents, items}, at most 512 KiB. expectedVersion is the version they saw, 0 for none; when somebody else has published since, the answer is 409 and nothing is written. The same request again, and the text already in force, answer the version there is. A published version never changes: assignments already published keep theirs, the next version of an assignment takes the one in force. The record switches nothing an assignment allows. A word the product never uses may stand only in an item marked as a quote: otherwise 422 with unquoted, the items (from 0) and their fields; the heading of an item is never a quote. A unit of another institution, an unknown one and a document dated in the future are 422. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 512 * 1024,
    body: AiRecordInput,
  },
  responses: [
    {
      status: 200,
      description: "the unit and the version in force",
      body: closed({ unitId: UnitId, version: Version }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    INVALID_RECORD,
    error(403, "forbidden"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const AiRecordCheckInput = closed({ unitId: UnitId, version: Version });

export const adminAiRecordCheckPost = defineRoute({
  id: "institution.admin-ai-record-check.post",
  method: "POST",
  path: "/api/v1/institution/admin/ai-records/check",
  inventory: "app/api/institution/admin/ai-records/check/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator notes that they compared the version in force with its source and the text is the same, exactly {unitId, version}, at most 1 KiB. It is no new version, and nobody confirms anything again; who and when stay recorded. A version that is not the one in force, and a unit without a record, are 409. A unit of another institution or an unknown one is 422. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: AiRecordCheckInput,
  },
  responses: [
    {
      status: 200,
      description: "the version and when it was compared",
      body: closed({ unitId: UnitId, version: Version, checkedAt: Instant }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const aiRecordRoutes = [
  adminAiRecordsGet,
  adminAiRecordPut,
  adminAiRecordCheckPost,
] as const;
