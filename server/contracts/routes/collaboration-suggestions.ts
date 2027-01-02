import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import { RequestKeyWithConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-ED42-PRIJEDLOZI (Ductus#2058, PITANJE ED-42; owner approval in chat on
// 26 Nov 2026): a teacher's text suggestions (SRV-8F, D-34, C-9, D-266 t. 1;
// server/collaboration/suggestions). A suggestion is a record of its own with
// an anchor, never a change of the work: the text changes only when the
// student owner accepts it and publishes the answered bytes with its own
// live.document.put (source "teacher-suggestion"). Reads are POST too, so a
// work id never lands in a URL. Identity, role and author are never in the
// body: the RPCs take them from the session. Database: collaboration.suggestion
// and its three RPCs (20261220190000).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** A suggestion id: a lowercase UUID, as the database writes it. */
export const SuggestionId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** The sha256 of a live state, as its ETag carries it. */
const ContentHash = Type.String({ pattern: "^[0-9a-f]{64}$" });
const NodeId = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});
const anchorText = (max: number) =>
  Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){0,${max}}${END}` });
const Offset = Type.Integer({ minimum: 0, maximum: 1_000_000 });
/** isTextAnchorInput, as the anchor of a comment: exactly six fields. */
const TextAnchor = closed({
  nodeId: NodeId,
  quote: Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,500}${END}` }),
  prefix: anchorText(64),
  suffix: anchorText(64),
  startHint: Offset,
  endHint: Offset,
});
/**
 * isSuggestionText: 0 to 2000 code points; empty removes the quote. NFC, no
 * control and no bidi character and a text other than the quote stay the
 * server's (422).
 */
const SuggestionText = Type.String({
  pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){0,2000}${END}`,
});
/**
 * Why the student owner rejects (E27, 5-M11): 1 to 300 code points, not blank.
 * The bound keeps the body within the route's 1 KiB, which an existing route
 * cannot raise: 300 characters of the Basic Multilingual Plane always fit, more
 * than 239 emoji are 413. NFC, no control character (a line break included) and
 * no bidi character stay the server's (422).
 */
const rejectReason = (description: string) =>
  Type.String({
    pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,300}${END}`,
    description,
  });
const Window = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** One suggestion as both sides read it: no person, the time in the P-03 window. */
const suggestionView = {
  suggestionId: SuggestionId,
  anchor: TextAnchor,
  text: Type.String(),
  state: literals(["pending", "accepted", "rejected"]),
  isOwn: Type.Boolean(),
  baseHash: ContentHash,
  createdWindow: Window,
  decidedWindow: Type.Union([Window, Type.Null()]),
};
const SuggestionView = closed(suggestionView);
/** E27: a separate view, because the web refuses an unknown field in the answer it already reads. */
const SuggestionWithReasonView = closed({
  ...suggestionView,
  rejectReason: Type.Optional(
    rejectReason(
      "The reason the student owner gave, only on a rejected suggestion that has one; the same for both sides.",
    ),
  ),
});

const COMMON_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const suggestionsList = defineRoute({
  id: "collaboration.suggestions-list.post",
  method: "POST",
  path: "/api/v1/suggestions/list",
  inventory: "app/api/suggestions/list/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The text suggestions of a work (ED-42), the same rows for its student owner and every teacher of it, oldest first, at most 500: {suggestions: [{suggestionId, anchor, text, state, isOwn, baseHash, createdWindow, decidedWindow}]}. state is pending, accepted or rejected; isOwn marks a teacher's own suggestion and is false for the student; baseHash is the live state the suggestion was made on; times are in the 5-minute window of P-03. The body is {documentId}, at most 1 KiB. Another's, an unknown and a malformed work are 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ documentId: WorkId }),
  },
  responses: [
    {
      status: 200,
      description: "the suggestions of the work",
      body: closed({ suggestions: Type.Array(SuggestionView, { maxItems: 500 }) }),
    },
  ],
  errors: COMMON_ERRORS,
});

