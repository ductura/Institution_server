// IP-17: the worker's reads and records of one part of a chain over a scripted
// query. Every id, hash and text here is invented.
import { describe, expect, it, vi } from "vitest";

import {
  createWorkerChainPartStore,
  MAX_NEXT_PARTS_PER_READ,
  MAX_PART_BYTES,
  MAX_PART_SEGMENTS,
  type WorkerChainPartRecord,
} from "./worker-chain-parts.ts";

const DOMAIN = "3f9b2c71-8d4e-4a65-b0c3-7e1d5a9f2b84";
const INSTITUTION = "c7a1e5d3-2b9f-4c86-a4e0-6d3b8f1c9e27";
const H = (letter: string) => letter.repeat(64);
const SINCE = new Date("2026-12-12T08:00:00.000Z");
const START = { position: 0, sequence: null };
const LATER = { position: 2, sequence: 20 };
const INVALID_ROW = { status: "unavailable", reason: "invalid_row" };
const INVALID_REQUEST = { status: "unavailable", reason: "invalid_request" };

function store(rows: unknown, fail = false) {
  const query = vi.fn(async (_text: string, _values: unknown[]) => {
    if (fail) throw new Error("connection to 10.0.0.9 refused for pkg-tajni");
    return { rows };
  });
  return {
    query,
    parts: createWorkerChainPartStore({
      db: { query } as never,
      evidenceDomainId: DOMAIN,
      checkVersion: 3,
    }),
  };
}

const next = (evidencePackageId: string, over: Record<string, unknown> = {}) => ({
  evidencePackageId,
  tailPosition: "2",
  tailSequence: "20",
  tailSince: SINCE,
  againPosition: "0",
  againSequence: null,
  againSegments: 2,
  againSince: SINCE,
  ...over,
});

const NONE_CHECKED = {
  againPosition: null,
  againSequence: null,
  againSegments: null,
  againSince: null,
};

function row(position: number, over: Record<string, unknown> = {}) {
  return {
    position: String(position),
    sequenceFrom: String(position * 10),
    institutionId: INSTITUTION,
    segmentHash: H(String(position)),
    payloadBytes: "123",
    isLast: false,
    headSegmentHash: H("4"),
    receiptPayload: "potvrda",
    receiptSignature: { keyId: "kljuc-izmisljeni" },
    initialDocument: null,
    startDocument: null,
    ...over,
  };
}
const SEAM = row(2, { initialDocument: "prazan rad", startDocument: "tekst na spoju" });
const segment = (position: number) => ({
  position,
  sequenceFrom: position * 10,
  segmentHash: H(String(position)),
  payloadBytes: 123,
  receipt: { payload: "potvrda", signature: { keyId: "kljuc-izmisljeni" } },
  receiptMismatch: null,
});

describe("listNext", () => {
  it("asks with the limits of a part and the version of the check, and returns both parts", async () => {
    const { query, parts } = store([
      next("pkg-a"),
      next("pkg-b", { tailPosition: "0", tailSequence: null, ...NONE_CHECKED }),
      next("pkg-c", { tailSince: null }),
    ]);
    expect(await parts.listNext(null, 3)).toEqual({
      status: "found",
      works: [
        {
          evidencePackageId: "pkg-a",
          tail: { ...LATER, since: SINCE },
          again: { ...START, segments: 2, since: SINCE },
        },
        { evidencePackageId: "pkg-b", tail: { ...START, since: SINCE }, again: null },
        {
          evidencePackageId: "pkg-c",
          tail: { ...LATER, since: null },
          again: { ...START, segments: 2, since: SINCE },
        },
      ],
    });
    expect(query.mock.calls[0]?.[1]).toEqual([DOMAIN, 3, MAX_PART_SEGMENTS, MAX_PART_BYTES, "", 3]);
  });

  it("refuses a request it would not send", async () => {
    const { query, parts } = store([]);
    expect(await parts.listNext("PKG", 1)).toEqual(INVALID_REQUEST);
    expect(await parts.listNext(null, 0)).toEqual(INVALID_REQUEST);
    expect(await parts.listNext(null, MAX_NEXT_PARTS_PER_READ + 1)).toEqual(INVALID_REQUEST);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["no list", null],
    ["a longer page", [next("pkg-b"), next("pkg-c"), next("pkg-d")]],
    ["an id before the cursor", [next("pkg-a")]],
    ["ids out of order", [next("pkg-c"), next("pkg-b")]],
    ["another column", [next("pkg-b", { more: 1 })]],
    ["a start at 0 that names a segment", [next("pkg-b", { tailPosition: "0" })]],
    ["a later start without its segment", [next("pkg-b", { tailSequence: null })]],
    ["a sequence of another shape", [next("pkg-b", { tailPosition: "0", tailSequence: "x" })]],
    ["a time of another shape", [next("pkg-b", { tailSince: "2026-12-12" })]],
    ["half of a checked part", [next("pkg-b", { againPosition: null })]],
    ["a checked part of no segments", [next("pkg-b", { againSegments: 0 })]],
    ["a checked part without its time", [next("pkg-b", { againSince: null })]],
  ])("takes no answer with %s", async (_name, rows) => {
    expect(await store(rows).parts.listNext("pkg-a", 2)).toEqual(INVALID_ROW);
  });
});

