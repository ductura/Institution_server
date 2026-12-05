// EVID-JAVNO-SIDRO: the two HTTP clients of the anchor, over the `fetch`
// the caller injects (this module never reaches a global network call):
//
// - the witness client speaks C2SP tlog-witness `add-checkpoint`:
//   `POST <prefix>/add-checkpoint` with `old <size>` LF, one base64 proof
//   hash per line, an empty line and the signed note. 200 gives the
//   cosignature lines, 409 the size the witness last cosigned;
// - the publisher puts the day's note create-only at
//   `<publishUrl>/<day>.checkpoint` (`If-None-Match: *`). When the
//   destination already holds the day (412) it reads back what is held.
//
// No redirect is followed (the token never goes elsewhere), every request has
// its own time limit as well as the job's signal, and every answer is read
// up to a bound. Failures are closed codes, never a body or a message.

import type { AnchorConfig, AnchorWitnessConfig } from "./config.ts";

export type AnchorFetch = (input: string, init: RequestInit) => Promise<Response>;

export type AnchorHttpDeps = {
  readonly fetch: AnchorFetch;
  /** Signal that ends one request; default AbortSignal.timeout. */
  readonly timeout?: (ms: number) => AbortSignal;
  /** Per-request time limit; default ANCHOR_REQUEST_TIMEOUT_MS. */
  readonly timeoutMs?: number;
};

export const ANCHOR_REQUEST_TIMEOUT_MS = 15_000;
/** The longest witness answer read (as MAX_WITNESS_ANSWER_BYTES of evidence). */
export const MAX_WITNESS_RESPONSE_BYTES = 4096;
/** The longest published note read back. */
export const MAX_PUBLISHED_NOTE_BYTES = 64 * 1024;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export type WitnessClientAnswer =
  /** The body's bytes as received; the caller decodes and checks them. */
  | { status: "cosigned"; body: Uint8Array }
  | { status: "conflict"; size: number }
  | { status: "failed"; code: string };

export type PublisherAnswer =
  | { status: "published" }
  /** The held note's bytes as received; the caller decodes and checks them. */
  | { status: "existing"; note: Uint8Array }
  | { status: "failed"; code: string };

type Read = { ok: true; bytes: Uint8Array } | { ok: false; code: "too_large" | "unreadable" };

/** The body's bytes exactly as received, refused past `limit` bytes without reading further. */
async function readBody(response: Response, limit: number): Promise<Read> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { ok: true, bytes: new Uint8Array(0) };
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, code: "too_large" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, code: "unreadable" };
  }
}

/**
 * The size of a 409 answer: ASCII decimal digits without a leading zero,
 * optionally ending in one LF, as a safe integer; null otherwise.
 */
export function decimalSize(bytes: Uint8Array): number | null {
  const end = bytes.at(-1) === 0x0a ? bytes.length - 1 : bytes.length;
  if (end === 0 || end > 16 || (bytes[0] === 0x30 && end > 1)) return null;
  let size = 0;
  for (let i = 0; i < end; i += 1) {
    const digit = bytes[i]! - 0x30;
    if (digit < 0 || digit > 9) return null;
    size = size * 10 + digit;
  }
  return Number.isSafeInteger(size) ? size : null;
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

type Sent = { ok: true; response: Response } | { ok: false; code: string };

async function send(
  deps: AnchorHttpDeps,
  prefix: string,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Sent> {
  if (signal.aborted) return { ok: false, code: "aborted" };
  const limit = (deps.timeout ?? ((ms) => AbortSignal.timeout(ms)))(
    deps.timeoutMs ?? ANCHOR_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = await deps.fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([signal, limit]),
    });
    return { ok: true, response };
  } catch {
    if (signal.aborted) return { ok: false, code: "aborted" };
    return { ok: false, code: limit.aborted ? `${prefix}_timeout` : `${prefix}_unreachable` };
  }
}