export const suggestionsListReasons = defineRoute({
  id: "collaboration.suggestions-list-reasons.post",
  method: "POST",
  path: "/api/v1/suggestions/list-with-reasons",
  inventory: "app/api/suggestions/list-with-reasons/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The text suggestions of a work as suggestions/list answers them, with rejectReason on a rejected suggestion whose student owner gave a reason (E27). The field is absent, never null, when there is none; the student owner and every teacher of the work read the same reason. The body, the order, the bound and the refusals are those of suggestions/list, which stays as it is.",
  request: suggestionsList.request,
  responses: [
    {
      status: 200,
      description: "the suggestions of the work, with the reasons of the rejected ones",
      body: closed({ suggestions: Type.Array(SuggestionWithReasonView, { maxItems: 500 }) }),
    },
  ],
  errors: COMMON_ERRORS,
});

export const suggestionsPost = defineRoute({
  id: "collaboration.suggestions.post",
  method: "POST",
  path: "/api/v1/suggestions",
  inventory: "app/api/suggestions/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of a work suggests a text for an anchored quote of its live state (ED-42): {documentId, anchor, text}, at most 16 KiB; an empty text removes the quote, a text equal to the quote is 422. The anchor must still select exactly that quote in the live state the teacher reads (a teacher's read writes the access log). 200 {suggestionId, baseHash}. The work does not change: only its student owner can accept. A state that changed meanwhile, a work with nothing published, a submitted work and a work with 500 suggestions are 409; the student owner is 403; another's, an unknown and a malformed work are 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({
      anchor: TextAnchor,
      documentId: WorkId,
      text: SuggestionText,
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the new suggestion and the live state it was made on",
      body: closed({ suggestionId: SuggestionId, baseHash: ContentHash }),
    },
  ],
  errors: [...COMMON_ERRORS, error(403, "forbidden"), error(409, "conflict")],
});

/**
 * An offset in the text of a node of the live state, which may lie far past
 * the anchor's hint once text was added before the quote: up to the 2 MiB of
 * a snapshot (one UTF-16 unit takes at least one byte of it).
 */
const ChangeOffset = Type.Integer({ minimum: 0, maximum: 2 * 1024 * 1024 });

/** The recorded change of an accepted suggestion (SuggestionChange): UTF-16 offsets in the node's text. */
const SuggestionChange = closed({
  source: Type.Literal("teacher-suggestion"),
  suggestionId: SuggestionId,
  nodeId: NodeId,
  start: ChangeOffset,
  end: ChangeOffset,
  removed: Type.String(),
  inserted: Type.String(),
});

export const suggestionsAccept = defineRoute({
  id: "collaboration.suggestion-accept.post",
  method: "POST",
  path: "/api/v1/suggestions/accept",
  inventory: "app/api/suggestions/accept/route.ts",
  access: "student_owner",
  summary:
    'The student owner accepts a pending suggestion (ED-42): {suggestionId}, at most 1 KiB. The server applies it to the current live state and answers 200 {suggestionId, state: "accepted", baseHash, text, change}: text is the exact JCS bytes of the new document for the student\'s own live.document.put, baseHash the live state it was applied to, change the recorded change with source "teacher-suggestion". Nothing else is written: the work changes only with that put. A suggestion decided before, one whose quote no longer stands in the live state and a submitted work are 409 and the suggestion stays as it was; a teacher of the work is 403; another\'s and an unknown suggestion are 404.',
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ suggestionId: SuggestionId }),
  },
  responses: [
    {
      status: 200,
      description: "the accepted suggestion applied to the live state",
      body: closed({
        suggestionId: SuggestionId,
        state: Type.Literal("accepted"),
        baseHash: ContentHash,
        text: Type.String(),
        change: SuggestionChange,
      }),
    },
  ],
  errors: [...COMMON_ERRORS, error(403, "forbidden"), error(409, "conflict")],
});

