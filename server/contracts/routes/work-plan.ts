import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-F4-PM2-R15 (Ductus#2059; F4-PM2-R15-SRV, plan M5.14b, owner decisions D-234
// and D-250): the plan of a work behind the panel "Struktura" (S-14), kept on the
// server per work: the question of the work (the thesis), the purpose of each
// chapter and the glossary. The plan is not a change of the document (D-234
// point 1): it is in no evidence, no live view (D-142) and no reproduction
// (D-143), and writes no revision, segment, receipt or hash.
//
// Only the student who owns the work reads and writes it; to anyone else, the
// mentor and the teachers of the work included (D-234 point 2), and for an
// unknown or malformed work it is 404 (C-23). The plan is written whole: the
// student's device sends the question, every purpose and every term, so an edit,
// a removal and an emptied plan are one call. A plan with no question, no purpose
// and no term is not kept. It may be written while the work is under revision
// (D-234 point 6). The server never reads the plan against the document: a
// chapter is the id of its heading block, as a text anchor's nodeId, and a purpose
// whose chapter is gone is the client's to drop.
//
// Identity, role and institution are never in a request: the RPCs of
// 20261220380000 take them from the session (server/database/work-plan).
//
// SRV-PLAN-VERZIJA (DAN-622, 20261221240000): the plan has a version. Every
// accepted write raises stateVersion by one, and a write that leaves the plan
// empty sets lastClearedVersion to it; a work never written is version "0",
// nothing cleared. work.plan.state.put is accepted only at the version the
// device last read (expectedStateVersion), so a second device or a write that
// arrives late cannot replace or empty a newer plan unseen: it is 409 conflict,
// with no plan in the answer, and the device reads the plan again. A version is
// a canonical decimal string up to 2^63 - 1, never a JSON number (it may pass
// 2^53).
//
// SRV-PLAN-V1-ZATVORI (DAN-622, 20261223200000): work.plan.put is closed. Its
// definition below stays as published, so v1 is not changed under a client;
// the server answers its 401 and 404 first and then the shared 410
// route_retired (routes/platform.ts, ROUTE_RETIRED), and writes nothing.
//
// SRV-ED-ROKOVI (ED-CIJELI B103; 20261221550000): the student's own deadline of
// a chapter ("Rok poglavlja", set by the student alone) is kept with the plan:
// `dues`, one calendar day per chapter, keyed by the id of its heading block as
// a purpose is. Only work.plan.state.* carry it, as an optional field, so the
// change is additive: the read always answers it, and a write without it keeps
// the deadlines kept (an older device never erases them); `dues: []` removes
// them. A deadline alone keeps the plan. work.plan.get and work.plan.put stay
// as they were and keep the deadlines too. Who may is unchanged (owner only).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as live.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/** The instant as Date.toISOString writes it, in UTC. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
const BlockId = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});

/** The most chapter purposes and the most terms a plan keeps. */
export const WORK_PLAN_MAX_ITEMS = 200;
export const WORK_PLAN_QUESTION_MAX = 300;
export const WORK_PLAN_PURPOSE_MAX = 300;
export const WORK_PLAN_TERM_MAX = 80;
export const WORK_PLAN_DEFINITION_MAX = 500;
/** What the schema allows at most, in UTF-8 bytes: the body bound. */
const BODY_MAX_BYTES = 1024 * 1024;

/**
 * One line of 1 to max code points: no control character, no space at either
 * end. NFC and no bidi control stay the server's (422).
 */
