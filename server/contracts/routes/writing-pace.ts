import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-TEMPO-PISANJA-RUTA (Ductus#2071; Daniel 11 Dec 2026 through Graditelj, c.7627669847): the
// student's writing pace on one assignment. The scope (the assignment's word range) and the
// caller's deadline become N words a day, and the saved versions of the caller's own work become
// the words at the end of each of the last 30 days. A reading aid only: it never blocks, never
// ranks, never compares people and is no grade (PRODUCT §5). Identity and institution are never
// in the request: the session decides.

const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const DAY = "^\\d{4}-\\d{2}-\\d{2}$";
const INSTANT = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$";

/** The days of the history: today and the 29 before it. */
export const WRITING_PACE_HISTORY_DAYS = 30;

const Words = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Bound = Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000 }), Type.Null()]);
const Day = Type.String({ pattern: DAY });

export const WritingPacePlan = Type.Union([
  closed({
    status: Type.Literal("planned"),
    wordsPerDay: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
    remainingWords: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
    daysLeft: Type.Integer({ minimum: 1 }),
  }),
  closed({ status: Type.Literal("reached") }),
  closed({
    status: Type.Literal("deadline_passed"),
    remainingWords: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
  }),
  closed({ status: Type.Literal("no_scope") }),
  closed({ status: Type.Literal("unavailable") }),
]);
export type WritingPacePlan = Static<typeof WritingPacePlan>;

export const WritingPaceDay = closed({
  day: Day,
  words: Words,
  change: Type.Integer({ minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
});
export type WritingPaceDay = Static<typeof WritingPaceDay>;

export const WritingPace = closed({
  scope: closed({ wordMin: Bound, wordMax: Bound }),
  dueAt: Type.String({ pattern: INSTANT }),
  deadlineDay: Day,
  today: Day,
  wordsNow: Type.Union([Words, Type.Null()]),
  pace: WritingPacePlan,
  history: Type.Array(WritingPaceDay, { maxItems: WRITING_PACE_HISTORY_DAYS }),
});
export type WritingPace = Static<typeof WritingPace>;

export const studentAssignmentWritingPaceGet = defineRoute({
  id: "student.assignment-writing-pace.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/writing-pace",
  inventory: "app/api/student/assignments/[assignmentId]/writing-pace/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's writing pace on an assignment of an open student course membership: {scope, dueAt, deadlineDay, today, wordsNow, pace, history}. scope is the word range of the assignment's current version {wordMin, wordMax}, each null when not set; the target is wordMin, else wordMax. dueAt is the caller's deadline (an extension when there is one) and deadlineDay, today and every history day are Europe/Zagreb calendar days. wordsNow is the words of the caller's own text work at the end of today, counted on the server as the editor counts them (0 before the work exists); null when the assignment is not a text (slides, spreadsheet). pace is planned {wordsPerDay, remainingWords, daysLeft} (the words still missing spread over the days from today to the deadline day, both included, rounded up), reached, deadline_passed {remainingWords}, no_scope (no word range), or unavailable (no word count). history is one entry per day for the last 30 days ending today, {day, words, change}: the last saved version of a day says where it ended, a day without one keeps the day before, and change may be negative; empty when wordsNow is null. A reading aid only: nothing in it blocks, ranks or grades. Only the caller's own work is read. A teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params: closed({ assignmentId: Type.String({ pattern: UUID }) }) },
  responses: [
    {
      status: 200,
      description: "the caller's writing pace",
      body: WritingPace,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const writingPaceRoutes = [studentAssignmentWritingPaceGet] as const;
