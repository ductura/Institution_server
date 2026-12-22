import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CODE_POINT, END, Name } from "./teacher.ts";

// SRV-1706 (plan M10.4, PRODUCT §5 rule 17, C4, D-274 MQ10; Ductus#2052
// c.7069036189): who opened the caller's own work and when, as rows of five
// minutes grouped into Europe/Zagreb days by the server. The rows are those of
// app.read_my_access_log (DAN-294), the same as student.access-log.get gives
// flat. Nothing in the answer counts visits or measures time: no total, no
// duration, no first or last visit, no number per day.

// A day of the proleptic Gregorian calendar, years 0001 to 9999 (PostgreSQL
// has no year zero), as in student.access-log.get.
const YEAR = "(?!0000)\\d{4}";
const LEAP_YEAR =
  "(?!0000)(?:\\d\\d(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)";
const MONTH_DAY = [
  "(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])",
  "(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)",
  "02-(?:0[1-9]|1\\d|2[0-8])",
].join("|");
const DAY = `(?:${YEAR}-(?:${MONTH_DAY})|${LEAP_YEAR}-02-29)`;
/** A Europe/Zagreb calendar day, `2026-11-10`. */
const ZagrebDay = Type.String({ pattern: `^${DAY}${END}` });
/** The start of a five-minute window as Date.toISOString gives it. */
const Window = Type.String({
  pattern: `^${DAY}T(?:[01]\\d|2[0-3]):[0-5][05]:00\\.000Z${END}`,
});
const RowId = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const oneOf = (values: readonly string[]) => Type.Union(values.map((v) => Type.Literal(v)));

/** The reader roles of audit.access_log, and unknown for one this server does not know. */
export const WORK_ACCESS_ROLES = ["teacher", "mentor", "seminar_teacher", "unknown"] as const;
/** The surfaces of audit.access_log, and unknown for one this server does not know. */
export const WORK_ACCESS_SURFACES = [
  "live_view",
  "process_summary",
  "fast_path",
  "replay",
  "submitted_text",
  "declaration",
  "unknown",
] as const;

const WorkAccessRow = closed({
  id: RowId,
  /** The start of the window; the window is always five minutes. */
  at: Window,
  role: oneOf(WORK_ACCESS_ROLES),
  surface: oneOf(WORK_ACCESS_SURFACES),
  /** Null when the reader has no name pair; never a stand-in. */
  reader: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
});

