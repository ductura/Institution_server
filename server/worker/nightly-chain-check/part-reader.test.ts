// Hand-made fakes and invented data only.
import { describe, expect, it, vi } from "vitest";

import { createNightlyPartReader, type NightlyPartReaderDeps } from "./part-reader.ts";

const INSTITUTION = "3f0b7c52-8d14-4e6a-9b21-c5a7e0f4d638";
const DOMAIN = "7c41e9a8-2b5f-4d03-8e76-1f9a3c60b2d5";
const H = (letter: string): string => letter.repeat(64);
const KEYS = [{ keyId: "kljuc-izmisljeni" }] as never;
const FROM = { position: 0, sequence: null };

const receipt = (over: object = {}) => ({
  payload: { evidencePackageId: "pkg-a", evidenceDomainId: DOMAIN, ...over },
  signature: {},
});
const segment = (position: number, over: object = {}) => ({
  position,
  sequenceFrom: position * 10,
  segmentHash: H("abcdef"[position]!),
  payloadBytes: 3,
  receipt: receipt(),
  receiptMismatch: null,
  ...over,
});
const part = (over: object = {}) => ({
  institutionId: INSTITUTION,
  headSegmentHash: H("9"),
  seam: null,
  segments: [segment(1), segment(2)],
  reachesEnd: true,
  initialDocument: null,
  startDocument: null,
  ...over,
});

function reader(answer: unknown, over: object = {}) {
  const store = {
    listNext: vi.fn(async () => ({ status: "found", works: [] })),
    readPart: vi.fn(async () => answer),
    recordPart: vi.fn(async () => ({ status: "exists" })),
    saveStart: vi.fn(async () => ({ status: "mismatch" })),
  };
  const readImmutable = vi.fn(async ({ segmentHash: hash }: { segmentHash: string }) => ({
    status: "found",
    bytes: new TextEncoder().encode(`${hash[0]}${hash[0]}${hash[0]}`),
  }));
  const readKeys = vi.fn(async () => ({ status: "ok", keys: KEYS }));
  const deps = {
    evidenceDomainId: DOMAIN,
    store,
    payloads: { readImmutable },
    readKeys,
    ...over,
  } as unknown as NightlyPartReaderDeps;
  return { read: createNightlyPartReader(deps), store, readImmutable, readKeys };
}
const found = (over: object = {}) => ({ status: "found", part: part(over) });
const signal = new AbortController().signal;

describe("the reader of one part", () => {
  it("answers a first part with its segments, receipts and the package's end", async () => {
    const { read, store } = reader(found());
    const answer = await read.readPart("pkg-a", FROM, 7, signal);
    expect(store.readPart).toHaveBeenCalledWith("pkg-a", FROM, 7);
    expect(answer).toMatchObject({
      status: "found",
      part: {
        start: null,
        receipts: [receipt(), receipt()],
        endSegmentHash: H("9"),
        keys: KEYS,
        last: { position: 2, sequence: 20, segmentHash: H("c") },
        reachesEnd: true,
        pendingSegments: 0,
        receiptMismatch: null,
      },
    });
    expect(answer.status === "found" && answer.part.segments).toHaveLength(2);
  });

  it("keeps the segment before a later part apart from the part itself", async () => {
    const { read } = reader(
      found({
        seam: segment(1),
        segments: [segment(2), segment(3)],
        startDocument: "tekst",
        reachesEnd: false,
      }),
    );
    const answer = await read.readPart("pkg-a", { position: 1, sequence: 10 }, null, signal);
    if (answer.status !== "found") throw new Error(answer.status);
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    expect(answer.part.start).toMatchObject({
      position: 1,
      segmentHash: H("b"),
      document: "tekst",
    });
    expect(decode(answer.part.start!.segment)).toBe("bbb");
    expect(answer.part.segments.map(decode)).toEqual(["ccc", "ddd"]);
    expect(answer.part.receipts).toHaveLength(2);
    // Not the end of the work: the part ends at its own last segment.
    expect(answer.part.endSegmentHash).toBe(H("d"));
  });

  it("stops before the first segment without a receipt and counts the rest", async () => {
    const { read, readImmutable } = reader(
      found({ segments: [segment(1), segment(2, { receipt: null }), segment(3)] }),
    );
    const answer = await read.readPart("pkg-a", FROM, null, signal);
    expect(answer).toMatchObject({
      part: { pendingSegments: 2, endSegmentHash: H("b"), last: { position: 1 } },
    });
    expect(readImmutable).toHaveBeenCalledTimes(1);
  });

  it("names the position in the work of a receipt that belongs elsewhere", async () => {
    const { read } = reader(
      found({
        seam: segment(1),
        segments: [segment(2), segment(3, { receipt: receipt({ evidencePackageId: "pkg-b" }) })],
        startDocument: "tekst",
      }),
    );
    expect(await read.readPart("pkg-a", { position: 1, sequence: 10 }, null, signal)).toMatchObject(
      { part: { receiptMismatch: { segment: 3, detail: "evidencePackageId" } } },
    );
  });

  it("reads no storage when the text the part starts from is not saved", async () => {
    const { read, readImmutable } = reader(found({ seam: segment(1), segments: [segment(2)] }));
    expect(await read.readPart("pkg-a", { position: 1, sequence: 10 }, null, signal)).toEqual({
      status: "unavailable",
      reason: "start_unavailable",
    });
    expect(readImmutable).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "none" }, { status: "not_found" }],
    [
      { status: "unavailable", reason: "source_failed" },
      { status: "unavailable", reason: "database_source_failed" },
    ],
  ])("answers %j as %j", async (answer, expected) => {
    expect(await reader(answer).read.readPart("pkg-a", FROM, null, signal)).toEqual(expected);
  });

  it.each([
    ["throw", async () => Promise.reject(new Error("izmisljena greska"))],
    ["answer nothing usable", async () => ({ status: "unavailable" })],
  ])("has no keys when their reader does %s", async (_name, readKeys) => {
    const { read } = reader(found(), { readKeys });
    expect(await read.readPart("pkg-a", FROM, null, signal)).toEqual({
      status: "unavailable",
      reason: "keys_unavailable",
    });
  });
});

describe("the list and the records of parts", () => {
  it("passes the list on, and throws without a reason when it cannot be read", async () => {
    const { read, store } = reader(found());
    expect(await read.listNext("pkg-a", 5)).toEqual([]);
    expect(store.listNext).toHaveBeenCalledWith("pkg-a", 5);
    store.listNext.mockResolvedValue({ status: "unavailable", reason: "tajna" } as never);
    await expect(read.listNext(null, 5)).rejects.toThrow(/^works_unavailable$/u);
  });

  it("answers a record and a saved text with their closed status", async () => {
    const { read, store } = reader(found());
    expect(await read.recordPart({} as never)).toBe("exists");
    expect(await read.saveStart("pkg-a", 3, H("a"), "tekst")).toBe("mismatch");
    expect(store.saveStart).toHaveBeenCalledWith("pkg-a", 3, H("a"), "tekst");
  });
});
