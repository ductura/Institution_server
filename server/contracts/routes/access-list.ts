import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { END, Name } from "./teacher.ts";

// PRISTUP-POPIS-SRV (PRODUCT §3, §6): the monthly review of who holds which
// access role in the institution, for its confirmed administrator, as a list
// and as a CSV extract of the same list. The rows are those of
// app.institution_access_list (migration 20261224300000): the confirmed
// institution roles (administrator, teacher) and the network engineer
// appointments, each with since when and by whom. The application
// administrator is not in the list (it belongs to no institution), and there
// is no time of a last login (DAN-581: none is read or shown). No address, no
// OIB and no AAI identifier. Each read and each extract is recorded once as
// log_read on the institution in the action record, as
// institution.action-log.get.

/** The roles of the list, in the order of the list: administrator first. */
export const ACCESS_LIST_ROLES = ["admin", "network_engineer", "teacher"] as const;

/** The columns of the extract, in order: the fields of an entry, both names split in two. */
export const ACCESS_LIST_EXPORT_COLUMNS = [
  "personId",
  "givenName",
  "familyName",
  "role",
  "grantedAt",
  "grantedById",
  "grantedByGivenName",
  "grantedByFamilyName",
] as const;

const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
/** Date.toISOString of a finite instant. */
const GrantedAt = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{3}Z${END}`,
});
/** Both names or none: an account without a released name has none. */
const PersonName = Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]);

export const AccessListEntry = closed({
  personId: LowerUuid,
  name: PersonName,
  role: Type.Union(ACCESS_LIST_ROLES.map((role) => Type.Literal(role))),
  grantedAt: GrantedAt,
  /** Who confirmed or appointed; null for the first administrator, whom the operator appoints. */
  grantedBy: Type.Union([closed({ personId: LowerUuid, name: PersonName }), Type.Null()]),
});

const ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];

export const institutionAccessListGet = defineRoute({
  id: "institution.access-list.get",
  method: "GET",
  path: "/api/v1/institution/access-list",
  inventory: "app/api/institution/access-list/route.ts",
  access: "institution_admin",
  summary:
    "The access list of the caller's institution, for a confirmed administrator of it, for the monthly review: who holds which access role now (administrator, network engineer, teacher), since when and who confirmed or appointed it (null for the first administrator). One row per person and role, administrators first, then network engineers, then teachers, each by family and given name (hr collation), then id, those without a name last. The application administrator belongs to no institution and is not listed; no time of a last login, no address and no identifier of the sign-in provider. No query; any query is 422. The read is recorded as log_read on the institution. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin; another institution's people are never in the answer.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the people and their roles, at least the administrator who asks",
      body: closed({ entries: Type.Array(AccessListEntry) }),
      headers: ["cache-control"],
    },
  ],
  errors: ERRORS,
});

export const institutionAccessListExportGet = defineRoute({
  id: "institution.access-list-export.get",
  method: "GET",
  path: "/api/v1/institution/access-list/export",
  inventory: "app/api/institution/access-list/export/route.ts",
  access: "institution_admin",
  summary: `A confirmed administrator's extract of the access list of the own institution as one CSV file: the same rows, in the same order, as institution.access-list.get. format=csv is text/csv; charset=utf-8 (RFC 4180, CRLF, UTF-8 byte order mark, ; as the separator); the header row names the columns ${ACCESS_LIST_EXPORT_COLUMNS.join(", ")}; role is the code of the contract, an empty cell is null (no name, no one who granted the role), and a cell a spreadsheet would read as a formula (= + - @, a tab or a carriage return first) starts with an apostrophe. Content-Disposition names the file popis-pristupa-<day>.csv. The extract is recorded once as log_read on the institution. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin; format is required and only csv, a repeated or unknown parameter is 422 invalid_input and reads nothing. An answer the read cannot vouch for is 503, never a shorter file.`,
  request: { query: closed({ format: Type.Literal("csv") }) },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the extract",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: ERRORS,
});

export const accessListRoutes = [institutionAccessListGet, institutionAccessListExportGet] as const;
