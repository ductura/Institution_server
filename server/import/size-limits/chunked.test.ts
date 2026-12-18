import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { MAX_IMPORT_CHUNK_BYTES, startChunkedReceive, type ChunkSink } from "./chunked.ts";
import { ceilingImportSizeLimit, readImportSizeSetting, resolveImportSizeLimit } from "./policy.ts";

const LIMIT = resolveImportSizeLimit(
  readImportSizeSetting({
    format: "ductura-faculty-import-limits-v1",
    document: { defaultBytes: 10, byWorkType: {} },
    image: { defaultBytes: null, byWorkType: {} },
  }),
  "document",
  null,
);

function sink() {
  const parts: Uint8Array[] = [];
  const recorded: ChunkSink & { parts: Uint8Array[]; aborted: number } = {
    parts,
    aborted: 0,
    write: vi.fn(async (part: Uint8Array) => {
      parts.push(part);
    }),
    abort: vi.fn(async () => {
      recorded.aborted += 1;
    }),
  };
  return recorded;
}

const bytes = (...values: number[]) => Uint8Array.from(values);

function open(declaredBytes: number, to = sink(), maxPartBytes?: number) {
  const started = startChunkedReceive({
    declaredBytes,
    limit: LIMIT,
    sink: to,
    ...(maxPartBytes === undefined ? {} : { maxPartBytes }),
  });
  if (!started.ok) throw new Error(started.code);
  return { receiver: started.receiver, to };
}

describe("startChunkedReceive", () => {
  it("refuses a declared size above the limit before any byte, with the limit", () => {
    const to = sink();
    const started = startChunkedReceive({ declaredBytes: 11, limit: LIMIT, sink: to });
    expect(started).toEqual({ ok: false, code: "FILE_TOO_LARGE", byteLength: 11, maxBytes: 10 });
    expect(to.write).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 53])("refuses the declared size %s", (declaredBytes) => {
    expect(startChunkedReceive({ declaredBytes, limit: LIMIT, sink: sink() })).toEqual({
      ok: false,
      code: "INVALID_SIZE",
    });
  });

  it("takes exactly the limit in parts and gives the SHA-256 of the whole", async () => {
    const { receiver, to } = open(10, sink(), 4);
    const whole = bytes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    expect(await receiver.accept(0, whole.subarray(0, 4))).toEqual({ ok: true });
    expect(await receiver.accept(4, whole.subarray(4, 8))).toEqual({ ok: true });
    expect(await receiver.accept(8, whole.subarray(8))).toEqual({ ok: true });
    expect(receiver.received).toBe(10);
    expect(await receiver.finish()).toEqual({
      ok: true,
      byteLength: 10,
      sha256: createHash("sha256").update(whole).digest("hex"),
    });
    // Each part went to the sink as it came; the receiver joined nothing.
    expect(to.parts.map((part) => part.byteLength)).toEqual([4, 4, 2]);
    expect(to.aborted).toBe(0);
  });

  it("refuses a part out of order and aborts the sink", async () => {
    const { receiver, to } = open(4);
    expect(await receiver.accept(1, bytes(1))).toEqual({ ok: false, code: "OUT_OF_ORDER" });
    expect(to.aborted).toBe(1);
    expect(await receiver.accept(0, bytes(1))).toEqual({ ok: false, code: "CLOSED" });
    expect(await receiver.finish()).toEqual({ ok: false, code: "CLOSED" });
    expect(to.aborted).toBe(1);
  });

  it("refuses a part that would go past the declared size", async () => {
    const { receiver, to } = open(3);
    expect(await receiver.accept(0, bytes(1, 2))).toEqual({ ok: true });
    expect(await receiver.accept(2, bytes(3, 4))).toEqual({ ok: false, code: "LENGTH_MISMATCH" });
    expect(to.parts).toHaveLength(1);
    expect(to.aborted).toBe(1);
  });

  it("refuses an empty part and a part above the part size", async () => {
    expect(await open(4).receiver.accept(0, bytes())).toEqual({ ok: false, code: "INVALID_PART" });
    const small = open(4, sink(), 2);
    expect(await small.receiver.accept(0, bytes(1, 2, 3))).toEqual({
      ok: false,
      code: "INVALID_PART",
    });
  });

  it("never takes a part above 1 MiB, whatever part size is asked", async () => {
    const limit = ceilingImportSizeLimit("document");
    const started = startChunkedReceive({
      declaredBytes: limit.maxBytes,
      limit,
      sink: sink(),
      maxPartBytes: 4 * MAX_IMPORT_CHUNK_BYTES,
    });
    if (!started.ok) throw new Error(started.code);
    const part = new Uint8Array(MAX_IMPORT_CHUNK_BYTES + 1);
    expect(await started.receiver.accept(0, part)).toEqual({ ok: false, code: "INVALID_PART" });
  });

  it("refuses to finish before every byte came", async () => {
    const { receiver, to } = open(3);
    await receiver.accept(0, bytes(1, 2));
    expect(await receiver.finish()).toEqual({ ok: false, code: "INCOMPLETE" });
    expect(to.aborted).toBe(1);
  });

  it("refuses a second part while the first is still being written", async () => {
    let release!: () => void;
    const to = sink();
    to.write = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const { receiver } = open(4, to);
    const first = receiver.accept(0, bytes(1, 2));
    expect(await receiver.accept(0, bytes(1, 2))).toEqual({ ok: false, code: "OUT_OF_ORDER" });
    release();
    expect(await first).toEqual({ ok: false, code: "CLOSED" });
    expect(receiver.received).toBe(0);
    expect(to.aborted).toBe(1);
  });

  it("aborts the sink and closes when a write fails", async () => {
    const to = sink();
    to.write = vi.fn(() => Promise.reject(new Error("disk full")));
    const { receiver } = open(4, to);
    await expect(receiver.accept(0, bytes(1))).rejects.toThrow("disk full");
    expect(to.aborted).toBe(1);
    expect(await receiver.accept(0, bytes(1))).toEqual({ ok: false, code: "CLOSED" });
  });
});