const line = (max: number) =>
  Type.String({
    pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,${max}}(?<!\\s)${END}`,
  });

export const WORK_PLAN_TERM_KINDS = ["term", "abbreviation"] as const;
const TermKind = Type.Union(WORK_PLAN_TERM_KINDS.map((kind) => Type.Literal(kind)));

const Purpose = closed({ nodeId: BlockId, purpose: line(WORK_PLAN_PURPOSE_MAX) });
/**
 * A calendar day, YYYY-MM-DD, from 2000-01-01 to 2099-12-31; a day that does
 * not exist (2027-02-30) is the server's to refuse (422).
 */
export const PlanDay = Type.String({
  pattern: `^20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])${END}`,
});
/** The student's own deadline of one chapter (ED-CIJELI B103). */
export const ChapterDue = closed({ nodeId: BlockId, dueOn: PlanDay });
/** The summaries of existing routes do not change (contracts:breaking): the field says it. */
const DUES_READ = `The student's own deadlines of the chapters (ED-CIJELI B103), always answered (an empty list when none): up to ${WORK_PLAN_MAX_ITEMS} of {nodeId, dueOn}, a block id once, dueOn a day YYYY-MM-DD. Owner only, as the plan.`;
const DUES_WRITE = `The student's own deadlines of the chapters (ED-CIJELI B103): up to ${WORK_PLAN_MAX_ITEMS} of {nodeId, dueOn}, a block id once, dueOn a day that exists, YYYY-MM-DD from 2000-01-01 to 2099-12-31 (422 otherwise). Absent keeps the deadlines kept, an empty list removes them; a plan with no question, no purpose, no term and no deadline is emptied.`;
/** The most other names (aliases) one term keeps (ED-D-POJMOVNIK-SRV). */
export const WORK_PLAN_ALIASES_MAX = 10;
/** The summaries of existing routes do not change (contracts:breaking): the field says it. */
const ALIASES = `Other names of the term (ED-D-POJMOVNIK-SRV): up to ${WORK_PLAN_ALIASES_MAX} lines of 1 to ${WORK_PLAN_TERM_MAX}, as a term. In the whole glossary every term and every alias is there once, case aside: an alias equal to its own term, to another term or to another alias is refused (422). Absent is no alias; an empty list is kept as absent, and a term with no alias is answered without the field. A write replaces the aliases with the term.`;
const Term = closed({
  term: line(WORK_PLAN_TERM_MAX),
  definition: line(WORK_PLAN_DEFINITION_MAX),
  kind: TermKind,
  aliases: Type.Optional(
    Type.Array(line(WORK_PLAN_TERM_MAX), { maxItems: WORK_PLAN_ALIASES_MAX, description: ALIASES }),
  ),
});

/**
 * What the owner keeps on a work. No plan is `question: null`, no purposes, no
 * terms and `updatedAt: null`.
 */
export const WorkPlanState = closed({
  question: Type.Union([Type.String(), Type.Null()]),
  purposes: Type.Array(Purpose, { maxItems: WORK_PLAN_MAX_ITEMS }),
  terms: Type.Array(Term, { maxItems: WORK_PLAN_MAX_ITEMS }),
  updatedAt: Type.Union([Instant, Type.Null()]),
});

/** The whole plan as the device keeps it; a block id once, a term once (case aside). */
export const WorkPlanInput = closed({
  question: Type.Union([line(WORK_PLAN_QUESTION_MAX), Type.Null()]),
  purposes: Type.Array(Purpose, { maxItems: WORK_PLAN_MAX_ITEMS }),
  terms: Type.Array(Term, { maxItems: WORK_PLAN_MAX_ITEMS }),
});

const params = closed({ documentId: WorkId });
const OWNER_ONLY =
  "Only the student who owns the work; to anyone else, the mentor and the teachers of the work included, and for an unknown or malformed work it is 404.";

