// SRV-LEKTA-ZAHTJEV-USTANOVE (Ductus#2071; proposal of the writer wweblekta-ustanova,
// c.7636772975): "ask for your faculty", Lekta's waiting list. Two routes: any signed-in account
// sends a faculty name and an optional study name; the application administrator reads the list,
// grouped by name. A request keeps only the two names and the UTC day: no account, institution,
// e-mail address or time, so it cannot be traced back to who sent it. At most three requests of
// one account a UTC day (migration 20261223340000_lekta_faculty_request.sql; docs/contracts/
// lekta-faculty-request-v1.md).
import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyOfAnonymousRequest } from "./request-key.ts";

/** The longest name, in characters (code points); the database holds the same bound. */
export const LEKTA_FACULTY_REQUEST_NAME_MAX_CHARACTERS = 160;
/** The most requests one account sends on one UTC day; the database holds the same bound. */
export const LEKTA_FACULTY_REQUEST_DAILY_LIMIT = 3;
/** The most groups the list holds, the most asked first; the database holds the same bound. */
export const LEKTA_FACULTY_REQUEST_LIST_MAX = 1000;

/**
 * A faculty or study name: 1 to 160 code points, not only white space, one line; no control
 * character (tab and line feed included), no zero-width or bidirectional formatting character
 * and no "@", so an e-mail address cannot be sent as a name.
 */
export const LektaRequestName = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff@\\uD800-\\uDFFF]){1,${LEKTA_FACULTY_REQUEST_NAME_MAX_CHARACTERS}}${END}`,
});

export const LektaFacultyRequestInput = closed({
  facultyName: LektaRequestName,
  /** The study programme; absent or null when the request is for the whole faculty. */
  studyName: Type.Optional(Type.Union([LektaRequestName, Type.Null()])),
});
export type LektaFacultyRequestInput = Static<typeof LektaFacultyRequestInput>;

const Day = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}${END}` });

/** Names stored trimmed, with runs of white space made one space. */
const StoredName = Type.String({
  minLength: 1,
  maxLength: 2 * LEKTA_FACULTY_REQUEST_NAME_MAX_CHARACTERS,
});

export const LektaFacultyRequestGroup = closed({
  /** The latest spelling of the faculty name in the group. */
  facultyName: StoredName,
  /** The latest spelling of the study name, or null for the whole faculty. */
  studyName: Type.Union([StoredName, Type.Null()]),
  requestCount: Type.Integer({ minimum: 1 }),
  firstRequestedOn: Day,
  lastRequestedOn: Day,
});
export type LektaFacultyRequestGroup = Static<typeof LektaFacultyRequestGroup>;

export const LektaFacultyRequestList = closed({
  requests: Type.Array(LektaFacultyRequestGroup, { maxItems: LEKTA_FACULTY_REQUEST_LIST_MAX }),
});
export type LektaFacultyRequestList = Static<typeof LektaFacultyRequestList>;

export const lektaFacultyRequestsPost = defineRoute({
  id: "lekta.faculty-requests.post",
  method: "POST",
  path: "/api/v1/lekta/faculty-requests",
  inventory: "app/api/lekta/faculty-requests/route.ts",
  access: "signed_in",
  summary: `Asks for Lekta at a faculty that has no Lekta profile (the waiting list): exactly {facultyName, studyName?}, each 1 to ${LEKTA_FACULTY_REQUEST_NAME_MAX_CHARACTERS} characters, not only white space, one line, no control, zero-width or bidirectional formatting character and no "@"; studyName absent or null for the whole faculty. Any signed-in account may ask. Only the two names, trimmed with runs of white space made one space, and the UTC day are kept: never the account, its institution, an e-mail address or the time. Answers 204. The ${LEKTA_FACULTY_REQUEST_DAILY_LIMIT + 1}th request of one account on one UTC day is 429 too_many_attempts; a refused request does not count.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      ...LektaFacultyRequestInput.properties,
      requestKey: RequestKeyOfAnonymousRequest,
    }),
  },
  responses: [{ status: 204, description: "the request is on the waiting list" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});

export const appAdminLektaFacultyRequestsGet = defineRoute({
  id: "app-admin.lekta-faculty-requests.get",
  method: "GET",
  path: "/api/v1/app-admin/lekta-faculty-requests",
  inventory: "app/api/app-admin/lekta-faculty-requests/route.ts",
  access: "signed_in",
  summary: `Lekta's waiting list for the application administrator: {requests}, grouped by faculty and study name regardless of letter case, each with its latest spelling, requestCount and the first and last UTC day; the most asked first, then the latest, at most ${LEKTA_FACULTY_REQUEST_LIST_MAX} groups. Nothing in it points at an account. Only an account that the owner of the platform named application administrator (app-admin.me.get) gets 200; every other account is 403. A request from another site is 403. Without a live session 401.`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the waiting list, possibly empty",
      body: LektaFacultyRequestList,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const lektaFacultyRequestRoutes = [
  lektaFacultyRequestsPost,
  appAdminLektaFacultyRequestsGet,
] as const;
