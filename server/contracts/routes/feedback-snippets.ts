// POST-SRV-PREDLOSCI-KOMENTARA (Ductus#2071; ODLUKA Daniel 12. 12. 2026., postavke i zvukovi):
// a teacher's feedback snippets, short texts the teacher keeps to reuse in feedback. Four routes:
// the list, add, change and remove. Only text, at most 2000 characters a snippet and 200
// snippets a teacher; a snippet holds no student, work or assignment. A snippet may be shared
// with one course the teacher teaches: its other open teachers read it, only the owner changes
// or removes it. The owner and the institution come from the session, never from the request
// (migration 20261223310000_feedback_snippet.sql).
// Deprecated (ODLUKA Daniel 21. 12. 2026., ARH-E7): the comment bank (teacher.comment-bank*, comments.ts)
// is the one bank and has the same sharing. The routes stay and behave as before. The mark is in
// their description, because contracts:breaking refuses a new `deprecated` key on a published route.
import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

/** The longest snippet, in characters (code points); the database holds the same bound. */
export const FEEDBACK_SNIPPET_MAX_CHARACTERS = 2000;
/** The most snippets one teacher keeps; the database holds the same bound. */
export const FEEDBACK_SNIPPET_MAX_COUNT = 200;

const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** 1 to 2000 code points, not only white space, no control character but tab and line feed. */
export const FeedbackSnippetText = Type.String({
  pattern: `^(?=[\\s\\S]*[^ \\t\\r\\n])(?:${CODE_POINT}|[^\\u0000-\\u0008\\u000b-\\u001f\\u007f\\uD800-\\uDFFF]){1,${FEEDBACK_SNIPPET_MAX_CHARACTERS}}${END}`,
});

export const FeedbackSnippet = closed({
  id: Uuid,
  text: FeedbackSnippetText,
  /** The course the snippet is shared with, or null for a private one. */
  sharedCourseId: Type.Union([Uuid, Type.Null()]),
  /** True for the caller's own snippet, false for one a co-teacher shared. */
  mine: Type.Boolean(),
  createdAt: Instant,
  updatedAt: Instant,
});
export type FeedbackSnippet = Static<typeof FeedbackSnippet>;

export const FeedbackSnippetList = closed({
  snippets: Type.Array(FeedbackSnippet, { maxItems: 10_000 }),
});
export type FeedbackSnippetList = Static<typeof FeedbackSnippetList>;

export const FeedbackSnippetInput = closed({
  text: FeedbackSnippetText,
  /** A course the caller teaches; absent or null keeps the snippet private. */
  sharedCourseId: Type.Optional(Type.Union([Uuid, Type.Null()])),
});
export type FeedbackSnippetInput = Static<typeof FeedbackSnippetInput>;

export const FeedbackSnippetParams = closed({ snippetId: Type.String({ minLength: 1 }) });

const COLLECTION_PATH = "/api/v1/teacher/feedback-snippets";
const ITEM_PATH = `${COLLECTION_PATH}/{snippetId}`;
const COLLECTION_INVENTORY = "app/api/teacher/feedback-snippets/route.ts";
const ITEM_INVENTORY = "app/api/teacher/feedback-snippets/[snippetId]/route.ts";
const MAX_BODY_BYTES = 16_384;
const BODY_ERRORS = [
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
] as const;

export const teacherFeedbackSnippetsGet = defineRoute({
  id: "teacher.feedback-snippets.get",
  method: "GET",
  path: COLLECTION_PATH,
  inventory: COLLECTION_INVENTORY,
  access: "teacher",
  summary:
    "The caller's feedback snippets and the ones co-teachers share with a course the caller teaches: {snippets}, own first, then by the latest change. A shared snippet is listed while both its owner and the caller are open teachers of that course. Only a teacher with a confirmed role; anyone else, a student included, is 403. A request from another site is 403.",
  description:
    "Deprecated: use teacher.comment-bank.get. The comment bank is the one bank of saved comments and can be shared with a course; this route still works as before.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the snippets, possibly none",
      body: FeedbackSnippetList,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const teacherFeedbackSnippetsPost = defineRoute({
  id: "teacher.feedback-snippets.post",
  method: "POST",
  path: COLLECTION_PATH,
  inventory: COLLECTION_INVENTORY,
  access: "teacher",
  summary: `Adds a feedback snippet: exactly {text, sharedCourseId?}, text 1 to ${FEEDBACK_SNIPPET_MAX_CHARACTERS} characters, not only white space, no control character but tab and line feed; sharedCourseId a course the caller is an open teacher of, absent or null for a private snippet. Answers 201 with the snippet. A course the caller does not teach, of another institution or unknown is 422, as is any text outside the bounds. The ${FEEDBACK_SNIPPET_MAX_COUNT + 1}st snippet of one teacher is 409 conflict. Only a teacher with a confirmed role; anyone else is 403.`,
  description:
    "Deprecated: use teacher.comment-bank.post. The comment bank is the one bank of saved comments and can be shared with a course; this route still works as before.",
  request: {
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
    body: FeedbackSnippetInput,
  },
  responses: [{ status: 201, description: "the new snippet", body: FeedbackSnippet }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(409, "conflict"),
    ...BODY_ERRORS,
    error(503, "unavailable"),
  ],
});

export const teacherFeedbackSnippetsPut = defineRoute({
  id: "teacher.feedback-snippets.put",
  method: "PUT",
  path: ITEM_PATH,
  inventory: ITEM_INVENTORY,
  access: "teacher",
  summary:
    "The owner replaces the text and the sharing of an own snippet: the body of teacher.feedback-snippets.post, an absent sharedCourseId makes it private. Answers the changed snippet. A snippet of another teacher (a shared one included), an unknown and a malformed id are the same 404, as for anybody without a confirmed teacher role; a course the caller does not teach or a text outside the bounds is 422.",
  description:
    "Deprecated: use teacher.comment-bank-entry.put. The comment bank is the one bank of saved comments and can be shared with a course; this route still works as before.",
  request: {
    params: FeedbackSnippetParams,
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
    body: FeedbackSnippetInput,
  },
  responses: [{ status: 200, description: "the changed snippet", body: FeedbackSnippet }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    ...BODY_ERRORS,
    error(503, "unavailable"),
  ],
});

export const teacherFeedbackSnippetsDelete = defineRoute({
  id: "teacher.feedback-snippets.delete",
  method: "DELETE",
  path: ITEM_PATH,
  inventory: ITEM_INVENTORY,
  access: "teacher",
  summary:
    "The owner removes an own snippet; co-teachers no longer see it. Answers 204. A snippet of another teacher (a shared one included), one already removed, an unknown and a malformed id are the same 404, as for anybody without a confirmed teacher role.",
  description:
    "Deprecated: use teacher.comment-bank.delete. The comment bank is the one bank of saved comments and can be shared with a course; this route still works as before.",
  request: { params: FeedbackSnippetParams },
  responses: [{ status: 204, description: "the snippet is removed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const feedbackSnippetRoutes = [
  teacherFeedbackSnippetsGet,
  teacherFeedbackSnippetsPost,
  teacherFeedbackSnippetsPut,
  teacherFeedbackSnippetsDelete,
] as const;