export const suggestionsReject = defineRoute({
  id: "collaboration.suggestion-reject.post",
  method: "POST",
  path: "/api/v1/suggestions/reject",
  inventory: "app/api/suggestions/reject/route.ts",
  access: "student_owner",
  summary:
    "The student owner rejects a pending suggestion (ED-42): {suggestionId}, at most 1 KiB; 204. The work does not change. A suggestion decided before and a submitted work are 409; a teacher of the work is 403; another's and an unknown suggestion are 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      suggestionId: SuggestionId,
      reason: Type.Optional(
        rejectReason(
          "E27: why the student owner rejects, one line of 1 to 300 characters, not blank. The teachers of the work read it as rejectReason in suggestions/list-with-reasons. An invalid one is 422 and the suggestion stays pending.",
        ),
      ),
    }),
  },
  responses: [{ status: 204, description: "rejected" }],
  errors: [...COMMON_ERRORS, error(403, "forbidden"), error(409, "conflict")],
});

/** A revision of the work, as the evidence numbers it. */
const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/**
 * NAS-PROTO-PODRIJETLO-SRV (blocker of WEB#1383, N-06/N-08): one range of an
 * accepted suggestion in exactly one revision, UTF-16 offsets in the text of
 * the node; source is always "teacher-suggestion". An empty range is a removal.
 */
const SuggestionOriginRange = closed({
  suggestionId: SuggestionId,
  nodeId: NodeId,
  start: ChangeOffset,
  end: ChangeOffset,
  source: Type.Literal("teacher-suggestion"),
});

export const suggestionsOrigins = defineRoute({
  id: "collaboration.suggestion-origins.post",
  method: "POST",
  path: "/api/v1/suggestions/origins",
  inventory: "app/api/suggestions/origins/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The ranges of accepted teacher's suggestions in exactly one revision of a work (NAS-PROTO-PODRIJETLO-SRV, N-06/N-08), the same rows for its student owner and every teacher of it: {revision, ranges: [{suggestionId, nodeId, start, end, source: \"teacher-suggestion\"}]}, offsets in UTF-16 units of the node's text, at most 500. A range is answered only when that revision came with a v4 segment whose canonical hashes before and after are exactly the state the suggestion was accepted on and the bytes the acceptance answered; an accepted suggestion that was never published that way, or published together with other changes, has no range. Any other revision answers an empty list. The body is {documentId, revision}, at most 1 KiB. Another's, an unknown and a malformed work are 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ documentId: WorkId, revision: Revision }),
  },
  responses: [
    {
      status: 200,
      description: "the ranges of accepted suggestions bound to that revision",
      body: closed({
        revision: Revision,
        ranges: Type.Array(SuggestionOriginRange, { maxItems: 500 }),
      }),
    },
  ],
  errors: COMMON_ERRORS,
});

const sharedSuggestionsPost = defineRoute({
  id: "collaboration.shared-suggestions.post",
  method: "POST",
  path: "/api/v1/collaboration/suggestions/shared",
  inventory: "app/api/collaboration/suggestions/shared/route.ts",
  access: "course_teacher",
  summary:
    "Makes a suggestion for an exact saved revision expressly shared with this authorized teacher.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({
      anchor: TextAnchor,
      documentId: WorkId,
      revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
      text: SuggestionText,
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the suggestion and its shared snapshot",
      body: closed({ suggestionId: SuggestionId, baseHash: ContentHash }),
    },
  ],
  errors: [...COMMON_ERRORS, error(403, "forbidden"), error(409, "conflict")],
});

export const collaborationSuggestionsRoutes = [
  suggestionsList,
  suggestionsListReasons,
  suggestionsPost,
  sharedSuggestionsPost,
  suggestionsAccept,
  suggestionsReject,
  suggestionsOrigins,
] as const;