describe("readPart", () => {
  it("reads the first part from revision 0", async () => {
    const { query, parts } = store([
      row(1, { initialDocument: "prazan rad" }),
      row(2, { receiptPayload: null, receiptSignature: null, isLast: true }),
    ]);
    expect(await parts.readPart("pkg-a", START, null)).toEqual({
      status: "found",
      part: {
        institutionId: INSTITUTION,
        headSegmentHash: H("4"),
        initialDocument: "prazan rad",
        startDocument: null,
        seam: null,
        segments: [segment(1), { ...segment(2), receipt: null }],
        reachesEnd: true,
      },
    });
    expect(query.mock.calls[0]?.[1]).toEqual([
      DOMAIN,
      "pkg-a",
      0,
      null,
      MAX_PART_SEGMENTS,
      MAX_PART_BYTES,
    ]);
  });

  it("keeps the segment a later part starts from apart from the part's own", async () => {
    const { query, parts } = store([SEAM, row(3)]);
    expect(await parts.readPart("pkg-a", LATER, 1)).toEqual({
      status: "found",
      part: {
        institutionId: INSTITUTION,
        headSegmentHash: H("4"),
        initialDocument: "prazan rad",
        startDocument: "tekst na spoju",
        seam: segment(2),
        segments: [segment(3)],
        reachesEnd: false,
      },
    });
    // A part read again ends where it ended before.
    expect(query.mock.calls[0]?.[1]).toEqual([DOMAIN, "pkg-a", 2, 20, 1, MAX_PART_BYTES]);
  });

  it("gives a part with nothing after its start, and no rows as none", async () => {
    expect(await store([{ ...SEAM, isLast: true }]).parts.readPart("pkg-a", LATER, null)).toEqual(
      expect.objectContaining({
        part: expect.objectContaining({ seam: segment(2), segments: [], reachesEnd: true }),
      }),
    );
    expect(await store([]).parts.readPart("pkg-a", LATER, null)).toEqual({ status: "none" });
  });

  it("refuses a request it would not send", async () => {
    const { query, parts } = store([]);
    expect(await parts.readPart("PKG", START, null)).toEqual(INVALID_REQUEST);
    expect(await parts.readPart("pkg-a", { position: 0, sequence: 1 }, null)).toEqual(
      INVALID_REQUEST,
    );
    expect(await parts.readPart("pkg-a", { position: 1, sequence: null }, null)).toEqual(
      INVALID_REQUEST,
    );
    expect(await parts.readPart("pkg-a", START, 0)).toEqual(INVALID_REQUEST);
    expect(await parts.readPart("pkg-a", START, MAX_PART_SEGMENTS + 1)).toEqual(INVALID_REQUEST);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["no list", null],
    ["more segments than asked for", [SEAM, row(3), row(4), row(5)]],
    ["a gap", [SEAM, row(4)]],
    ["another start", [row(3)]],
    ["another first segment", [{ ...SEAM, sequenceFrom: "19" }]],
    ["events out of order", [SEAM, row(3, { sequenceFrom: "20" })]],
    ["a segment after the last one", [{ ...SEAM, isLast: true }, row(3)]],
    ["two heads", [SEAM, row(3, { headSegmentHash: H("5") })]],
    ["two institutions", [SEAM, row(3, { institutionId: DOMAIN })]],
    ["a text past the first row", [SEAM, row(3, { startDocument: "drugi" })]],
    ["a receipt without its signature", [SEAM, row(3, { receiptSignature: null })]],
    ["a size of another shape", [SEAM, row(3, { payloadBytes: 123 })]],
  ])("takes no answer with %s", async (_name, rows) => {
    expect(await store(rows).parts.readPart("pkg-a", LATER, 2)).toEqual(INVALID_ROW);
  });

  it("takes no stored start for a part that starts at revision 0", async () => {
    const { parts } = store([row(1, { startDocument: "tekst" })]);
    expect(await parts.readPart("pkg-a", START, null)).toEqual(INVALID_ROW);
  });
});