export const workAccessGet = defineRoute({
  id: "work.access.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/access",
  inventory: "app/api/works/[documentId]/access/route.ts",
  access: "student_owner",
  summary:
    "Who opened the caller's own work and when (PRODUCT §5 rule 17, plan M10.4): one row per stored opening of five minutes, grouped into Europe/Zagreb days, the newest day and the newest row first. Rows are never merged; there is no total of visits, no duration and no count per day (D-274 MQ10). Only the owner of the work reads it; another's work, an unknown and a malformed id read the same 404 (C-23). The query names the oldest row shown, beforeAt and beforeId from next; a page from it holds only windows strictly older, so a day can continue on the next page. Only both together, on the five-minute grid, a lowercase UUID and not in the future are a cursor; anything else, and any other parameter, reads the first page with continued false, never an error. A row the read cannot vouch for makes the whole answer 503.",
  request: {
    params: closed({ documentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({
      beforeAt: Type.Optional(Type.String()),
      beforeId: Type.Optional(Type.String()),
    }),
  },
  responses: [
    {
      status: 200,
      description: "a page of openings in days, possibly none",
      body: closed({
        days: Type.Array(
          closed({ date: ZagrebDay, entries: Type.Array(WorkAccessRow, { minItems: 1 }) }),
        ),
        next: Type.Union([closed({ beforeAt: Window, beforeId: RowId }), Type.Null()]),
        /** Read from a checked cursor. */
        continued: Type.Boolean(),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// NF-A-TRAG-PRISTUPA-SRV (orchestrator 6. 12. 2026., Ductus#2071; PRODUCT §3,
// §6): the institution's audit trail of the openings of works, for a
// confirmed administrator of the institution, over the same audit.access_log
// (app.institution_work_access, migration 20261223040000). A row says who
// opened (name and role), which work (the assignment's title, its owner, the
// course) and when (the stored interval, to the minute). No text of a work,
// no total of visits, no duration, no count and no mark about a person
// (D-274 MQ10, PRODUCT §5 rules 1-4): a page holds rows and says only whether
// a next one exists. The administrator opens no work, so a read writes no row
// of the access log; it is recorded as log_read on the institution in the
// action record, as institution.action-log.get.

/** Rows on one page of institution.work-access.get, newest first. */
export const WORK_ACCESS_TRAIL_PAGE_SIZE = 50;
/** The highest page number a query may name. */
export const WORK_ACCESS_TRAIL_MAX_PAGE = 99_999;
/** The reader roles of the trail; a peer reviewer is never identified. */
export const WORK_ACCESS_TRAIL_ROLES = [
  "teacher",
  "mentor",
  "seminar_teacher",
  "peer_reviewer",
  "unknown",
] as const;

/** Date.toISOString of a finite instant. */
const TrailInstant = Type.String({
  pattern: `^${DAY}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{3}Z${END}`,
});
/** The minute of an opening. */
const Minute = Type.String({ pattern: `^${DAY}T(?:[01]\\d|2[0-3]):[0-5]\\d:00\\.000Z${END}` });
/** The id of a work as the access log keeps it: 1 to 256 code points, no control, no outer blank. */
const TrailWorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/** A course's name or an assignment's title (institution.is_plain_label): 1 to 200 code points. */
const PlainLabel = Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,200}${END}` });
const PersonName = closed({ givenName: Name, familyName: Name });

const WorkAccessTrailRow = closed({
  id: RowId,
  /** The start of the stored interval, to the minute. */
  at: Minute,
  readerRole: oneOf(WORK_ACCESS_TRAIL_ROLES),
  surface: oneOf(WORK_ACCESS_SURFACES),
  /** Who opened: null for a peer reviewer; name null when the account has none. */
  reader: Type.Union([
    closed({ id: RowId, name: Type.Union([PersonName, Type.Null()]) }),
    Type.Null(),
  ]),
  work: closed({
    documentId: TrailWorkId,
    /** The current title of the assignment. */
    assignmentTitle: Type.Union([PlainLabel, Type.Null()]),
    /** The student whose work it is; null when the account has no name or the names are withheld. */
    owner: Type.Union([PersonName, Type.Null()]),
  }),
  course: closed({
    id: RowId,
    name: PlainLabel,
    academicYear: Type.String({ pattern: `^\\d{4}/\\d{4}${END}` }),
  }),
});

export const institutionWorkAccessGet = defineRoute({
  id: "institution.work-access.get",
  method: "GET",
  path: "/api/v1/institution/work-access",
  inventory: "app/api/institution/work-access/route.ts",
  access: "institution_admin",
  summary: `The audit trail of the openings of works in the caller's institution, for a confirmed administrator of it (PRODUCT §3, §6): who opened a work (reader with id and name, and the role; a peer reviewer is never identified, reader null), which work (documentId, the assignment's title, the owner's name, the course) and when (at, the stored interval to the minute), newest first, ${WORK_ACCESS_TRAIL_PAGE_SIZE} rows a page. Never the text of a work, never a total of visits, a duration, a count or a mark about a person (D-274 MQ10). Optional query: documentId (one work), personId (one reader, a lowercase UUID; it never matches a peer review), since and until (an instant as Date.toISOString; since inclusive, until exclusive, since before until) and page (1 to ${WORK_ACCESS_TRAIL_MAX_PAGE}, default 1). nextPage is the next page number, or null on the last page; a page after the last is empty. A repeated, unknown or malformed parameter, or since not before until, is 422 and reads nothing; a work or person of another institution, an unknown one and a malformed work id are the same 404. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin. While an assignment withholds the names from the caller, its works go by the id shown to them, also in documentId, and owner is null. The read opens no work and writes no row of the access log; it is recorded as log_read on the institution. A row the read cannot vouch for makes the whole answer 503.`,
  request: {
    query: closed({
      documentId: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
      personId: Type.Optional(RowId),
      since: Type.Optional(TrailInstant),
      until: Type.Optional(TrailInstant),
      page: Type.Optional(Type.String({ pattern: "^[1-9]\\d{0,4}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one page of the trail, possibly empty",
      body: closed({
        entries: Type.Array(WorkAccessTrailRow, { maxItems: WORK_ACCESS_TRAIL_PAGE_SIZE }),
        page: Type.Integer({ minimum: 1, maximum: WORK_ACCESS_TRAIL_MAX_PAGE }),
        pageSize: Type.Literal(WORK_ACCESS_TRAIL_PAGE_SIZE),
        nextPage: Type.Union([
          Type.Integer({ minimum: 2, maximum: WORK_ACCESS_TRAIL_MAX_PAGE }),
          Type.Null(),
        ]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const accessLogRoutes = [workAccessGet, institutionWorkAccessGet] as const;
