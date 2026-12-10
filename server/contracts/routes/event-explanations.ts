import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// NF-STUDENT-OBJASNJENJE (student-objasnjava-proces; Daniel 8. 12. 2026.): the
// student who owns a work adds context to any event of its timeline or any
// checkpoint (a paste, an import, a large jump of text): one of a closed list
// of contexts and, optionally, a text of their own. The owner and the readers
// of the work (the teacher of the course, of the seminar group, the mentor)
// read every explanation beside its event. An explanation is evidence and is
// only added: a later one replaces an earlier one by naming it (supersedes),
// and the earlier one stays, so the trail is whole. No verdict: an explanation
// changes no event, summary or receipt. Who asks and the institution come only
// from the session. A reader who is not the owner reads 403 on POST;
// another's, an unknown or a malformed work reads 404 (C-23). Migration
// 20261221960000.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as event-disputes.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const ExplanationId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** The context the student gives, closed; the client words it. */
const Context = Type.Union(
  ["own_notes", "dictated", "own_earlier_text", "moved_within_work", "other"].map((context) =>
    Type.Literal(context),
  ),
);
/** The event id as the timeline names it: 1 to 128 characters of [a-z0-9_.:/-] starting with a letter. */
const EventId = Type.String({ pattern: "^[a-z][a-z0-9_.:/-]{0,127}$" });
/** 1 to 1000 code points with a non-space; edge blanks, control, bidi and non-NFC text stay the server's (422). */
const Text = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,1000}${END}`,
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

const Explanation = closed({
  explanationId: ExplanationId,
  eventId: EventId,
  context: Context,
  text: Type.Union([Text, Type.Null()]),
  supersedes: Type.Union([ExplanationId, Type.Null()]),
  createdAt: Instant,
});

export const eventExplanationsGet = defineRoute({
  id: "work.event-explanations.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/event-explanations",
  inventory: "app/api/works/[documentId]/event-explanations/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The student's explanations of the events and checkpoints of a work, oldest first, the whole trail: an explanation another one names in supersedes was replaced and stays. For the student who owns the work and for the readers of it; no verdict, the events themselves are unchanged. Another's, an unknown or a malformed work returns 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the explanations, possibly none",
      body: closed({ explanations: Type.Array(Explanation, { maxItems: 10_000 }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const eventExplanationsPost = defineRoute({
  id: "work.event-explanations.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/event-explanations",
  inventory: "app/api/works/[documentId]/event-explanations/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work adds context to one event or checkpoint of it: {eventId, context} and optionally text and supersedes, at most 4 KiB. The context is own_notes, dictated, own_earlier_text, moved_within_work or other; other needs a text. A text is 1 to 1000 code points, NFC, trimmed, without control (but line feed) or bidi characters; anything else is 422. Without supersedes it is the first explanation of the event; with it, it replaces the newest explanation of that event, which stays. A first explanation of an event that has one, or a supersedes that is not the newest explanation of that event of this work, is 409. A reader of the work who is not its owner is 403; another's, an unknown or a malformed work is 404. Answers 201 with the id and the time of the explanation.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 4 * 1024,
    body: closed({
      eventId: EventId,
      context: Context,
      text: Type.Optional(Type.Union([Text, Type.Null()])),
      supersedes: Type.Optional(Type.Union([ExplanationId, Type.Null()])),
    }),
  },
  responses: [
    {
      status: 201,
      description: "the new explanation",
      body: closed({ explanationId: ExplanationId, createdAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const eventExplanationsRoutes = [eventExplanationsGet, eventExplanationsPost] as const;
