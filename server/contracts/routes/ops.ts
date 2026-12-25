import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { requestKeyAnswering } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// DAN-843-1b (S-1K.5-b, OPSEG Ductus#2028 c.6981773723): the operator's read
// of the log chain, a contract without a handler (843-2). The source is the read of
// S-1K.5-a, the function public.operator_log (db/logs/migrations,
// DAN-835-1): a window of at most 24 hours, at most 1000 rows a call in seq
// order, each row masked by the function. Every pattern is ASCII only ([0-9], never \d, which some
// validators read as any Unicode digit) and ends at the end of the input,
// never at a final line feed ($ does in some languages).
const END = "(?![\\s\\S])";
// A day of the proleptic Gregorian calendar, years 0001 to 9999: the days of
// each month and 29 February only in a leap year (as student.access-log.get).
const YEAR = "(?!0000)[0-9]{4}";
const LEAP_YEAR =
  "(?!0000)(?:[0-9]{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)";
const MONTH_DAY = [
  "(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])",
  "(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)",
  "02-(?:0[1-9]|1[0-9]|2[0-8])",
].join("|");
const DAY = `(?:${YEAR}-(?:${MONTH_DAY})|${LEAP_YEAR}-02-29)`;
const CLOCK = "(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]";
/** A UTC instant of the query: seconds, and up to three decimals. */
export const QueryInstant = Type.String({ pattern: `^${DAY}T${CLOCK}(?:\\.[0-9]{1,3})?Z${END}` });
/** A UTC instant of the answer, as Date.toISOString gives it. */
export const Instant = Type.String({ pattern: `^${DAY}T${CLOCK}\\.[0-9]{3}Z${END}` });
/**
 * A decimal from 0 to `max` without a leading zero, as alternatives digit by
 * digit: every shorter number, then each digit of `max` lowered with any
 * digits after it, then `max` itself.
 */
function upTo(max: string): string {
  const any = (n: number) => (n === 0 ? "" : n === 1 ? "[0-9]" : `[0-9]{${n}}`);
  const below = [...max].flatMap((digit, i) => {
    const low = i === 0 ? 1 : 0;
    const high = Number(digit) - 1;
    if (high < low) return [];
    const range = high === low ? `${low}` : `[${low}-${high}]`;
    return [`${max.slice(0, i)}${range}${any(max.length - 1 - i)}`];
  });
  return `(?:0|[1-9][0-9]{0,${max.length - 2}}|${below.join("|")}|${max})`;
}
/** after: a seq to start after, 0 to 2^53-1 (Number.MAX_SAFE_INTEGER). */
export const AFTER = `^${upTo(String(Number.MAX_SAFE_INTEGER))}${END}`;
/** A seq of log_entry (bigint, from 1) as far as a JSON number holds it exactly. */
export const Seq = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
/** A record kind, as the check log_entry_kind_shape. */
const Kind = Type.String({
  maxLength: 64,
  pattern: `^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*${END}`,
});
/** operator_log keeps requestId and accountKind only in these shapes, otherwise null. */
const RequestId = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const AccountKind = Type.String({ pattern: `^[a-z_]{1,32}${END}` });
/**
 * The words operator_log leaves a field out for, in any case (its
 * lower(key) ~ 'token|cookie|...'): a name holding one never comes out
 * (review on #328 at b6edc3e: sessionToken passed the schema).
 */
const SECRET_WORDS = [
  "token",
  "cookie",
  "secret",
  "password",
  "credential",
  "bearer",
  "authorization",
  "session",
] as const;
const anyCase = (word: string) => [...word].map((c) => `[${c}${c.toUpperCase()}]`).join("");
/** A field name operator_log keeps: ASCII letters and digits, none of the words. */
const FIELD_NAME = `^(?![A-Za-z0-9]*(?:${SECRET_WORDS.map(anyCase).join("|")}))[A-Za-z][A-Za-z0-9]*${END}`;
/** operator_log's fields: the names it keeps, scalar values only. */
const Fields = Type.Record(
  Type.String({ pattern: FIELD_NAME }),
  Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]),
  { additionalProperties: false },
);

/** The most events a page holds: operator_log's LIMIT. */
const PAGE = 1000;
/** One event as operator_log returns it. */
const Event = closed({
  seq: Seq,
  at: Instant,
  kind: Kind,
  requestId: Type.Union([RequestId, Type.Null()]),
  accountKind: Type.Union([AccountKind, Type.Null()]),
  fields: Fields,
});