export const workPlanGet = defineRoute({
  id: "work.plan.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/plan",
  inventory: "app/api/works/[documentId]/plan/route.ts",
  access: "student_owner",
  summary: `The plan of the work (D-234): the question, the purpose of each chapter and the glossary; no plan is a null question, empty lists and a null updatedAt. ${OWNER_ONLY}`,
  request: { params },
  responses: [{ status: 200, description: "the plan the owner keeps", body: WorkPlanState }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workPlanPut = defineRoute({
  id: "work.plan.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/plan",
  inventory: "app/api/works/[documentId]/plan/route.ts",
  access: "student_owner",
  summary: `Writes the whole plan, replacing the earlier one: {question, purposes, terms}. question null or a line of 1 to ${WORK_PLAN_QUESTION_MAX} characters; purposes up to ${WORK_PLAN_MAX_ITEMS} of {nodeId, purpose} (a block id once, purpose a line of 1 to ${WORK_PLAN_PURPOSE_MAX}); terms up to ${WORK_PLAN_MAX_ITEMS} of {term, definition, kind} (a term once, case aside; a line of 1 to ${WORK_PLAN_TERM_MAX}, a line of 1 to ${WORK_PLAN_DEFINITION_MAX}, kind term or abbreviation). A line is NFC with no control character, no bidi control and no space at its ends (422 otherwise). A plan with no question, no purpose and no term is not kept (deleting what is not there changes nothing). Answers the plan as kept. ${OWNER_ONLY}`,
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: BODY_MAX_BYTES,
    body: WorkPlanInput,
  },
  responses: [{ status: 200, description: "the plan the owner keeps", body: WorkPlanState }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

/** The greatest version of a plan: PostgreSQL bigint. */
export const WORK_PLAN_VERSION_MAX = "9223372036854775807";

/**
 * A pattern for the canonical decimal strings from 0 to `max` (no sign, no
 * leading zero): shorter numbers, then each number of max's length that is
 * smaller at its first differing digit, then max itself.
 */
export function decimalAtMostPattern(max: string): string {
  if (!/^[1-9][0-9]*$/u.test(max)) throw new Error("max is a canonical positive decimal");
  const shorter = max.length === 1 ? [] : [`0|[1-9][0-9]{0,${max.length - 2}}`];
  const sameLength: string[] = [];
  for (let i = 0; i < max.length; i += 1) {
    const digit = Number(max[i]);
    const low = i === 0 ? 1 : 0;
    if (digit <= low) continue;
    const rest = max.length - i - 1;
    sameLength.push(`${max.slice(0, i)}[${low}-${digit - 1}]${rest > 0 ? `[0-9]{${rest}}` : ""}`);
  }
  if (max.length === 1) shorter.push("0");
  return `^(?:${[...shorter, ...sameLength, max].join("|")})${END}`;
}

/** A version of the plan: "0" to "9223372036854775807", as a string. */
export const WorkPlanVersion = Type.String({
  pattern: decimalAtMostPattern(WORK_PLAN_VERSION_MAX),
});

/** The plan with both its versions (work.plan.state.*). */
export const WorkPlanVersionedState = closed({
  question: Type.Union([Type.String(), Type.Null()]),
  purposes: Type.Array(Purpose, { maxItems: WORK_PLAN_MAX_ITEMS }),
  terms: Type.Array(Term, { maxItems: WORK_PLAN_MAX_ITEMS }),
  updatedAt: Type.Union([Instant, Type.Null()]),
  stateVersion: WorkPlanVersion,
  lastClearedVersion: WorkPlanVersion,
  /** Always answered; optional only so that the field is additive on the wire. */
  dues: Type.Optional(
    Type.Array(ChapterDue, { maxItems: WORK_PLAN_MAX_ITEMS, description: DUES_READ }),
  ),
});

/** The whole plan and the version it was written over. */
export const WorkPlanVersionedInput = closed({
  question: Type.Union([line(WORK_PLAN_QUESTION_MAX), Type.Null()]),
  purposes: Type.Array(Purpose, { maxItems: WORK_PLAN_MAX_ITEMS }),
  terms: Type.Array(Term, { maxItems: WORK_PLAN_MAX_ITEMS }),
  expectedStateVersion: WorkPlanVersion,
  /** Absent keeps the deadlines kept; an empty list removes them. */
  dues: Type.Optional(
    Type.Array(ChapterDue, { maxItems: WORK_PLAN_MAX_ITEMS, description: DUES_WRITE }),
  ),
});

const VERSIONS =
  'stateVersion counts the accepted writes and lastClearedVersion is the version of the last write that left the plan empty; both are decimal strings, "0" up to "9223372036854775807", and a work never written is "0" and "0".';

export const workPlanStateGet = defineRoute({
  id: "work.plan.state.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/plan-state",
  inventory: "app/api/works/[documentId]/plan-state/route.ts",
  access: "student_owner",
  summary: `The plan of the work with its version (SRV-PLAN-VERZIJA): the plan as work.plan.get answers it, and ${VERSIONS} ${OWNER_ONLY}`,
  request: { params },
  responses: [
    {
      status: 200,
      description: "the plan the owner keeps and its versions",
      body: WorkPlanVersionedState,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workPlanStatePut = defineRoute({
  id: "work.plan.state.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/plan-state",
  inventory: "app/api/works/[documentId]/plan-state/route.ts",
  access: "student_owner",
  summary: `Writes the whole plan at the version the device last read: {question, purposes, terms, expectedStateVersion}, the plan as for work.plan.put (a plan with no question, no purpose and no term empties it). Accepted only when the plan is still at expectedStateVersion ("0" for a work never written); then the version is raised by one, and an emptying sets lastClearedVersion to it. Otherwise 409 conflict, with no plan in the answer and nothing written: read the plan again. A missing or malformed version is 422. Answers the plan as kept and both versions. ${VERSIONS} ${OWNER_ONLY}`,
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: BODY_MAX_BYTES,
    body: WorkPlanVersionedInput,
  },
  responses: [
    {
      status: 200,
      description: "the plan the owner keeps and its versions",
      body: WorkPlanVersionedState,
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const workPlanRoutes = [
  workPlanGet,
  workPlanPut,
  workPlanStateGet,
  workPlanStatePut,
] as const;
