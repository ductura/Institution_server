// GET and POST /api/v1/works/{documentId}/voice-comments, GET
// .../voice-comments/{voiceCommentId}/audio and DELETE
// .../voice-comments/{voiceCommentId} (work.voice-comments.get,
// work.voice-comments.post, work.voice-comment-audio.get,
// work.voice-comment.delete; GLASOVNI-KOMENTAR-SRV, Ductus#2074, N-04): a
// teacher's spoken comment on a paragraph of a work. The HTTP edge only, as
// work-messages: a live session cookie (401), the work id decoded once by
// workIdFromPath and the recording id read as a UUID (anything else is the same
// 404 as another's work, C-23), for the POST the media type, the bounded body,
// its shape and the audio read from its bytes, then server/database/voice-comments.
// The database decides who may; a refusal of the relation is 404. The audio is
// served only under its own type, nosniff, its ETag and "private, no-cache": the
// browser asks again each time, so a lost relation or a deleted recording or work
// stops it at once (C-23). A throw is 503 and reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  VOICE_COMMENT_MAX_BYTES,
  workIdFromPath,
  workVoiceCommentAudioGet,
  workVoiceCommentDelete,
  workVoiceCommentsGet,
  workVoiceCommentsPost,
} from "../../contracts/index.ts";
import { createVoiceComments, type VoiceComments, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const BODY_TIMEOUT_MS = 20_000;
const REVALIDATE = "private, no-cache";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const GET_BODY = workVoiceCommentsGet.responses[0].body;
const POST_BODY = workVoiceCommentsPost.request.body;
const POST_ANSWER = workVoiceCommentsPost.responses[0].body;

/** Answers a closed refusal of the port with its status and problem code. */
function refusalOf(
  response: ServerResponse,
  status: "unauthenticated" | "not_found" | "invalid" | "unavailable",
): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

/** Whether the bytes start with the signature of the container the type names. */
export function hasContainerSignature(mediaType: string, bytes: Buffer): boolean {
  if (mediaType === "audio/webm")
    return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mediaType === "audio/ogg") return bytes.subarray(0, 4).toString("latin1") === "OggS";
  if (mediaType === "audio/mp4") return bytes.subarray(4, 8).toString("latin1") === "ftyp";
  return false;
}

type Edge = { readonly voiceComments: VoiceComments; readonly touch?: (token: string) => void };

function workOf(params: Record<string, string> | undefined): string | null {
  const documentId = workIdFromPath(params?.documentId ?? "");
  return documentId !== null && isWorkId(documentId) ? documentId : null;
}

function idOf(params: Record<string, string> | undefined): string | null {
  const id = params?.voiceCommentId ?? "";
  return UUID.test(id) ? id.toLowerCase() : null;
}

function failed(response: ServerResponse, id: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

export function createVoiceCommentsGetRoute({ voiceComments }: Edge): Route {
  return {
    contract: workVoiceCommentsGet,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workOf(params);
      if (documentId === null) return sendProblem(response, 404, "not_found");
      try {
        const answer = await voiceComments.list(token, documentId);
        if (answer.status !== "ok") return refusalOf(response, answer.status);
        const body = { voiceComments: answer.voiceComments };
        if (!Value.Check(GET_BODY, body)) {
          return failed(
            response,
            workVoiceCommentsGet.id,
            new Error("answer outside the contract"),
          );
        }
        response.setHeader("cache-control", "no-store");
        sendJson(response, 200, body);
      } catch (error) {
        failed(response, workVoiceCommentsGet.id, error);
      }
    },
  };
}

export function createVoiceCommentsPostRoute({ voiceComments, touch }: Edge): Route {
  return {
    contract: workVoiceCommentsPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workOf(params);
      if (documentId === null) return refuse(response, 404, "not_found");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        workVoiceCommentsPost.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(POST_BODY, json.value)) return sendProblem(response, 422, "invalid_input");
      const { anchor, mediaType, durationMs, audioBase64, requestKey } = json.value;
      const audio = Buffer.from(audioBase64, "base64");
      // Only canonical Base64: Node would skip or pad what another reader refuses.
      if (
        audio.toString("base64") !== audioBase64 ||
        audio.length < 16 ||
        audio.length > VOICE_COMMENT_MAX_BYTES ||
        !hasContainerSignature(mediaType, audio)
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const answer = await voiceComments.create(
          token,
          documentId,
          { anchor, mediaType, durationMs, audio },
          requestKey?.toLowerCase(),
        );
        if (answer.status !== "created") return refusalOf(response, answer.status);
        if (!Value.Check(POST_ANSWER, answer.voiceComment)) {
          return failed(
            response,
            workVoiceCommentsPost.id,
            new Error("answer outside the contract"),
          );
        }
        sendJson(response, 201, answer.voiceComment);
        touch?.(token);
      } catch (error) {
        failed(response, workVoiceCommentsPost.id, error);
      }
    },
  };
}

export function createVoiceCommentAudioGetRoute({ voiceComments }: Edge): Route {
  return {
    contract: workVoiceCommentAudioGet,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workOf(params);
      const voiceCommentId = idOf(params);
      if (documentId === null || voiceCommentId === null) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const answer = await voiceComments.audio(token, documentId, voiceCommentId);
        if (answer.status !== "ok") return refusalOf(response, answer.status);
        response.writeHead(200, {
          "content-type": answer.mediaType,
          "content-length": String(answer.audio.length),
          "cache-control": REVALIDATE,
          etag: `"${answer.sha256}"`,
          "x-content-type-options": "nosniff",
        });
        response.end(answer.audio);
      } catch (error) {
        failed(response, workVoiceCommentAudioGet.id, error);
      }
    },
  };
}

export function createVoiceCommentDeleteRoute({ voiceComments, touch }: Edge): Route {
  return {
    contract: workVoiceCommentDelete,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workOf(params);
      const voiceCommentId = idOf(params);
      if (documentId === null || voiceCommentId === null) {
        return refuse(response, 404, "not_found");
      }
      try {
        const answer = await voiceComments.remove(token, documentId, voiceCommentId);
        if (answer.status !== "removed") return refusalOf(response, answer.status);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        touch?.(token);
      } catch (error) {
        failed(response, workVoiceCommentDelete.id, error);
      }
    },
  };
}

/** The four routes over main's application withActor; server/server.ts mounts them. */
export function createVoiceCommentsRoutesFor(main: { withActor: WithActor }): Route[] {
  const edge: Edge = {
    voiceComments: createVoiceComments(main.withActor),
    touch: (token) => {
      void recordActivity(token, main.withActor).catch(() => undefined);
    },
  };
  return [
    createVoiceCommentsGetRoute(edge),
    createVoiceCommentsPostRoute(edge),
    createVoiceCommentAudioGetRoute(edge),
    createVoiceCommentDeleteRoute(edge),
  ];
}