export const opsEventsGet = defineRoute({
  id: "ops.events.get",
  method: "GET",
  path: "/api/v1/ops/events",
  inventory: "app/api/ops/events/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the server's operator list and a
  // confirmed WebAuthn factor (step 8), which answers 503 when it cannot ask.
  access: "signed_in",
  summary:
    'The operator\'s read of the log: the records of a window, at most 1000 a page, in seq order, each as the operator read (operator_log) masks it (an address only as a network: the host part is always cut, a mask longer than /24 for IPv4 or /48 for IPv6 is cut to it, a shorter one such as /8 stays; a field whose name is not an ASCII letter followed only by ASCII letters and digits, or holds token, cookie, secret, password, credential, bearer, authorization or session in any case, is left out; a value the read cannot vouch for is "hidden"). The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session (step 8); 503 unavailable when step 8 cannot ask the operator list or the second factor. from and to are UTC instants of the calendar, the window is from inclusive to exclusive, from before to and at most 24 hours apart (exactly 24 is allowed); after is the seq the page starts after (0 by default), a decimal of 0 to 2^53-1 without a leading zero. A repeated or unknown parameter, or a window outside these bounds, is 422 and reads nothing. next is the seq of the last event when the page is full (1000), to pass as after, and may then lead to an empty page; null when the page is shorter. A row the read cannot vouch for makes the whole answer 503, never a shorter page.',
  request: {
    query: closed({
      from: QueryInstant,
      to: QueryInstant,
      after: Type.Optional(Type.String({ pattern: AFTER })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "a page of events, possibly none",
      // next goes with the length of the page (QA on #328): null on a page
      // shorter than 1000, a seq on a full one. That it is the seq of the
      // last event the schema cannot say; the summary does, and the handler.
      body: Type.Union([
        closed({ events: Type.Array(Event, { maxItems: PAGE - 1 }), next: Type.Null() }),
        closed({ events: Type.Array(Event, { minItems: PAGE, maxItems: PAGE }), next: Seq }),
      ]),
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// NF-O-ALARMI-SRV (Ductus#2064; orchestrator 6. 12. 2026.): the operator's
// board of alarms and incidents over identity.ops_alarm (migration
// 20261221990000_ops_alarm_board.sql). An alarm is only a kind of the system
// (availability, copies, errors) and its times, never a person's behaviour
// (PRODUCT §5); an incident names at most an institution, and the operator only
// by internal id. Every acknowledgment, opening and update is one row of the
// operator's journal (audit.ops_journal). Institutions read only the public
// message meant for them or for all, never a note (platform.service-notices.get).

/** The most alarms, incidents or journal entries one answer carries. */
export const OPS_BOARD_PAGE = 1000;
/** The most notices an institution reads at once. */
export const SERVICE_NOTICES_PAGE = 50;
/** The longest note of the operator, in characters. */
export const OPS_NOTE_MAX = 2000;
/** The longest public message, in characters. */
export const OPS_PUBLIC_MESSAGE_MAX = 500;
/** ops_alarm's closed set of kinds (server/domain/ops/alarm.ts). */
export const OPS_BOARD_ALARM_KINDS = [
  "ready_database",
  "ready_storage",
  "ready_queue",
  "ready_signing",
] as const;
export const OPS_INCIDENT_STATES = [
  "investigating",
  "identified",
  "monitoring",
  "resolved",
] as const;
/** An incident opens in any state but resolved. */
export const OPS_INCIDENT_OPEN_STATES = ["investigating", "identified", "monitoring"] as const;
export const OPS_JOURNAL_KINDS = [
  "alarm_acknowledged",
  "incident_opened",
  "incident_updated",
] as const;

const literalsOf = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const BoardUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const NullableUuid = Type.Union([BoardUuid, Type.Null()]);
const NullableInstant = Type.Union([Instant, Type.Null()]);
/**
 * The operator's own words: no control character but the line feed, and no
 * whitespace at either end. The database checks the same and its length in
 * characters; the contract counts UTF-16 units, so it is never looser.
 */
const operatorText = (max: number) =>
  Type.String({
    minLength: 1,
    maxLength: max,
    pattern:
      "^[^\\s\\u0000-\\u001f\\u007f](?:[^\\u0000-\\u0009\\u000b-\\u001f\\u007f]*[^\\s\\u0000-\\u001f\\u007f])?" +
      END,
  });
const Note = operatorText(OPS_NOTE_MAX);
const PublicMessage = operatorText(OPS_PUBLIC_MESSAGE_MAX);
const IncidentState = literalsOf(OPS_INCIDENT_STATES);

export const OpsBoardAlarm = closed({
  alarmId: BoardUuid,
  kind: literalsOf(OPS_BOARD_ALARM_KINDS),
  category: literalsOf(["operational", "security"] as const),
  firstRaisedAt: Instant,
  lastRaisedAt: Instant,
  raiseCount: Type.Integer({ minimum: 1, maximum: 2147483647 }),
  /** null while the alarm is open. */
  resolvedAt: NullableInstant,
  acknowledgedAt: NullableInstant,
  /** The internal id of the operator's account that acknowledged it. */
  acknowledgedBy: NullableUuid,
});

export const OpsIncident = closed({
  incidentId: BoardUuid,
  /** null: the incident concerns every institution. */
  institutionId: NullableUuid,
  alarmId: NullableUuid,
  state: IncidentState,
  /** What the institutions read; null shows them nothing. */
  publicMessage: Type.Union([PublicMessage, Type.Null()]),
  openedAt: Instant,
  updatedAt: Instant,
  /** The time of the update that resolved it, otherwise null. */
  resolvedAt: NullableInstant,
});

export const OpsJournalEntry = closed({
  entryId: BoardUuid,
  kind: literalsOf(OPS_JOURNAL_KINDS),
  alarmId: NullableUuid,
  incidentId: NullableUuid,
  state: Type.Union([IncidentState, Type.Null()]),
  note: Type.Union([Note, Type.Null()]),
  publicMessage: Type.Union([PublicMessage, Type.Null()]),
  /** The internal id of the operator's account that acted. */
  operatorId: BoardUuid,
  at: Instant,
});

const BOARD_DOOR =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session. The database refuses any account without an operator row in force (403).";
const NO_QUERY = Type.Object({}, { maxProperties: 0 });
const BOARD_READ_ERRORS = [
  error(401, "unauthenticated"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];
const boardWriteErrors = (...extra: ReturnType<typeof error>[]) => [
  ...MUTATION_GUARD,
  error(401, "unauthenticated"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(403, "forbidden"),
  error(404, "not_found"),
  ...extra,
  error(503, "unavailable"),
];
const TEXT_RULES = `A note is 1 to ${OPS_NOTE_MAX} characters, a public message 1 to ${OPS_PUBLIC_MESSAGE_MAX} or null; neither starts or ends with whitespace or holds a control character but the line feed. Anything else, an unknown field or a missing one is 422.`;

export const opsAlarmsGet = defineRoute({
  id: "ops.alarms.get",
  method: "GET",
  path: "/api/v1/ops/alarms",
  inventory: "app/api/ops/alarms/route.ts",
  access: "operator",
  summary: `The operator's list of the system's alarms: the open ones first, then the closed ones, newest first, at most 1000 (truncated says more exist), each with its kind, category, times, how often it was raised and who acknowledged it when. An alarm is only a kind of the system, never a person's behaviour. A query is 422. ${BOARD_DOOR}`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: "the alarms, possibly none",
      body: closed({
        alarms: Type.Array(OpsBoardAlarm, { maxItems: OPS_BOARD_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: BOARD_READ_ERRORS,
});

export const opsAlarmAcknowledgmentsPost = defineRoute({
  id: "ops.alarm-acknowledgments.post",
  method: "POST",
  path: "/api/v1/ops/alarms/acknowledgments",
  inventory: "app/api/ops/alarms/acknowledgments/route.ts",
  access: "operator",
  summary: `The operator acknowledges an alarm, open or closed. The body is exactly {"alarmId": "<id>"}, at most 128 bytes, sent as application/json; anything else is 422. An unknown alarm is 404. The acknowledgment is written once to the operator's journal with the operator's account (changed true); an alarm already acknowledged stays as it was and answers who acknowledged it when (changed false). The alarm itself does not change. ${BOARD_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 128,
    body: closed({ alarmId: BoardUuid }),
  },
  responses: [
    {
      status: 200,
      description: "the acknowledgment, new or already there",
      body: closed({
        alarmId: BoardUuid,
        acknowledgedAt: Instant,
        acknowledgedBy: BoardUuid,
        changed: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: boardWriteErrors(),
});

export const opsIncidentsGet = defineRoute({
  id: "ops.incidents.get",
  method: "GET",
  path: "/api/v1/ops/incidents",
  inventory: "app/api/ops/incidents/route.ts",
  access: "operator",
  summary: `The operator's incidents, newest first, and the operator's journal (every acknowledgment of an alarm, opening and update of an incident, with its state, note, public message and the operator's account), newest first; at most 1000 of each (truncated says more exist). A query is 422. ${BOARD_DOOR}`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: "the incidents and the journal, possibly empty",
      body: closed({
        incidents: Type.Array(OpsIncident, { maxItems: OPS_BOARD_PAGE }),
        journal: Type.Array(OpsJournalEntry, { maxItems: OPS_BOARD_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: BOARD_READ_ERRORS,
});

/** ARH-S9b: unlike other routes, a repeat here answers with the live incident: the operator acts on it. */
const INCIDENT_REPEAT =
  "A repeated requestKey with the same content writes nothing more and answers with the incident as it stands now, not as the first request left it.";

export const opsIncidentsPost = defineRoute({
  id: "ops.incidents.post",
  method: "POST",
  path: "/api/v1/ops/incidents",
  inventory: "app/api/ops/incidents/route.ts",
  access: "operator",
  summary: `The operator opens an incident. The body is exactly {"institutionId", "alarmId", "state", "note", "publicMessage"}, at most 16384 bytes, sent as application/json: institutionId null for every institution or the id of one, alarmId null or the alarm it concerns, state investigating, identified or monitoring (an incident opens unresolved), the operator's note and the public message for the institutions. ${TEXT_RULES} An unknown institution or alarm is 404. The opening is written to the operator's journal with the note and the operator's account. ${BOARD_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 16384,
    body: closed({
      institutionId: NullableUuid,
      alarmId: NullableUuid,
      state: literalsOf(OPS_INCIDENT_OPEN_STATES),
      note: Note,
      publicMessage: Type.Union([PublicMessage, Type.Null()]),
      requestKey: requestKeyAnswering("422 invalid_input", INCIDENT_REPEAT),
    }),
  },
  responses: [
    {
      status: 200,
      description: `the incident opened. ${INCIDENT_REPEAT}`,
      body: OpsIncident,
      headers: ["cache-control"],
    },
  ],
  errors: boardWriteErrors(),
});

export const opsIncidentUpdatesPost = defineRoute({
  id: "ops.incident-updates.post",
  method: "POST",
  path: "/api/v1/ops/incidents/updates",
  inventory: "app/api/ops/incidents/updates/route.ts",
  access: "operator",
  summary: `The operator updates an incident: its new state, a note and the public message as it should now read (null takes it back). The body is exactly {"incidentId", "state", "note", "publicMessage"}, at most 16384 bytes, sent as application/json. ${TEXT_RULES} An unknown incident is 404; a resolved one is closed for good (409). The state resolved resolves it at the time of the update. The update is written to the operator's journal with the note and the operator's account. ${BOARD_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 16384,
    body: closed({
      incidentId: BoardUuid,
      state: IncidentState,
      note: Note,
      publicMessage: Type.Union([PublicMessage, Type.Null()]),
      requestKey: requestKeyAnswering("409 conflict", INCIDENT_REPEAT),
    }),
  },
  responses: [
    {
      status: 200,
      description: `the incident as updated. ${INCIDENT_REPEAT}`,
      body: OpsIncident,
      headers: ["cache-control"],
    },
  ],
  errors: boardWriteErrors(error(409, "conflict")),
});

export const ServiceNotice = closed({
  incidentId: BoardUuid,
  /** true: meant for every institution; false: for the reader's own. */
  everyone: Type.Boolean(),
  state: IncidentState,
  message: PublicMessage,
  openedAt: Instant,
  updatedAt: Instant,
  resolvedAt: NullableInstant,
});

export const serviceNoticesGet = defineRoute({
  id: "platform.service-notices.get",
  method: "GET",
  path: "/api/v1/service-notices",
  inventory: "app/api/service-notices/route.ts",
  access: "signed_in",
  summary: `The platform's public messages for the caller's institution: those of incidents meant for every institution or for the caller's own, that are not resolved or were resolved within the last 7 days, newest first, at most ${SERVICE_NOTICES_PAGE}. Another institution's message is never there, nor the operator's note, the alarm or the operator. Any account with a live session reads its institution's; without one 401. A cross-site read is 403. A query is 422.`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: "the notices, possibly none",
      body: closed({
        notices: Type.Array(ServiceNotice, { maxItems: SERVICE_NOTICES_PAGE }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// NF-O-DNEVNIK-SRV (Ductus#2071; orchestrator 6. 12. 2026.): the log of the
// operator's actions across every institution (audit.operator_action_log,
// 20261223180000). Append-only; the operator reads all of it or one
// institution's rows, a confirmed administrator only its own institution's.
/** The operator's actions the log knows (the check of audit.operator_action_log). */
export const OPERATOR_ACTIONS = [
  "institution_onboarding",
  "first_admin",
  "institution_key",
  "alarm",
  "sign_in",
  "support_access",
  "institution_exit",
] as const;
/**
 * ARH-S9d: every operator's action the log holds. The published list is
 * closed (a new value in an answer breaks a client that reads it strictly), so
 * the whole list is read at the two second routes below.
 */
export const OPERATOR_ACTIONS_SECOND = [
  ...OPERATOR_ACTIONS,
  "institution_branding",
  "infrastructure_permission",
  "app_state",
] as const;
export const OPERATOR_ACTION_OUTCOMES = ["succeeded", "refused", "failed"] as const;
/** The most rows one read of the log gives; truncated says more exist. */
export const OPERATOR_ACTIONS_PAGE = 1000;

const operatorActionFields = {
  entryId: BoardUuid,
  /** The internal id of the operator's account that acted. */
  operatorId: BoardUuid,
  action: literalsOf(OPERATOR_ACTIONS),
  outcome: literalsOf(OPERATOR_ACTION_OUTCOMES),
  at: Instant,
};
/** A row of the operator's read: null when the action concerned no institution. */
export const OperatorActionEntry = closed({ ...operatorActionFields, institutionId: NullableUuid });
/** A row of the administrator's read: always the caller's own institution. */
export const InstitutionOperatorActionEntry = closed({
  ...operatorActionFields,
  institutionId: BoardUuid,
});
/** The rows of the second routes: any action the log holds. */
export const OperatorActionSecondEntry = closed({
  ...operatorActionFields,
  action: literalsOf(OPERATOR_ACTIONS_SECOND),
  institutionId: NullableUuid,
});
export const InstitutionOperatorActionSecondEntry = closed({
  ...operatorActionFields,
  action: literalsOf(OPERATOR_ACTIONS_SECOND),
  institutionId: BoardUuid,
});
const OPERATOR_LOG_ROW =
  "Each row has the operator's internal account id, the action (institution_onboarding, first_admin, institution_key, alarm, sign_in, support_access, institution_exit), the institution it concerned, the outcome (succeeded, refused, failed) and the time; never a student, a work, a submission or its content. The log is append-only: nothing in it is changed or deleted.";
// ARH-S9d: what the log really holds. A summary is frozen by contracts:breaking, a description is not.
const OPERATOR_LOG_KINDS =
  "institution_onboarding (an institution was created, by the operator or by the platform's internal call), first_admin (its first administrator was appointed), alarm (an alarm was acknowledged), support_access (a problem report was handled), institution_exit (the written request for an institution's exit was recorded, a run of it was started, or, with the outcome failed, a run ended without the package) and sign_in (a one-time administration code was redeemed or refused; it concerns no institution). institution_key is reserved: nothing records it yet";
const OPERATOR_LOG_RECORDED = `What is recorded: ${OPERATOR_LOG_KINDS}. Not in this answer: a change of an institution's branding, an infrastructure permission granted or revoked and a change of the state of the application, which are in the log and read from the second route (ops.operator-actions-second.get, institution.operator-actions-second.get), and the incidents of the operations journal, which are not in the log. Never the person appointed.`;
const OPERATOR_LOG_SECOND_ROW = `Each row has the operator's internal account id, the action (${OPERATOR_ACTIONS_SECOND.join(", ")}), the institution it concerned, the outcome (succeeded, refused, failed) and the time; never a student, a work, a submission or its content. The log is append-only: nothing in it is changed or deleted.`;
const OPERATOR_LOG_SECOND_RECORDED = `What is recorded: ${OPERATOR_LOG_KINDS}; institution_branding (an institution's branding was changed), infrastructure_permission (a permission over the infrastructure was granted or revoked) and app_state (the state of the application was changed). Not in the log: the incidents of the operations journal. Never the person appointed, the branding, the permission or the state itself.`;

export const opsOperatorActionsGet = defineRoute({
  id: "ops.operator-actions.get",
  method: "GET",
  path: "/api/v1/ops/operator-actions",
  inventory: "app/api/ops/operator-actions/route.ts",
  access: "operator",
  summary: `The log of the operator's actions across every institution, newest first, at most ${OPERATOR_ACTIONS_PAGE} rows (truncated says more exist). ${OPERATOR_LOG_ROW} An action that concerned no institution (an alarm of the platform, a sign-in) has institutionId null. The optional query institutionId (once, a lowercase UUID) gives only that institution's rows; an unknown institution is 404, any other query, a repeated or malformed one is 422. ${BOARD_DOOR}`,
  request: { query: closed({ institutionId: Type.Optional(BoardUuid) }) },
  responses: [
    {
      status: 200,
      description: `the log, possibly empty. ${OPERATOR_LOG_RECORDED}`,
      body: closed({
        entries: Type.Array(OperatorActionEntry, { maxItems: OPERATOR_ACTIONS_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const institutionOperatorActionsGet = defineRoute({
  id: "institution.operator-actions.get",
  method: "GET",
  path: "/api/v1/institution/operator-actions",
  inventory: "app/api/institution/operator-actions/route.ts",
  access: "institution_admin",
  summary: `The rows of the log of the operator's actions that concern the caller's own institution, newest first, at most ${OPERATOR_ACTIONS_PAGE} (truncated says more exist). ${OPERATOR_LOG_ROW} Never a row of another institution, nor one that concerned no institution. The institution is the session's, never an input; a query is 422. Read only; without a live session 401, a cross-site read or a caller who is not a confirmed administrator 403.`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: `the institution's rows, possibly none. ${OPERATOR_LOG_RECORDED}`,
      body: closed({
        entries: Type.Array(InstitutionOperatorActionEntry, { maxItems: OPERATOR_ACTIONS_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const opsOperatorActionsSecondGet = defineRoute({
  id: "ops.operator-actions-second.get",
  method: "GET",
  path: "/api/v1/ops/operator-actions-v2",
  inventory: "app/api/ops/operator-actions-v2/route.ts",
  access: "operator",
  summary: `ops.operator-actions.get with every action the log holds: the log of the operator's actions across every institution, newest first, at most ${OPERATOR_ACTIONS_PAGE} rows (truncated says more exist). ${OPERATOR_LOG_SECOND_ROW} An action that concerned no institution (an alarm of the platform, a sign-in, a change of the state of the application) has institutionId null. The optional query institutionId (once, a lowercase UUID) gives only that institution's rows; an unknown institution is 404, any other query, a repeated or malformed one is 422. ${BOARD_DOOR}`,
  request: { query: closed({ institutionId: Type.Optional(BoardUuid) }) },
  responses: [
    {
      status: 200,
      description: `the log, possibly empty. ${OPERATOR_LOG_SECOND_RECORDED}`,
      body: closed({
        entries: Type.Array(OperatorActionSecondEntry, { maxItems: OPERATOR_ACTIONS_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const institutionOperatorActionsSecondGet = defineRoute({
  id: "institution.operator-actions-second.get",
  method: "GET",
  path: "/api/v1/institution/operator-actions-v2",
  inventory: "app/api/institution/operator-actions-v2/route.ts",
  access: "institution_admin",
  summary: `institution.operator-actions.get with every action the log holds: the rows of the log of the operator's actions that concern the caller's own institution, newest first, at most ${OPERATOR_ACTIONS_PAGE} (truncated says more exist). ${OPERATOR_LOG_SECOND_ROW} Never a row of another institution. A change of the state of the application concerns every institution, so it is given as the caller's own, from the time the institution exists; no other action that concerned no institution is given. The institution is the session's, never an input; a query is 422. Read only; without a live session 401, a cross-site read or a caller who is not a confirmed administrator 403.`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: `the institution's rows, possibly none. ${OPERATOR_LOG_SECOND_RECORDED}`,
      body: closed({
        entries: Type.Array(InstitutionOperatorActionSecondEntry, {
          maxItems: OPERATOR_ACTIONS_PAGE,
        }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const opsRoutes = [
  opsEventsGet,
  opsAlarmsGet,
  opsAlarmAcknowledgmentsPost,
  opsIncidentsGet,
  opsIncidentsPost,
  opsIncidentUpdatesPost,
  serviceNoticesGet,
  opsOperatorActionsGet,
  institutionOperatorActionsGet,
  opsOperatorActionsSecondGet,
  institutionOperatorActionsSecondGet,
] as const;
