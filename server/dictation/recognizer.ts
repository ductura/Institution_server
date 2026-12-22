// The port of speech recognition and its one adapter, a whisper.cpp server
// (POST /inference) or a process that speaks the same form. The model is that
// process's own setting; nothing here names one. The audio goes out as one
// multipart request from memory and the text comes back; neither is written,
// logged or put in an error, and a failure is one closed word without a cause.
import { randomUUID } from "node:crypto";

import { DICTATION_MAX_TEXT } from "../contracts/index.ts";

export type Recognition =
  { readonly status: "ok"; readonly text: string } | { readonly status: "unavailable" };

export type SpeechRecognizer = {
  /** Never throws; `signal` stops the work when the caller is gone. */
  recognize(wav: Uint8Array, signal: AbortSignal): Promise<Recognition>;
};

/** The longest one piece may take. */
export const RECOGNITION_TIMEOUT_MS = 25_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const UNAVAILABLE: Recognition = { status: "unavailable" };
/** What whisper.cpp writes for a piece without speech. */
const NOTHING_HEARD = "[BLANK_AUDIO]";

/** One line of plain text: NFC, no control, invisible or broken characters, single spaces. */
function plainText(raw: string): string {
  return raw
    .replaceAll(NOTHING_HEARD, " ")
    .normalize("NFC")
    .replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ")
    .trim();
}

/** The whole answer, or null past the limit. */
async function readAnswer(body: ReadableStream<Uint8Array>): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

function textOf(answer: Buffer): string | null {
  const json = answer.toString("utf8");
  // Broken UTF-8 would come back as replacement characters.
  if (!Buffer.from(json).equals(answer)) return null;
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || !("text" in parsed)) return null;
  if (typeof parsed.text !== "string") return null;
  const text = plainText(parsed.text);
  // A longer text is refused as a whole: a cut one would lose words without a trace.
  return text.length > DICTATION_MAX_TEXT ? null : text;
}

/** The settings of one piece: Croatian as spoken, never a translation. */
const FIELDS = [
  ["language", "hr"],
  ["translate", "false"],
  ["temperature", "0"],
  ["response_format", "json"],
] as const;

function formOf(wav: Uint8Array, boundary: string): Uint8Array<ArrayBuffer> {
  const part = (disposition: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; ${disposition}\r\n`;
  const fields = FIELDS.map(([name, value]) => `${part(`name="${name}"`)}\r\n${value}\r\n`);
  return Uint8Array.from(
    Buffer.concat([
      Buffer.from(fields.join("")),
      Buffer.from(`${part('name="file"; filename="audio.wav"')}Content-Type: audio/wav\r\n\r\n`),
      wav,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  );
}

export function createSpeechRecognizer(
  origin: string,
  fetcher: typeof fetch,
  timeoutMs = RECOGNITION_TIMEOUT_MS,
): SpeechRecognizer {
  return {
    async recognize(wav, signal) {
      const boundary = `ductura-${randomUUID()}`;
      try {
        const response = await fetcher(`${origin}/inference`, {
          method: "POST",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          body: formOf(wav, boundary),
          // A redirect could name an address outside our network.
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
        if (!response.ok || response.body === null) {
          await response.body?.cancel();
          return UNAVAILABLE;
        }
        const answer = await readAnswer(response.body);
        const text = answer === null ? null : textOf(answer);
        return text === null ? UNAVAILABLE : { status: "ok", text };
      } catch {
        // Closed on purpose: a parser's message can quote the text it read.
        return UNAVAILABLE;
      }
    },
  };
}
