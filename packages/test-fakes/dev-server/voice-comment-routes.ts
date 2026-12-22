// A teacher's spoken comment on a paragraph on the dev fake server
// (work.voice-comments.get and .post, work.voice-comment-audio.get,
// work.voice-comment.delete; GLASOVNI-KOMENTAR-SRV). A teacher of the work's
// course records, the teachers and the student who owns the work hear, and only
// the author deletes; the one 404 covers every refusal. The real checks (the
// relation on every call, the table limits) are collaboration.create_voice_comment
// and its siblings; this fake keeps the signature and the bounds only.
import { createHash, randomUUID } from "node:crypto";

import { contentOf, requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

type Recording = {
  readonly id: string;
  readonly authorId: string;
  readonly anchor: unknown;
  readonly mediaType: "audio/webm" | "audio/ogg" | "audio/mp4";
  readonly durationMs: number;
  readonly audio: Buffer;
  readonly sha256: string;
  readonly createdWindow: string;
};

const RECORDINGS = new WeakMap<State, Map<string, Recording[]>>();

function recordingsOf(state: State, documentId: string): Recording[] {
  let all = RECORDINGS.get(state);
  if (all === undefined) RECORDINGS.set(state, (all = new Map()));
  let one = all.get(documentId);
  if (one === undefined) all.set(documentId, (one = []));
  return one;
}

function signed(mediaType: string, bytes: Buffer): boolean {
  if (mediaType === "audio/webm")
    return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mediaType === "audio/ogg") return bytes.subarray(0, 4).toString("latin1") === "OggS";
  return mediaType === "audio/mp4" && bytes.subarray(4, 8).toString("latin1") === "ftyp";
}

const SEED = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16, 0xab)]);

/** One invented recording of a teacher on a work, for the coverage of the routes that need one. */
export function seedVoiceComment(
  state: State,
  documentId: string,
  authorId: string,
  id: string,
): void {
  recordingsOf(state, documentId).push({
    id,
    authorId,
    anchor: {
      nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
      quote: "prvi odlomak",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 12,
    },
    mediaType: "audio/webm",
    durationMs: 45_000,
    audio: SEED,
    sha256: createHash("sha256").update(SEED).digest("hex"),
    createdWindow: "2026-12-19T09:00:00.000Z",
  });
}

const FIVE_MINUTES = 5 * 60_000;
const publicOf = (r: Recording, accountId: string) => ({
  id: r.id,
  anchor: r.anchor,
  mediaType: r.mediaType,
  durationMs: r.durationMs,
  bytes: r.audio.length,
  sha256: r.sha256,
  own: r.authorId === accountId,
  createdWindow: r.createdWindow,
});

export const VOICE_COMMENT_HANDLERS: Handlers = {
  "work.voice-comments.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    return {
      status: 200,
      body: {
        voiceComments: recordingsOf(state, work.documentId).map((r) => publicOf(r, account.id)),
      },
    };
  },
  "work.voice-comments.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    const all = recordingsOf(state, work.documentId);
    const key = requestKeyOf(state, account.id, "work.voice-comments.post", body.requestKey, [
      params.documentId,
      ...contentOf(body),
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const first = all.find((r) => r.id === key.outcomeId);
    if (first !== undefined) return { status: 201, body: publicOf(first, account.id) };
    const audio = Buffer.from(body.audioBase64, "base64");
    if (
      audio.length < 16 ||
      audio.length > 2 * 1024 * 1024 ||
      !signed(body.mediaType, audio) ||
      all.length >= 200
    ) {
      return { error: "invalid_input" };
    }
    const recording: Recording = {
      id: randomUUID(),
      authorId: account.id,
      anchor: body.anchor,
      mediaType: body.mediaType,
      durationMs: body.durationMs,
      audio,
      sha256: createHash("sha256").update(audio).digest("hex"),
      createdWindow: new Date(
        Math.floor(now.getTime() / FIVE_MINUTES) * FIVE_MINUTES,
      ).toISOString(),
    };
    all.push(recording);
    key.remember(recording.id);
    return { status: 201, body: publicOf(recording, account.id) };
  },
  "work.voice-comment-audio.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const found = recordingsOf(state, work.documentId).find((r) => r.id === params.voiceCommentId);
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-cache",
        etag: `"${found.sha256}"`,
        "x-content-type-options": "nosniff",
      },
      body: new Blob([found.audio], { type: found.mediaType }),
    };
  },
  "work.voice-comment.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    const all = recordingsOf(state, work.documentId);
    const at = all.findIndex((r) => r.id === params.voiceCommentId && r.authorId === account.id);
    if (at < 0) return { error: "not_found" };
    all.splice(at, 1);
    return { status: 204 };
  },
};
