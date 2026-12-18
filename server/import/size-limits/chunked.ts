/**
 * Receiving a file in parts (UVOZ-VECI-PROJEKTNI-SRV): the declared size is
 * checked against the limit before any byte, each part goes straight to a sink
 * (a file or the object store), the SHA-256 is computed as the parts arrive and
 * nothing holds more than the one part in hand. Parts come in order: the offset
 * of each must be the number of bytes already received. Any refusal closes the
 * receiver and aborts the sink, so a half-written file is never kept.
 *
 * The route that takes the parts changes the contract (a new route and its
 * upload session) and is a separate step; this is its core, with no I/O of its
 * own apart from the sink it is given.
 */
import { createHash } from "node:crypto";

import { checkImportSize, type ImportSizeLimit } from "./policy.ts";

/** The most bytes in one part (1 MiB): what the receiver holds at a time. */
export const MAX_IMPORT_CHUNK_BYTES = 1024 * 1024;

export type ChunkSink = {
  /** Writes one part; the receiver keeps no reference to it afterwards. */
  write(part: Uint8Array): Promise<void>;
  /** Discards everything written. */
  abort(): Promise<void>;
};

export type ChunkRefusal =
  | {
      readonly ok: false;
      readonly code: "FILE_TOO_LARGE";
      readonly byteLength: number;
      readonly maxBytes: number;
    }
  | {
      readonly ok: false;
      readonly code:
        | "INVALID_SIZE"
        | "INVALID_PART"
        | "OUT_OF_ORDER"
        | "LENGTH_MISMATCH"
        | "INCOMPLETE"
        | "CLOSED";
    };

export type ChunkedReceiver = {
  accept(offset: number, part: Uint8Array): Promise<{ readonly ok: true } | ChunkRefusal>;
  finish(): Promise<
    { readonly ok: true; readonly byteLength: number; readonly sha256: string } | ChunkRefusal
  >;
  /** Bytes received so far. */
  readonly received: number;
};

export type ChunkedStart = { readonly ok: true; readonly receiver: ChunkedReceiver } | ChunkRefusal;

/**
 * Opens a receiver for a file of `declaredBytes` bytes under `limit`. A size
 * that is not a positive safe integer is INVALID_SIZE; one above the limit is
 * FILE_TOO_LARGE with the limit, before the sink sees a byte.
 */
export function startChunkedReceive(input: {
  readonly declaredBytes: number;
  readonly limit: ImportSizeLimit;
  readonly sink: ChunkSink;
  readonly maxPartBytes?: number;
}): ChunkedStart {
  const { declaredBytes, limit, sink } = input;
  const maxPartBytes = Math.min(
    input.maxPartBytes ?? MAX_IMPORT_CHUNK_BYTES,
    MAX_IMPORT_CHUNK_BYTES,
  );
  if (!Number.isSafeInteger(declaredBytes) || declaredBytes < 1) {
    return { ok: false, code: "INVALID_SIZE" };
  }
  const fits = checkImportSize(declaredBytes, limit);
  if (!fits.ok) return fits;

  const hash = createHash("sha256");
  let received = 0;
  let busy = false;
  let closed = false;

  async function refuse<C extends ChunkRefusal>(refusal: C): Promise<C> {
    if (!closed) {
      closed = true;
      await sink.abort();
    }
    return refusal;
  }

  const receiver: ChunkedReceiver = {
    get received() {
      return received;
    },
    async accept(offset, part) {
      if (closed) return { ok: false, code: "CLOSED" };
      if (busy || offset !== received) return refuse({ ok: false, code: "OUT_OF_ORDER" });
      if (!(part instanceof Uint8Array) || part.byteLength < 1 || part.byteLength > maxPartBytes) {
        return refuse({ ok: false, code: "INVALID_PART" });
      }
      if (received + part.byteLength > declaredBytes) {
        return refuse({ ok: false, code: "LENGTH_MISMATCH" });
      }
      busy = true;
      try {
        hash.update(part);
        await sink.write(part);
      } catch (error) {
        busy = false;
        await refuse({ ok: false, code: "CLOSED" });
        throw error;
      }
      busy = false;
      // Closed by a refusal while this part was being written: it does not count.
      if (closed) return { ok: false, code: "CLOSED" };
      received += part.byteLength;
      return { ok: true };
    },
    async finish() {
      if (closed) return { ok: false, code: "CLOSED" };
      if (busy) return refuse({ ok: false, code: "OUT_OF_ORDER" });
      if (received !== declaredBytes) return refuse({ ok: false, code: "INCOMPLETE" });
      closed = true;
      return { ok: true, byteLength: received, sha256: hash.digest("hex") };
    },
  };
  return { ok: true, receiver };
}
