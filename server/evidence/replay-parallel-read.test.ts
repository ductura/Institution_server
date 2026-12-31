// ARH-R2: the payloads of one replay page are read a few at a time, ahead of
// the segment the page is at, in chain order and fail-closed, and the page is
// byte-equal to the one read one by one.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ReplayAuthorReader,
  ReplayHead,
  ReplayResolutionReader,
  ReplayRestoreReader,
  ReplaySessionReader,
  ReplaySource,
  ReplaySuggestionReader,
} from "../database/index.ts";
import * as domain from "../domain/index.ts";
import {
  canonicalEvidenceSegmentV2,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  REVISION_ZERO_SHA256,
  sha256WebCrypto,
} from "../domain/index.ts";
import {
  type EvidencePayloadReadResult,
  InMemoryEvidencePayloadStore,
  type InstitutionEvidencePayloadReader,
} from "../external/storage/index.ts";

import {
  MAX_REPLAY_PAGE_SEGMENTS,
  readReplayPage,
  REPLAY_PAYLOAD_READ_LIMIT,
  type ReplayReadResult,
} from "./replay.ts";
import { readReplayAuthorsPage } from "./replay-authors.ts";

// Counts every verification, the step that derives a segment's hash.
vi.mock("../domain/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof domain>();
  return {
    ...real,
    verifyCanonicalEvidencePayloadV2: vi.fn(real.verifyCanonicalEvidencePayloadV2),
  };
});
const verify = vi.mocked(domain.verifyCanonicalEvidencePayloadV2);

// Synthetic only: invented ids and Lorem ipsum.
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-ana-z9";
const DOCUMENT = "doc-ana-z9";

type BuiltRecord = { payloads: string[]; hashes: string[] };