const RECORD: WorkerChainPartRecord = {
  evidencePackageId: "pkg-a",
  from: LATER,
  to: { position: 4, sequence: 40, segmentHash: H("4") },
  proof: { receiptHash: H("e"), documentHash: H("f"), keyIds: ["kljuc-izmisljeni"] },
};

describe("recordPart and saveStart", () => {
  it("records a checked part with what it proved", async () => {
    const { query, parts } = store([{ outcome: "recorded" }]);
    expect(await parts.recordPart(RECORD)).toEqual({ status: "recorded" });
    expect(query.mock.calls[0]?.[1]).toEqual([
      DOMAIN,
      "pkg-a",
      3,
      "verified",
      2,
      20,
      4,
      40,
      H("4"),
      H("e"),
      H("f"),
      ["kljuc-izmisljeni"],
    ]);
  });

  it("records a broken part without any proof", async () => {
    const { query, parts } = store([{ outcome: "exists" }]);
    expect(await parts.recordPart({ ...RECORD, proof: null })).toEqual({ status: "exists" });
    const values = query.mock.calls[0]?.[1] ?? [];
    expect(values[3]).toBe("broken");
    expect(values.slice(9)).toEqual([null, null, []]);
  });

  it("refuses a record that covers nothing, too much or proves nothing", async () => {
    const { query, parts } = store([{ outcome: "recorded" }]);
    const to = RECORD.to;
    const proof = { receiptHash: H("e"), documentHash: H("f"), keyIds: [] };
    for (const wrong of [
      { ...RECORD, to: { ...to, position: 2 } },
      { ...RECORD, to: { ...to, position: 2 + MAX_PART_SEGMENTS + 1 } },
      { ...RECORD, to: { ...to, segmentHash: "x" } },
      { ...RECORD, proof },
    ]) {
      expect(await parts.recordPart(wrong)).toEqual(INVALID_REQUEST);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("stores the text the next part starts from", async () => {
    const { query, parts } = store([{ outcome: "mismatch" }]);
    expect(await parts.saveStart("pkg-a", 4, H("4"), "tekst")).toEqual({ status: "mismatch" });
    expect(query.mock.calls[0]?.[1]).toEqual([DOMAIN, "pkg-a", 4, H("4"), "tekst"]);
    expect(await parts.saveStart("pkg-a", 0, H("4"), "tekst")).toEqual(INVALID_REQUEST);
  });

  it("takes no word it does not know", async () => {
    expect(await store([{ outcome: "mismatch" }]).parts.recordPart(RECORD)).toEqual(INVALID_ROW);
    expect(await store([]).parts.recordPart(RECORD)).toEqual(INVALID_ROW);
  });

  it("gives every failed query as source_failed, without the driver's text", async () => {
    const { parts } = store([], true);
    const failed = { status: "unavailable", reason: "source_failed" };
    expect(await parts.listNext(null, 1)).toEqual(failed);
    expect(await parts.readPart("pkg-a", START, null)).toEqual(failed);
    expect(await parts.recordPart(RECORD)).toEqual(failed);
    expect(await parts.saveStart("pkg-a", 4, H("4"), "tekst")).toEqual(failed);
  });
});
