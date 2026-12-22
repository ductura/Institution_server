import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";

// DIKTAT-GOVOR-SRV (Ductus#2077, Daniel 22 Dec 2026: dictation only on our own
// servers; docs/contracts/dictation-v1.md): one short piece of speech of a person
// who may write in the work comes in, its Croatian text goes out. The recognition
// is a separate process of ours behind server/dictation; no external service hears
// the audio. Neither the audio nor the text is stored or logged. The audio is WAV
// with 16-bit PCM, one channel, 16 kHz: the length is read from the bytes, never
// from the client, and the process needs no conversion through a file on disk.
// The contract names no model. Off until the operator turns it on: then 503.

/** The sample rate of the audio, one channel of 16-bit samples. */
export const DICTATION_SAMPLE_RATE = 16_000;
/** The bytes of the only WAV header accepted: RIFF, a 16-byte fmt and data, nothing else. */
export const DICTATION_WAV_HEADER_BYTES = 44;
/** The shortest and the longest piece in milliseconds. */
export const DICTATION_MIN_MS = 100;
export const DICTATION_MAX_MS = 30_000;
const BYTES_PER_MS = (DICTATION_SAMPLE_RATE * 2) / 1000;
/** The smallest and the largest file in bytes. */
export const DICTATION_MIN_BYTES = DICTATION_WAV_HEADER_BYTES + DICTATION_MIN_MS * BYTES_PER_MS;
export const DICTATION_MAX_BYTES = DICTATION_WAV_HEADER_BYTES + DICTATION_MAX_MS * BYTES_PER_MS;
const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
/** The body limit of the POST: the Base64 and the JSON around it. */
export const DICTATION_MAX_BODY_BYTES = base64Length(DICTATION_MAX_BYTES) + 1024;
/** The longest text of one piece; a longer one is refused as a whole, never cut. */
export const DICTATION_MAX_TEXT = 4000;
/** The most pieces one person may send in a minute, and at the same time. */
export const DICTATION_PER_MINUTE = 30;
export const DICTATION_AT_ONCE = 2;

export const workDictationPost = defineRoute({
  id: "work.dictation.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/dictation",
  inventory: "app/api/works/[documentId]/dictation/route.ts",
  access: "student_owner",
  summary: `Turns one short piece of the caller's speech into Croatian text: {audioBase64}, sent as application/json, answers {text}. The audio is a WAV file of 16-bit PCM, one channel, ${DICTATION_SAMPLE_RATE} Hz, with the plain ${DICTATION_WAV_HEADER_BYTES}-byte header, ${DICTATION_MIN_MS} to ${DICTATION_MAX_MS} ms by its own bytes, in canonical standard Base64; anything else is 422 invalid_input and a larger body 413. The text is empty when nothing was heard. Recognition runs in our own network; the audio and the text are held in memory for the request only and are never stored or logged, and the route writes nothing into the work. Only a person who may write in the work now: its student, or a current member of the team of a shared document; a work that is not there, is another person's or another institution's is the same 404, and a work that takes no changes is 409. More than ${DICTATION_PER_MINUTE} pieces a minute or ${DICTATION_AT_ONCE} at the same time from one person is 429 with Retry-After. 503 while dictation is turned off, busy or the recognition does not answer.`,
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: DICTATION_MAX_BODY_BYTES,
    body: closed({
      audioBase64: Type.String({
        minLength: base64Length(DICTATION_MIN_BYTES),
        maxLength: base64Length(DICTATION_MAX_BYTES),
        pattern: "^[A-Za-z0-9+/]+={0,2}$",
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the recognised text, possibly empty",
      body: closed({ text: Type.String({ maxLength: DICTATION_MAX_TEXT }) }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "not_accepting"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});
