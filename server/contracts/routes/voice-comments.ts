import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { Id, Instant, TextAnchor, WorkId } from "./comments.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// GLASOVNI-KOMENTAR-SRV (Ductus#2074, N-04; D-240; docs/contracts/voice-comment-v1.md):
// a teacher's spoken comment on a paragraph of a student's work. A teacher of
// the assignment records, the teachers of the assignment and the student who
// owns the work hear it, nobody else; only the teacher who recorded it deletes
// it, and it goes with the work. Up to two minutes, kept in the main database
// (the EU storage of the product, no provider chosen), with no transcript, no
// AI percentage and no detector. Ductus has no such route; the shapes are the
// task's. Identity, role and institution are never in a body: the RPCs take
// them from the session (migration 20261226270000). Hearing writes no row of
// the access log: a recording is the teacher's own comment, not the student's text.

/** The longest recording in milliseconds (two minutes); the table refuses more. */
export const VOICE_COMMENT_MAX_MS = 120_000;
/** The largest recording in bytes (2 MiB); the table refuses more. */
export const VOICE_COMMENT_MAX_BYTES = 2 * 1024 * 1024;
/** The longest standard Base64 of the largest recording. */
export const VOICE_COMMENT_MAX_BASE64 = 4 * Math.ceil(VOICE_COMMENT_MAX_BYTES / 3);
/** The body limit of the POST: the Base64, the anchor and the JSON around them. */
export const VOICE_COMMENT_MAX_BODY_BYTES = VOICE_COMMENT_MAX_BASE64 + 4 * 1024;
/** The most recordings of one work. */
export const VOICE_COMMENT_MAX_PER_WORK = 200;
/** The containers a browser records in; the server reads the signature of the bytes. */
export const VOICE_COMMENT_MEDIA_TYPES = ["audio/webm", "audio/ogg", "audio/mp4"] as const;

const MediaType = Type.Union(VOICE_COMMENT_MEDIA_TYPES.map((type) => Type.Literal(type)));

/** One recording without its audio: where to hear it and what it is. */
export const VoiceComment = closed({
  id: Id,
  /** The paragraph the recording belongs to, as a written comment's anchor. */
  anchor: TextAnchor,
  mediaType: MediaType,
  durationMs: Type.Integer({ minimum: 1, maximum: VOICE_COMMENT_MAX_MS }),
  bytes: Type.Integer({ minimum: 16, maximum: VOICE_COMMENT_MAX_BYTES }),
  sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  /** True for the teacher who recorded it: the only one who may delete it. */
  own: Type.Boolean(),
  /** The 5-minute window of recording (P-03), never the exact instant. */
  createdWindow: Instant,
});
export type VoiceComment = Static<typeof VoiceComment>;

const RELATION =
  "Only the student who owns the work and the teachers of its assignment, decided on every call; a work or a recording that is not there, is another person's or another institution's is the same 404.";

export const workVoiceCommentsGet = defineRoute({
  id: "work.voice-comments.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/voice-comments",
  inventory: "app/api/works/[documentId]/voice-comments/route.ts",
  access: "owner_or_course_teacher",
  summary: `The spoken comments of a work, oldest first, at most ${VOICE_COMMENT_MAX_PER_WORK}, without the audio: {voiceComments: [{id, anchor, mediaType, durationMs, bytes, sha256, own, createdWindow}]}. The audio of one is work.voice-comment-audio.get. ${RELATION}`,
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the recordings, possibly none",
      body: closed({
        voiceComments: Type.Array(VoiceComment, { maxItems: VOICE_COMMENT_MAX_PER_WORK }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workVoiceCommentsPost = defineRoute({
  id: "work.voice-comments.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/voice-comments",
  inventory: "app/api/works/[documentId]/voice-comments/route.ts",
  access: "course_teacher",
  summary: `Records a spoken comment on a paragraph: {anchor, mediaType, durationMs, audioBase64}, sent as application/json. The anchor is a written comment's; mediaType is audio/webm, audio/ogg or audio/mp4 and the bytes must start with that container's signature; durationMs is 1 to ${VOICE_COMMENT_MAX_MS} (two minutes); the audio is at most ${VOICE_COMMENT_MAX_BYTES} bytes in canonical standard Base64. Anything else, and the ${VOICE_COMMENT_MAX_PER_WORK + 1}st recording of a work, is 422 invalid_input; a larger body is 413. Only a teacher of the assignment; the student and every other person get 404. Answers the stored recording as work.voice-comments.get gives it.`,
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: VOICE_COMMENT_MAX_BODY_BYTES,
    body: closed({
      requestKey: RequestKeyWithoutConflict,
      anchor: TextAnchor,
      mediaType: MediaType,
      durationMs: Type.Integer({ minimum: 1, maximum: VOICE_COMMENT_MAX_MS }),
      audioBase64: Type.String({
        minLength: 4,
        maxLength: VOICE_COMMENT_MAX_BASE64,
        pattern: "^[A-Za-z0-9+/]+={0,2}$",
      }),
    }),
  },
  responses: [{ status: 201, description: "the stored recording", body: VoiceComment }],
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

export const workVoiceCommentAudioGet = defineRoute({
  id: "work.voice-comment-audio.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/voice-comments/{voiceCommentId}/audio",
  inventory: "app/api/works/[documentId]/voice-comments/[voiceCommentId]/audio/route.ts",
  access: "owner_or_course_teacher",
  summary: `The audio of one recording, audio/webm, audio/ogg or audio/mp4 as it was recorded, with X-Content-Type-Options: nosniff, an ETag of its SHA-256 and Cache-Control: private, no-cache (the browser asks again each time, so access follows the relation and deletion at once). ${RELATION}`,
  request: { params: closed({ documentId: WorkId, voiceCommentId: Id }) },
  responses: [
    {
      status: 200,
      description: "the audio bytes",
      contentType: [...VOICE_COMMENT_MEDIA_TYPES],
      headers: ["cache-control", "etag", "x-content-type-options"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workVoiceCommentDelete = defineRoute({
  id: "work.voice-comment.delete",
  method: "DELETE",
  path: "/api/v1/works/{documentId}/voice-comments/{voiceCommentId}",
  inventory: "app/api/works/[documentId]/voice-comments/[voiceCommentId]/route.ts",
  access: "course_teacher",
  summary:
    "Deletes a spoken comment. Only the teacher who recorded it, and only while still a teacher of the assignment; every other person, a recording of another work and a recording that is not there are the same 404. The recordings of a work also go with the work (retention).",
  request: { params: closed({ documentId: WorkId, voiceCommentId: Id }) },
  responses: [{ status: 204, description: "deleted" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workVoiceCommentsRoutes = [
  workVoiceCommentsGet,
  workVoiceCommentsPost,
  workVoiceCommentAudioGet,
  workVoiceCommentDelete,
] as const;