/** The request body of add-checkpoint (C2SP tlog-witness). */
export function addCheckpointBody(
  oldSize: number,
  proof: readonly Uint8Array[],
  note: string,
): string {
  const lines = proof.map((hash) => `${Buffer.from(hash).toString("base64")}\n`).join("");
  return `old ${oldSize}\n${lines}\n${note}`;
}

const WITNESS_STATUS_CODES: Readonly<Record<number, string>> = Object.freeze({
  400: "witness_request_rejected",
  403: "witness_key_unknown",
  404: "witness_log_unknown",
  422: "witness_proof_rejected",
});

/**
 * The witness port over the configured witnesses: an add-checkpoint request
 * to the witness of that name. A name outside the configuration is not asked.
 */
export function createWitnessClient(
  witnesses: readonly AnchorWitnessConfig[],
  deps: AnchorHttpDeps,
): (
  input: { witness: string; oldSize: number; proof: readonly Uint8Array[]; note: string },
  signal: AbortSignal,
) => Promise<WitnessClientAnswer> {
  const byName = new Map(witnesses.map((witness) => [witness.name, witness.url]));
  return async (input, signal) => {
    const prefix = byName.get(input.witness);
    if (prefix === undefined) return { status: "failed", code: "witness_not_configured" };
    if (!Number.isSafeInteger(input.oldSize) || input.oldSize < 0)
      return { status: "failed", code: "witness_request_invalid" };
    const sent = await send(
      deps,
      "witness",
      `${prefix}/add-checkpoint`,
      {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: addCheckpointBody(input.oldSize, input.proof, input.note),
      },
      signal,
    );
    if (!sent.ok) return { status: "failed", code: sent.code };
    const { response } = sent;
    if (response.status === 200) {
      const read = await readBody(response, MAX_WITNESS_RESPONSE_BYTES);
      return read.ok
        ? { status: "cosigned", body: read.bytes }
        : { status: "failed", code: `witness_answer_${read.code}` };
    }
    if (response.status === 409) {
      const read = await readBody(response, 32);
      const size = read.ok ? decimalSize(read.bytes) : null;
      return size !== null
        ? { status: "conflict", size }
        : { status: "failed", code: "witness_conflict_invalid" };
    }
    await discard(response);
    return {
      status: "failed",
      code: WITNESS_STATUS_CODES[response.status] ?? "witness_http_error",
    };
  };
}

/** The publisher port: the day's note, create-only, at `<publishUrl>/<day>.checkpoint`. */
export function createNotePublisher(
  config: Pick<AnchorConfig, "publishUrl" | "publishToken">,
  deps: AnchorHttpDeps,
): (input: { day: string; note: string }, signal: AbortSignal) => Promise<PublisherAnswer> {
  const auth: Record<string, string> =
    config.publishToken === null ? {} : { authorization: `Bearer ${config.publishToken}` };
  return async (input, signal) => {
    if (!DAY.test(input.day)) return { status: "failed", code: "publisher_request_invalid" };
    const url = `${config.publishUrl}/${input.day}.checkpoint`;
    const put = await send(
      deps,
      "publisher",
      url,
      {
        method: "PUT",
        headers: {
          ...auth,
          "content-type": "text/plain; charset=utf-8",
          "if-none-match": "*",
        },
        body: input.note,
      },
      signal,
    );
    if (!put.ok) return { status: "failed", code: put.code };
    const status = put.response.status;
    await discard(put.response);
    if (status === 200 || status === 201 || status === 204) return { status: "published" };
    if (status === 401 || status === 403)
      return { status: "failed", code: "publisher_unauthorized" };
    if (status !== 412) return { status: "failed", code: "publisher_http_error" };

    // The day is already there: read what is held, for the caller to check.
    const get = await send(deps, "publisher", url, { method: "GET", headers: auth }, signal);
    if (!get.ok) return { status: "failed", code: get.code };
    if (get.response.status !== 200) {
      await discard(get.response);
      return { status: "failed", code: "publisher_read_failed" };
    }
    const read = await readBody(get.response, MAX_PUBLISHED_NOTE_BYTES);
    return read.ok
      ? { status: "existing", note: read.bytes }
      : { status: "failed", code: "publisher_read_failed" };
  };
}