/** `count` chained segments from revision 0; `restoreAt` ends with a restore-shaped change. */
async function buildRecord(count: number, restoreAt = -1): Promise<BuiltRecord> {
  const payloads: string[] = [];
  const hashes: string[] = [];
  let previousFinal = REVISION_ZERO_SHA256;
  for (let index = 0; index < count; index++) {
    const sequence = index + 1;
    const final = sequence.toString(16).padStart(64, "0");
    const canonical = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: DOCUMENT,
      sessionId: "session-ana",
      segmentId: `segment-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-20T10:00:00.000Z",
      observedEndedAt: "2026-10-20T10:00:00.000Z",
      initialDocumentHash: previousFinal,
      finalDocumentHash: final,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        {
          sequence,
          source: index === restoreAt ? "unattributed" : "editor",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: "Lorem" }] },
            },
          ],
          beforeDocumentHash: previousFinal,
          afterDocumentHash: final,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    payloads.push(canonical);
    hashes.push(await sha256WebCrypto(canonical));
    previousFinal = final;
  }
  return { payloads, hashes };
}

async function storeOf(record: BuiltRecord): Promise<InMemoryEvidencePayloadStore> {
  const store = new InMemoryEvidencePayloadStore();
  for (const [index, canonicalPayload] of record.payloads.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: record.hashes[index] as string,
      canonicalPayload,
    });
  }
  return store;
}

/**
 * A store that counts reads in flight and per hash, answers each read after
 * a delay that falls with the index (so later reads finish first), and lets
 * `fail` replace the answer for one hash.
 */
function countingStore(
  inner: InstitutionEvidencePayloadReader,
  hashes: readonly string[],
  fail?: { hash: string; answer: () => Promise<EvidencePayloadReadResult> },
) {
  const perHash = new Map<string, number>();
  const state = { inFlight: 0, maxInFlight: 0, total: 0 };
  const reader: InstitutionEvidencePayloadReader = {
    readImmutable: async (key) => {
      state.inFlight++;
      state.total++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      perHash.set(key.segmentHash, (perHash.get(key.segmentHash) ?? 0) + 1);
      try {
        const index = hashes.indexOf(key.segmentHash);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 8 - (index % 8))));
        if (fail !== undefined && key.segmentHash === fail.hash) return await fail.answer();
        return await inner.readImmutable(key);
      } finally {
        state.inFlight--;
      }
    },
  };
  return { reader, perHash, state };
}

/** The same reads one at a time: the reference a parallel page must equal. */
function serialStore(inner: InstitutionEvidencePayloadReader): InstitutionEvidencePayloadReader {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    readImmutable: (key) => {
      const next = chain.then(() => inner.readImmutable(key));
      chain = next.catch(() => undefined);
      return next;
    },
  };
}

const sourceOf = (hashes: string[]): ReplaySource => ({
  readSource: async () => ({
    status: "found",
    documentId: DOCUMENT,
    withheld: false,
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    head: { segmentHash: hashes.at(-1) as string, segmentCount: hashes.length },
    segmentHashes: [...hashes],
  }),
  readCheckpoints: async () => ({ status: "found", texts: new Map() }),
});
const resolutions: ReplayResolutionReader = {
  readResolutions: async () => ({ status: "found", marks: [] }),
};
const restores = (hash: string | null): ReplayRestoreReader => ({
  readRestores: async () => ({
    status: "found",
    marks: hash === null ? [] : [{ segmentHash: hash, revision: 7, restoredFromRevision: 3 }],
  }),
});
const sessions = (hashes: string[]): ReplaySessionReader => ({
  readSessions: async () => ({
    status: "found",
    segments: hashes.map((segmentHash) => ({
      segmentHash,
      sessionId: "session-1",
      late: false,
      acceptedAt: "2026-10-14T10:00:00.000Z",
    })),
  }),
});
const authors = (hashes: string[]): ReplayAuthorReader => ({
  readAuthors: async () => ({
    status: "found",
    segments: hashes.map((segmentHash, index) => ({
      segmentHash,
      sessionId: "session-1",
      acceptedAt: "2026-10-14T10:00:00.000Z",
      authorId: `author-${index % 3}`,
      givenName: "Lorem",
      familyName: `Ipsum ${index % 3}`,
    })),
  }),
});
const suggestions: ReplaySuggestionReader = {
  readSuggestions: async () => ({ status: "found", events: [] }),
};

function read(
  record: BuiltRecord,
  payloads: InstitutionEvidencePayloadReader,
  from = 0,
  restoreHash: string | null = null,
): Promise<ReplayReadResult> {
  const pin: ReplayHead | null =
    from === 0
      ? null
      : { segmentHash: record.hashes.at(-1) as string, segmentCount: record.hashes.length };
  return readReplayPage(
    {
      source: sourceOf(record.hashes),
      payloads,
      resolutions,
      sessions: sessions(record.hashes),
      suggestions,
      restores: restores(restoreHash),
      stepsNotReceived: {
        readStepsNotReceived: async () => ({ status: "found", marks: [] }),
      },
      deviceOffsets: { readDeviceOffsets: async () => ({ status: "found", marks: [] }) },
    },
    DOCUMENT,
    from,
    pin,
  );
}

function readWithAuthors(
  record: BuiltRecord,
  payloads: InstitutionEvidencePayloadReader,
  from: number,
  authorReader: ReplayAuthorReader = authors(record.hashes),
): Promise<ReplayReadResult> {
  return readReplayAuthorsPage(
    {
      source: sourceOf(record.hashes),
      payloads,
      resolutions,
      authors: authorReader,
      suggestions,
      restores: restores(null),
    },
    DOCUMENT,
    from,
    from === 0
      ? null
      : { segmentHash: record.hashes.at(-1) as string, segmentCount: record.hashes.length },
  );
}

beforeEach(() => {
  verify.mockClear();
});

describe("readReplayPage with bounded parallel payload reads (ARH-R2)", () => {
  it("gives a page byte-equal to the serial one, in chain order, on every page", async () => {
    const record = await buildRecord(MAX_REPLAY_PAGE_SEGMENTS + 9, 5);
    const store = await storeOf(record);
    for (const from of [0, 1, MAX_REPLAY_PAGE_SEGMENTS]) {
      const parallel = await read(
        record,
        countingStore(store, record.hashes).reader,
        from,
        record.hashes[5] as string,
      );
      const serial = await read(record, serialStore(store), from, record.hashes[5] as string);
      expect(parallel.status).toBe("ok");
      expect(parallel).toStrictEqual(serial);
    }
    const first = await read(record, store, 0, record.hashes[5] as string);
    const body =
      first.status === "ok"
        ? (JSON.parse(first.body) as { segments: string[]; restores: object })
        : null;
    expect(body?.segments).toStrictEqual(record.payloads.slice(0, MAX_REPLAY_PAGE_SEGMENTS));
    expect(Object.keys(body?.restores ?? {})).toStrictEqual([record.hashes[5]]);
  });

  it("never has more than the limit of reads in flight, and does use the limit", async () => {
    expect(REPLAY_PAYLOAD_READ_LIMIT).toBe(4);
    const record = await buildRecord(40);
    const store = await storeOf(record);
    for (const from of [0, 17]) {
      const counting = countingStore(store, record.hashes);
      expect((await read(record, counting.reader, from)).status).toBe("ok");
      expect(counting.state.maxInFlight).toBe(REPLAY_PAYLOAD_READ_LIMIT);
      expect(counting.state.inFlight).toBe(0);
    }
  });

  it("reads and verifies each segment once, and the segment before a later page once", async () => {
    const record = await buildRecord(12);
    const store = await storeOf(record);
    const counting = countingStore(store, record.hashes);
    expect((await read(record, counting.reader, 3)).status).toBe("ok");
    expect([...counting.perHash.values()].every((n) => n === 1)).toBe(true);
    expect(new Set(counting.perHash.keys())).toStrictEqual(new Set(record.hashes.slice(2)));
    expect(verify).toHaveBeenCalledTimes(record.hashes.length - 2);
  });

  it("reads nothing past the last segment a page can hold", async () => {
    const record = await buildRecord(MAX_REPLAY_PAGE_SEGMENTS + 6);
    const counting = countingStore(await storeOf(record), record.hashes);
    expect((await read(record, counting.reader)).status).toBe("ok");
    expect(counting.state.total).toBe(MAX_REPLAY_PAGE_SEGMENTS);
  });

  it("fails the whole page with the code of the first failing segment, never a partial page", async () => {
    const record = await buildRecord(16);
    const store = await storeOf(record);
    const middle = record.hashes[7] as string;
    const cases: [() => Promise<EvidencePayloadReadResult>, string][] = [
      [async () => ({ status: "not_found" }), "payload_missing"],
      [
        async () => {
          throw new Error("storage detail");
        },
        "payload_unavailable",
      ],
      [
        async () => ({
          status: "found",
          bytes: new TextEncoder().encode(`${record.payloads[7]} `),
        }),
        "invalid_segment",
      ],
      [
        async () => ({ status: "found", bytes: new TextEncoder().encode(record.payloads[8]) }),
        "segment_mismatch",
      ],
    ];
    for (const [answer, reason] of cases) {
      const counting = countingStore(store, record.hashes, { hash: middle, answer });
      const serial = await read(
        record,
        serialStore(countingStore(store, record.hashes, { hash: middle, answer }).reader),
      );
      const parallel = await read(record, counting.reader);
      expect(parallel).toStrictEqual({ status: "unavailable", reason });
      expect(parallel).toStrictEqual(serial);
      // Reads already started may finish, but never more than the limit past the failure.
      expect(counting.state.total).toBeLessThanOrEqual(8 + REPLAY_PAYLOAD_READ_LIMIT);
    }
  });

  it("keeps the first failure in chain order when a later read fails sooner", async () => {
    const record = await buildRecord(10);
    const store = await storeOf(record);
    const early = record.hashes[2] as string;
    const late = record.hashes[4] as string;
    const reader: InstitutionEvidencePayloadReader = {
      readImmutable: async (key) => {
        if (key.segmentHash === early) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: "not_found" };
        }
        if (key.segmentHash === late) throw new Error("storage detail");
        return store.readImmutable(key);
      },
    };
    expect(await read(record, reader)).toStrictEqual({
      status: "unavailable",
      reason: "payload_missing",
    });
  });
});

describe("readReplayAuthorsPage reads its payloads as the replay without authors does", () => {
  it("keeps to the same limit, reads each segment once and the authors once per page", async () => {
    const record = await buildRecord(40);
    const store = await storeOf(record);
    for (const from of [0, 17]) {
      const plain = countingStore(store, record.hashes);
      expect((await read(record, plain.reader, from)).status).toBe("ok");
      const counting = countingStore(store, record.hashes);
      const { readAuthors } = authors(record.hashes);
      const counted = vi.fn(readAuthors);
      const page = await readWithAuthors(record, counting.reader, from, { readAuthors: counted });
      expect(page.status).toBe("ok");
      expect(counting.state.maxInFlight).toBe(REPLAY_PAYLOAD_READ_LIMIT);
      expect(counting.state.inFlight).toBe(0);
      expect(counting.perHash).toStrictEqual(plain.perHash);
      expect(counted).toHaveBeenCalledTimes(1);
    }
  });

  it("gives a page byte-equal to the serial one", async () => {
    const record = await buildRecord(MAX_REPLAY_PAGE_SEGMENTS + 9);
    const store = await storeOf(record);
    for (const from of [0, MAX_REPLAY_PAGE_SEGMENTS]) {
      const parallel = await readWithAuthors(
        record,
        countingStore(store, record.hashes).reader,
        from,
      );
      expect(parallel.status).toBe("ok");
      expect(parallel).toStrictEqual(await readWithAuthors(record, serialStore(store), from));
    }
  });
});
