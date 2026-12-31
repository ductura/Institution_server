// DAN-818: port of Ductus src/application/evidence/replay-reader.test.ts at
// 333e163, the same assertions; only the imports change (attack plan #136 C).
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type {
  ReplayAuthorsResult,
  ReplaySegmentAuthor,
  ReplayCheckpointsResult,
  ReplayHead as EvidenceChainHeadV2,
  ReplayResolutionReader,
  ReplayResolutionsResult,
  ReplayRestoreReader,
  ReplayRestoresResult,
  ReplaySegmentSession,
  ReplaySessionReader,
  ReplaySessionsResult,
  ReplaySource,
  ReplaySourceResult,
  ReplayDeviceOffsetReader,
  ReplayDeviceOffsetsResult,
  ReplayStepsNotReceivedReader,
  ReplayStepsNotReceivedResult,
  ReplaySuggestionEvent,
  ReplaySuggestionReader,
  ReplaySuggestionsResult,
} from "../database/index.ts";
import {
  canonicalEvidenceSegmentV2,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V3_SHA256,
  canonicalizeJcs,
  sha256WebCrypto,
} from "../domain/index.ts";
import {
  type EvidencePayloadReadResult,
  InMemoryEvidencePayloadStore,
  type InstitutionEvidencePayloadReader,
} from "../external/storage/index.ts";

import {
  MAX_REPLAY_CHECKPOINT_BYTES,
  MAX_REPLAY_PAGE_SEGMENTS,
  isReplayDocumentId,
  readReplayPage,
  type ReplayPage,
  restoreShaped,
  sessionsOf,
} from "./replay.ts";
import { readReplayAuthorsPage, type ReplayAuthorsPage } from "./replay-authors.ts";

// Synthetic only: invented ids, people (Ana, Vesna) and Lorem ipsum.
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-ana-z1";
const DOCUMENT = "doc-ana-z1";
const CHECKPOINT_TEXT =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-0000000000aa","type":"paragraph"}],"schemaVersion":1}';

type Stored = { payloads: string[]; hashes: string[] };
const docHash = (n: number) => n.toString(16).padStart(64, "0");
/** REPRO-SESIJE-SRV: the acceptance minute of every built segment. */
const MINUTE = "2026-10-14T10:00:00.000Z";
/** Every built segment, in one session; a reader answers more rows than listed, as after growth. */
const STORED_SESSIONS = new Map<string, ReplaySegmentSession>();

/**
 * One segment per entry, chained. A segment starts from the document the one
 * before it ended with, unless `initial` names another hash (a break); the
 * first starts from revision 0 unless `initial` says otherwise.
 */
async function buildRecord(
  segments: { initial?: string; text?: string; source?: "editor" | "unattributed" }[],
  documentId = DOCUMENT,
): Promise<Stored> {
  const payloads: string[] = [];
  const hashes: string[] = [];
  let previousFinal = REVISION_ZERO_SHA256;
  for (const [index, segment] of segments.entries()) {
    const sequence = index + 1;
    const initial = segment.initial ?? previousFinal;
    const final = docHash(sequence);
    const canonical = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "session-ana",
      segmentId: `segment-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-20T10:00:00.000Z",
      observedEndedAt: "2026-10-20T10:00:00.000Z",
      initialDocumentHash: initial,
      finalDocumentHash: final,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        {
          sequence,
          source: segment.source ?? "editor",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: segment.text ?? "Lorem" }] },
            },
          ],
          beforeDocumentHash: initial,
          afterDocumentHash: final,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    payloads.push(canonical);
    const hash = await sha256WebCrypto(canonical);
    hashes.push(hash);
    STORED_SESSIONS.set(hash, {
      segmentHash: hash,
      sessionId: "session-1",
      acceptedAt: MINUTE,
      late: false,
    });
    previousFinal = final;
  }
  return { payloads, hashes };
}

async function storeOf(record: Stored): Promise<InMemoryEvidencePayloadStore> {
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

const headOf = (hashes: readonly string[]): EvidenceChainHeadV2 => ({
  segmentHash: hashes[hashes.length - 1] as string,
  segmentCount: hashes.length,
});

function found(hashes: string[]): ReplaySourceResult {
  return {
    status: "found",
    documentId: DOCUMENT,
    withheld: false,
    institutionId: INSTITUTION,
    evidencePackageId: PACKAGE,
    head:
      hashes.length === 0
        ? null
        : { segmentHash: hashes[hashes.length - 1] as string, segmentCount: hashes.length },
    segmentHashes: [...hashes],
  };
}

function sourceOf(
  answer: ReplaySourceResult,
  texts: Record<string, string> = {},
  checkpoints?: ReplayCheckpointsResult,
) {
  return {
    readSource: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT ? structuredClone(answer) : ({ status: "not_found" } as const),
    ),
    readCheckpoints: vi.fn(
      async (_documentId: string, hashes: readonly string[]): Promise<ReplayCheckpointsResult> =>
        checkpoints ?? {
          status: "found",
          texts: new Map(hashes.filter((h) => h in texts).map((h) => [h, texts[h] as string])),
        },
    ),
  } satisfies ReplaySource;
}

/** F4-EDI-R05-SRV (B2): a reader that answers `answer`, for DOCUMENT only. */
function resolutionsOf(answer: ReplayResolutionsResult) {
  return {
    readResolutions: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT
        ? structuredClone(answer)
        : ({ status: "found", marks: [] } as ReplayResolutionsResult),
    ),
  } satisfies ReplayResolutionReader;
}
const NONE = resolutionsOf({ status: "found", marks: [] });

/** REPRO-SESIJE-SRV: a reader that answers `answer`, or every built segment, for DOCUMENT only. */
function sessionReaderOf(answer?: ReplaySessionsResult) {
  return {
    readSessions: vi.fn(async (documentId: string) =>
      documentId !== DOCUMENT
        ? ({ status: "found", segments: [] } as ReplaySessionsResult)
        : answer === undefined
          ? ({ status: "found", segments: [...STORED_SESSIONS.values()] } as ReplaySessionsResult)
          : structuredClone(answer),
    ),
  } satisfies ReplaySessionReader;
}
const SESSIONS = sessionReaderOf();

/** SRV-PRIJEDLOG-DNEVNIK: a reader that answers `answer` for DOCUMENT only. */
function suggestionReaderOf(answer: ReplaySuggestionsResult) {
  return {
    readSuggestions: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT
        ? structuredClone(answer)
        : ({ status: "found", events: [] } as ReplaySuggestionsResult),
    ),
  } satisfies ReplaySuggestionReader;
}
const NO_SUGGESTIONS = suggestionReaderOf({ status: "found", events: [] });

/** SRV-VRACANJE-VERZIJE-DNEVNIK: a restore reader that answers `answer`, for DOCUMENT only. */
function restoresOf(answer: ReplayRestoresResult) {
  return {
    readRestores: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT
        ? structuredClone(answer)
        : ({ status: "found", marks: [] } as ReplayRestoresResult),
    ),
  } satisfies ReplayRestoreReader;
}
const NO_RESTORES = restoresOf({ status: "found", marks: [] });

/** OPORAVAK-SLANJA: a reader of the client's statements that answers `answer`, for DOCUMENT only. */
function stepsNotReceivedOf(answer: ReplayStepsNotReceivedResult) {
  return {
    readStepsNotReceived: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT
        ? structuredClone(answer)
        : ({ status: "found", marks: [] } as ReplayStepsNotReceivedResult),
    ),
  } satisfies ReplayStepsNotReceivedReader;
}
const NONE_STATED = stepsNotReceivedOf({ status: "found", marks: [] });

/** R-169: a reader of the UTC offsets of the device that answers `answer`, for DOCUMENT only. */
function deviceOffsetsOf(answer: ReplayDeviceOffsetsResult) {
  return {
    readDeviceOffsets: vi.fn(async (documentId: string) =>
      documentId === DOCUMENT
        ? structuredClone(answer)
        : ({ status: "found", marks: [] } as ReplayDeviceOffsetsResult),
    ),
  } satisfies ReplayDeviceOffsetReader;
}
const NO_OFFSETS = deviceOffsetsOf({ status: "found", marks: [] });
/** The one session of a first page of `count` built segments. */
const oneSession = (count: number) => [
  { number: 1, firstIndex: 0, lastIndex: count - 1, startedAt: MINUTE, endedAt: MINUTE },
];

const row = (segmentHash: string, sessionId: string, acceptedAt: string): ReplaySegmentSession => ({
  segmentHash,
  sessionId,
  acceptedAt,
  late: false,
});

async function page(
  source: ReplaySource,
  payloads: InstitutionEvidencePayloadReader,
  from = 0,
  pin: EvidenceChainHeadV2 | null = null,
  resolutions: ReplayResolutionReader = NONE,
  sessions: ReplaySessionReader = SESSIONS,
  suggestions: ReplaySuggestionReader = NO_SUGGESTIONS,
  restores: ReplayRestoreReader = NO_RESTORES,
  stepsNotReceived: ReplayStepsNotReceivedReader = NONE_STATED,
  deviceOffsets: ReplayDeviceOffsetReader = NO_OFFSETS,
) {
  const result = await readReplayPage(
    {
      source,
      payloads,
      resolutions,
      sessions,
      suggestions,
      restores,
      stepsNotReceived,
      deviceOffsets,
    },
    DOCUMENT,
    from,
    pin,
  );
  return result.status === "ok"
    ? { ...result, page: JSON.parse(result.body) as ReplayPage }
    : result;
}

describe("readReplayPage (DAN-344 R3)", () => {
  it("answers as for an unknown work while the names are withheld from the caller", async () => {
    // The page holds the stored bytes, which name the work and cannot be changed.
    const record = await buildRecord([{}, {}, {}]);
    const source = sourceOf({ ...found(record.hashes), withheld: true } as ReplaySourceResult);
    expect(await page(source, await storeOf(record))).toStrictEqual({ status: "not_found" });
  });

  it("gives the exact verified bytes in chain order from revision 0, without reading a checkpoint", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const source = sourceOf(found(record.hashes));
    const result = await page(source, await storeOf(record));
    expect(result).toMatchObject({ status: "ok" });
    if (result.status !== "ok") return;
    expect(result.page).toStrictEqual({
      replayFormat: "ductus-evidence-replay-v1",
      segmentCount: 3,
      head: { segmentHash: record.hashes[2], segmentCount: 3 },
      from: 0,
      next: null,
      startDocument: REVISION_ZERO_JCS,
      segments: record.payloads,
      resumeDocuments: {},
      resolutions: {},
      restores: {},
      sessions: oneSession(3),
      suggestions: {},
      arrivals: Object.fromEntries(
        record.hashes.map((hash) => [hash, { receivedAt: MINUTE, late: false }]),
      ),
    });
    expect(source.readCheckpoints).not.toHaveBeenCalled();
    // No institution, package, receipt or reader in the page.
    expect(result.body).not.toContain(INSTITUTION);
    expect(result.body).not.toContain(PACKAGE);
  });

  it("gives the same bytes on every read of the same record, whoever the source is bound to", async () => {
    const record = await buildRecord([{}, { initial: docHash(9) }]);
    const store = await storeOf(record);
    const texts = { [docHash(9)]: "unused" };
    const first = await readReplayPage(
      {
        source: sourceOf(found(record.hashes), texts),
        payloads: store,
        resolutions: NONE,
        sessions: SESSIONS,
        suggestions: NO_SUGGESTIONS,
        restores: NO_RESTORES,
        stepsNotReceived: NONE_STATED,
        deviceOffsets: NO_OFFSETS,
      },
      DOCUMENT,
      0,
      null,
    );
    const second = await readReplayPage(
      {
        source: sourceOf(found(record.hashes), texts),
        payloads: store,
        resolutions: NONE,
        sessions: SESSIONS,
        suggestions: NO_SUGGESTIONS,
        restores: NO_RESTORES,
        stepsNotReceived: NONE_STATED,
        deviceOffsets: NO_OFFSETS,
      },
      DOCUMENT,
      0,
      null,
    );
    expect(first).toStrictEqual(second);
  });

  it("starts from the checkpoint whose text hashes to the first segment's start, and is unavailable without one", async () => {
    const start = await sha256WebCrypto(CHECKPOINT_TEXT);
    const record = await buildRecord([{ initial: start }, {}]);
    const store = await storeOf(record);
    const withText = sourceOf(found(record.hashes), { [start]: CHECKPOINT_TEXT });
    const result = await page(withText, store);
    expect(result.status === "ok" && result.page.startDocument).toBe(CHECKPOINT_TEXT);
    expect(withText.readCheckpoints).toHaveBeenCalledWith(DOCUMENT, [start]);

    expect(await page(sourceOf(found(record.hashes)), store)).toStrictEqual({
      status: "unavailable",
      reason: "start_missing",
    });
    // Text that does not hash to the hash asked for is no checkpoint.
    expect(
      await page(sourceOf(found(record.hashes), { [start]: `${CHECKPOINT_TEXT} ` }), store),
    ).toStrictEqual({
      status: "unavailable",
      reason: "start_missing",
    });
  });

  it("names the resume text of a break when a checkpoint has it, and leaves the break without one otherwise", async () => {
    const resume = await sha256WebCrypto(CHECKPOINT_TEXT);
    const record = await buildRecord([{}, { initial: resume }, { initial: docHash(77) }]);
    const store = await storeOf(record);
    const result = await page(sourceOf(found(record.hashes), { [resume]: CHECKPOINT_TEXT }), store);
    expect(result.status === "ok" && result.page.resumeDocuments).toStrictEqual({
      [resume]: CHECKPOINT_TEXT,
    });
    expect(result.status === "ok" && result.page.segments).toStrictEqual(record.payloads);

    // A break back to revision 0 needs no checkpoint.
    const toZero = await buildRecord([{}, { initial: REVISION_ZERO_SHA256 }]);
    const zero = await page(sourceOf(found(toZero.hashes)), await storeOf(toZero));
    expect(zero.status === "ok" && zero.page.resumeDocuments).toStrictEqual({
      [REVISION_ZERO_SHA256]: REVISION_ZERO_JCS,
    });
  });

  it("sees a break at the first segment of a later page, which carries no start document", async () => {
    const resume = await sha256WebCrypto(CHECKPOINT_TEXT);
    const record = await buildRecord([{}, {}, { initial: resume }, {}]);
    const result = await page(
      sourceOf(found(record.hashes), { [resume]: CHECKPOINT_TEXT }),
      await storeOf(record),
      2,
      headOf(record.hashes),
    );
    expect(result.status === "ok" && result.page).toMatchObject({
      from: 2,
      next: null,
      startDocument: null,
      segments: record.payloads.slice(2),
      resumeDocuments: { [resume]: CHECKPOINT_TEXT },
    });
  });

  it("answers an index outside the record like a document that does not exist", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    for (const from of [2, 3, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        await page(sourceOf(found(record.hashes)), store, from, headOf(record.hashes)),
      ).toStrictEqual({ status: "not_found" });
    }
    const empty = await page(sourceOf(found([])), store, 0);
    expect(empty.status === "ok" && empty.page).toMatchObject({
      segmentCount: 0,
      head: null,
      segments: [],
      next: null,
      startDocument: null,
    });
    expect(await page(sourceOf(found([])), store, 1)).toStrictEqual({ status: "not_found" });
    expect(
      await readReplayPage(
        {
          source: sourceOf(found(record.hashes)),
          payloads: store,
          resolutions: NONE,
          sessions: SESSIONS,
          suggestions: NO_SUGGESTIONS,
          restores: NO_RESTORES,
          stepsNotReceived: NONE_STATED,
          deviceOffsets: NO_OFFSETS,
        },
        " doc",
        0,
        null,
      ),
    ).toStrictEqual({
      status: "not_found",
    });
  });

  it("joins pages into the whole chain, without a gap or a repeated segment, at the segment limit", async () => {
    const record = await buildRecord(
      Array.from({ length: MAX_REPLAY_PAGE_SEGMENTS + 3 }, () => ({})),
    );
    const store = await storeOf(record);
    const joined: string[] = [];
    let from: number | null = 0;
    let pin: EvidenceChainHeadV2 | null = null;
    let pages = 0;
    while (from !== null) {
      const result = await page(sourceOf(found(record.hashes)), store, from, pin);
      if (result.status !== "ok") throw new Error(result.status);
      joined.push(...result.page.segments);
      from = result.page.next;
      pin = result.page.head;
      pages++;
    }
    expect(pages).toBe(2);
    expect(joined).toStrictEqual(record.payloads);
  });

  it("stops a page before 8 MiB of segment bytes, always with at least one segment", async () => {
    const large = "Lorem ipsum ".repeat(170_000); // about 2 MB per segment
    const record = await buildRecord([
      { text: large },
      { text: large },
      { text: large },
      { text: large },
      { text: large },
    ]);
    const store = await storeOf(record);
    const first = await page(sourceOf(found(record.hashes)), store, 0);
    expect(first.status === "ok" && first.page.next).toBe(4);
    const last = await page(sourceOf(found(record.hashes)), store, 4, headOf(record.hashes));
    expect(last.status === "ok" && last.page).toMatchObject({
      next: null,
      segments: [record.payloads[4]],
    });
  });

  it("counts 2 MiB for every checkpoint text a page asks for, and takes no longer text", async () => {
    const breaks = Array.from({ length: 6 }, (_, i) => ({ initial: docHash(100 + i) }));
    const record = await buildRecord([{}, ...breaks]);
    const store = await storeOf(record);
    const source = sourceOf(found(record.hashes));
    const first = await page(source, store, 0);
    // Three resumes are 6 MiB; a fourth would pass 8 MiB, so the page ends before it.
    expect(first.status === "ok" && first.page.next).toBe(4);
    expect(source.readCheckpoints.mock.calls[0]?.[1]).toHaveLength(3);
    // A later page that starts at a break counts its resume too, and still holds a segment.
    const later = await page(sourceOf(found(record.hashes)), store, 4, headOf(record.hashes));
    expect(later.status === "ok" && later.page).toMatchObject({
      from: 4,
      next: null,
      segments: record.payloads.slice(4),
    });

    const long = "x".repeat(MAX_REPLAY_CHECKPOINT_BYTES + 1);
    const resume = await sha256WebCrypto(long);
    const withLong = await buildRecord([{}, { initial: resume }]);
    const result = await page(
      sourceOf(found(withLong.hashes), { [resume]: long }),
      await storeOf(withLong),
    );
    expect(result.status === "ok" && result.page.resumeDocuments).toStrictEqual({});
  });

  it("is unavailable, never a partial page, when stored bytes are not the listed record", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const other = await buildRecord([{}, {}, {}], "doc-other");
    const store = await storeOf(record);
    const cases: [string, ReplaySourceResult, InstitutionEvidencePayloadReader][] = [
      [
        "a listing out of chain order",
        found([record.hashes[1], record.hashes[0], record.hashes[2]] as string[]),
        store,
      ],
      ["segments of another document", found(other.hashes), await storeOf(other)],
      [
        "a missing segment",
        found(record.hashes),
        await storeOf({ payloads: record.payloads.slice(0, 2), hashes: record.hashes.slice(0, 2) }),
      ],
    ];
    for (const [, answer, payloads] of cases) {
      expect((await page(sourceOf(answer), payloads)).status).toBe("unavailable");
    }
    const wrongBytes: InstitutionEvidencePayloadReader = {
      readImmutable: async ({ segmentHash }): Promise<EvidencePayloadReadResult> => ({
        status: "found",
        bytes: new TextEncoder().encode(
          record.payloads[
            segmentHash === record.hashes[1] ? 0 : record.hashes.indexOf(segmentHash)
          ],
        ),
      }),
    };
    expect(await page(sourceOf(found(record.hashes)), wrongBytes)).toStrictEqual({
      status: "unavailable",
      reason: "segment_mismatch",
    });
    const notCanonical: InstitutionEvidencePayloadReader = {
      readImmutable: async () => ({
        status: "found",
        bytes: new TextEncoder().encode(`${record.payloads[0]} `),
      }),
    };
    expect(await page(sourceOf(found(record.hashes)), notCanonical)).toStrictEqual({
      status: "unavailable",
      reason: "invalid_segment",
    });
    const failing: InstitutionEvidencePayloadReader = {
      readImmutable: async () => {
        throw new Error("storage detail");
      },
    };
    expect(await page(sourceOf(found(record.hashes)), failing)).toStrictEqual({
      status: "unavailable",
      reason: "payload_unavailable",
    });
  });

  it("passes the source's refusals through and turns a failing adapter into unavailable", async () => {
    const start = await sha256WebCrypto(CHECKPOINT_TEXT);
    const record = await buildRecord([{ initial: start }]);
    const store = await storeOf(record);
    expect(await page(sourceOf({ status: "not_found" }), store)).toStrictEqual({
      status: "not_found",
    });
    expect(await page(sourceOf({ status: "unauthenticated" }), store)).toStrictEqual({
      status: "unauthenticated",
    });
    expect(await page(sourceOf({ status: "unavailable", reason: "x" }), store)).toStrictEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
    expect(
      await page(sourceOf(found(record.hashes), {}, { status: "unauthenticated" }), store),
    ).toStrictEqual({
      status: "unauthenticated",
    });
    expect(
      await page(sourceOf(found(record.hashes), {}, { status: "unavailable", reason: "x" }), store),
    ).toStrictEqual({
      status: "unavailable",
      reason: "checkpoints_unavailable",
    });
    const throwing = {
      ...sourceOf(found(record.hashes)),
      readSource: async () => {
        throw new Error("db detail");
      },
    };
    expect(await page(throwing, store)).toStrictEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
  });
});

/** A source whose listing changes between reads: answer `n` for the n-th read, the last one after that. */
function changingSource(answers: ReplaySourceResult[], texts: Record<string, string> = {}) {
  const base = sourceOf(answers[0] as ReplaySourceResult, texts);
  let reads = 0;
  return {
    ...base,
    readSource: vi.fn(async () =>
      structuredClone(answers[Math.min(reads++, answers.length - 1)] as ReplaySourceResult),
    ),
  } satisfies ReplaySource;
}

describe("readReplayPage pinned to the head of the first page (DAN-537)", () => {
  it("serves the same later page whether the record is unchanged or has grown past the head", async () => {
    const record = await buildRecord([{}, {}, {}, {}, {}]);
    const store = await storeOf(record);
    const pin = headOf(record.hashes.slice(0, 3));
    const atPin = await page(sourceOf(found(record.hashes.slice(0, 3))), store, 1, pin);
    const grown = await page(sourceOf(found(record.hashes)), store, 1, pin);
    expect(atPin.status).toBe("ok");
    expect(grown).toStrictEqual(atPin);
    expect(grown.status === "ok" && grown.page).toMatchObject({
      segmentCount: 3,
      head: pin,
      from: 1,
      next: null,
      segments: record.payloads.slice(1, 3),
    });
    // At the head's end there is no later page, however long the record has grown.
    expect(await page(sourceOf(found(record.hashes)), store, 3, pin)).toStrictEqual({
      status: "not_found",
    });
  });

  it("answers record_changed, never a page, when the record no longer holds the head", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const other = await buildRecord([{}, {}, {}], "doc-other");
    const store = await storeOf(record);
    const head = headOf(record.hashes);
    const cases: [string, string[], EvidenceChainHeadV2][] = [
      ["cut below the head", record.hashes.slice(0, 2), head],
      ["empty", [], head],
      [
        "another segment at the head's place",
        [...record.hashes.slice(0, 2), other.hashes[2] as string],
        head,
      ],
      ["a head past the end", record.hashes, { segmentHash: head.segmentHash, segmentCount: 4 }],
      [
        "a head hash at another place",
        record.hashes,
        { segmentHash: record.hashes[2] as string, segmentCount: 2 },
      ],
    ];
    for (const [name, listing, pin] of cases) {
      const source = sourceOf(found(listing));
      expect([name, await page(source, store, 1, pin)]).toStrictEqual([
        name,
        { status: "record_changed" },
      ]);
      // Decided from the listing alone: no stored segment and no checkpoint is read for it.
      expect(source.readCheckpoints).not.toHaveBeenCalled();
    }
  });

  it("decides access before the head, so a reader who may not see the document learns nothing of it", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const wrong = { segmentHash: docHash(9), segmentCount: 9 };
    expect(await page(sourceOf({ status: "not_found" }), store, 1, wrong)).toStrictEqual({
      status: "not_found",
    });
    expect(await page(sourceOf({ status: "unauthenticated" }), store, 1, wrong)).toStrictEqual({
      status: "unauthenticated",
    });
    // Access revoked between pages: the later page is not_found, as for any document the reader may not see.
    const revoked = changingSource([{ status: "not_found" }]);
    expect(await page(revoked, store, 1, headOf(record.hashes))).toStrictEqual({
      status: "not_found",
    });
  });

  it("takes the head only with a later page and a later page only with a head", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const source = sourceOf(found(record.hashes));
    expect(await page(source, store, 1, null)).toStrictEqual({ status: "not_found" });
    expect(await page(source, store, 0, headOf(record.hashes))).toStrictEqual({
      status: "not_found",
    });
    expect(source.readSource).not.toHaveBeenCalled();
  });

  it("serves a page exactly when the listing holds the head, and then only the pinned prefix", async () => {
    const record = await buildRecord([{}, {}, {}, {}, {}, {}]);
    const store = await storeOf(record);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 1, max: 7 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        async (listed, count, hashAt, from) => {
          const pin = { segmentHash: record.hashes[hashAt] as string, segmentCount: count };
          const result = await page(
            sourceOf(found(record.hashes.slice(0, listed))),
            store,
            from,
            pin,
          );
          const holds = count <= listed && hashAt === count - 1;
          if (!holds) {
            expect(result).toStrictEqual({ status: "record_changed" });
          } else if (from >= count) {
            expect(result).toStrictEqual({ status: "not_found" });
          } else {
            expect(result.status === "ok" && result.page).toMatchObject({
              segmentCount: count,
              head: pin,
              from,
              next: null,
              segments: record.payloads.slice(from, count),
            });
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("answers record_changed when a checkpoint goes missing because a submission cut the record mid-read", async () => {
    const resume = await sha256WebCrypto(CHECKPOINT_TEXT);
    // A break on a later page: the cut hides its resume text between the listing and the checkpoint read.
    const record = await buildRecord([{}, {}, { initial: resume }]);
    const store = await storeOf(record);
    const head = headOf(record.hashes);
    const cut = changingSource([found(record.hashes), found(record.hashes.slice(0, 1))]);
    expect(await page(cut, store, 1, head)).toStrictEqual({ status: "record_changed" });
    expect(cut.readSource).toHaveBeenCalledTimes(2);

    // The first page: the start text hidden by the cut is record_changed, not start_missing.
    const start = await sha256WebCrypto(CHECKPOINT_TEXT);
    const fromCheckpoint = await buildRecord([{ initial: start }, {}]);
    const firstCut = changingSource([found(fromCheckpoint.hashes), found([])]);
    expect(await page(firstCut, await storeOf(fromCheckpoint), 0)).toStrictEqual({
      status: "record_changed",
    });
  });

  it("keeps a missing checkpoint as before when the record still holds the head, and passes refusals of the re-read through", async () => {
    const resume = await sha256WebCrypto(CHECKPOINT_TEXT);
    const record = await buildRecord([{}, {}, { initial: resume }]);
    const store = await storeOf(record);
    const head = headOf(record.hashes);
    // Still held (even grown): a break without a resume, as without a pin.
    const intact = changingSource([found(record.hashes), found([...record.hashes, docHash(5)])]);
    const kept = await page(intact, store, 1, head);
    expect(kept.status === "ok" && kept.page).toMatchObject({
      segments: record.payloads.slice(1),
      resumeDocuments: {},
    });
    expect(intact.readSource).toHaveBeenCalledTimes(2);

    const refusals: [ReplaySourceResult, unknown][] = [
      [{ status: "not_found" }, { status: "not_found" }],
      [{ status: "unauthenticated" }, { status: "unauthenticated" }],
      [
        { status: "unavailable", reason: "x" },
        { status: "unavailable", reason: "source_unavailable" },
      ],
    ];
    for (const [again, expected] of refusals) {
      expect(
        await page(changingSource([found(record.hashes), again]), store, 1, head),
      ).toStrictEqual(expected);
    }

    // A start checkpoint missing while the record holds: start_missing, as before.
    const start = await sha256WebCrypto(CHECKPOINT_TEXT);
    const fromCheckpoint = await buildRecord([{ initial: start }]);
    expect(
      await page(sourceOf(found(fromCheckpoint.hashes)), await storeOf(fromCheckpoint), 0),
    ).toStrictEqual({
      status: "unavailable",
      reason: "start_missing",
    });
    // With every text present the listing is read once.
    const whole = sourceOf(found(record.hashes), { [resume]: CHECKPOINT_TEXT });
    expect((await page(whole, store, 1, head)).status).toBe("ok");
    expect(whole.readSource).toHaveBeenCalledTimes(1);
  });
});

// DAN-818 (self-attack on #139): the id rule replaces Ductus isDocumentId
// (src/domain/collaboration/comment.test.ts "mirrors the evidence.document id
// CHECK"), so its cases are ported here; an id that cannot exist never reaches
// the database (attack plan #136 B.11).
describe("isReplayDocumentId (DAN-818)", () => {
  it("mirrors the evidence.document id CHECK, counting code points", () => {
    expect(isReplayDocumentId("doc-student-a-1")).toBe(true);
    expect(isReplayDocumentId("d".repeat(256))).toBe(true);
    expect(isReplayDocumentId("😀".repeat(256))).toBe(true);
    for (const value of [
      "",
      " doc",
      "doc ",
      "a\tb",
      "a\u0085b",
      "a\u007fb",
      "d".repeat(257),
      "😀".repeat(257),
      7,
      null,
    ]) {
      expect(isReplayDocumentId(value), JSON.stringify(value)).toBe(false);
    }
  });

  it.each(["", "doc ", "a\tb", "a\u0085b", "d".repeat(257)])(
    "answers the id %j as not found without asking the source",
    async (documentId) => {
      const source = sourceOf(found([]));
      const payloads = { readImmutable: vi.fn() };
      expect(
        await readReplayPage(
          {
            source,
            payloads,
            resolutions: NONE,
            sessions: SESSIONS,
            suggestions: NO_SUGGESTIONS,
            restores: NO_RESTORES,
            stepsNotReceived: NONE_STATED,
            deviceOffsets: NO_OFFSETS,
          },
          documentId,
          0,
          null,
        ),
      ).toStrictEqual({
        status: "not_found",
      });
      expect(source.readSource).not.toHaveBeenCalled();
      expect(payloads.readImmutable).not.toHaveBeenCalled();
    },
  );
});

// B-12 variant A (contract confirmation c.6912344496): the server runs no
// step, but a stored segment whose removing step carries no valid
// removedSha256 is no segment, so the page is unavailable, never 200.
describe("a removing step without a valid removedSha256 (B-12, DAN-818)", () => {
  it.each([
    ["no removedSha256", {}],
    ["an uppercase removedSha256", { removedSha256: "A".repeat(64) }],
    ["a short removedSha256", { removedSha256: "a".repeat(63) }],
  ])("%s makes the page unavailable", async (_, extra) => {
    const final = docHash(1);
    const text = canonicalizeJcs({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: DOCUMENT,
      sessionId: "session-ana",
      segmentId: "segment-1",
      sequenceFrom: 1,
      sequenceTo: 1,
      observedStartedAt: "2026-10-20T10:00:00.000Z",
      observedEndedAt: "2026-10-20T10:00:00.000Z",
      initialDocumentHash: REVISION_ZERO_SHA256,
      finalDocumentHash: final,
      predecessorSegmentHash: null,
      events: [
        {
          sequence: 1,
          source: "editor",
          // A delete: from..to removes content, so BACKEND 4.1 asks for removedSha256.
          steps: [{ stepType: "replace", from: 1, to: 3, ...extra }],
          beforeDocumentHash: REVISION_ZERO_SHA256,
          afterDocumentHash: final,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    const record = { payloads: [text], hashes: [await sha256WebCrypto(text)] };
    expect(await page(sourceOf(found(record.hashes)), await storeOf(record))).toStrictEqual({
      status: "unavailable",
      reason: "invalid_segment",
    });
  });
});

// SRV-33C: a work of document v2 (or v3) starts at its own revision 0, fixed
// bytes like v1's, so its replay needs no checkpoint either.
describe("readReplayPage from revision 0 of document v2 and v3 (SRV-33C)", () => {
  it.each([
    ["v2", REVISION_ZERO_V2_SHA256, REVISION_ZERO_V2_JCS],
    ["v3", REVISION_ZERO_V3_SHA256, REVISION_ZERO_V3_JCS],
  ])(
    "gives revision 0 of %s as the start document, without reading a checkpoint",
    async (_v, hash, text) => {
      const record = await buildRecord([{ initial: hash }, {}]);
      const source = sourceOf(found(record.hashes));
      const result = await page(source, await storeOf(record));
      expect(result).toMatchObject({ status: "ok" });
      expect(result.status === "ok" && result.page.startDocument).toBe(text);
      expect(source.readCheckpoints).not.toHaveBeenCalled();
    },
  );

  it("gives revision 0 of v2 as the document a break resumes from", async () => {
    const record = await buildRecord([{}, { initial: REVISION_ZERO_V2_SHA256 }]);
    const source = sourceOf(found(record.hashes));
    const result = await page(source, await storeOf(record));
    expect(result.status === "ok" && result.page.resumeDocuments).toStrictEqual({
      [REVISION_ZERO_V2_SHA256]: REVISION_ZERO_V2_JCS,
    });
    expect(source.readCheckpoints).not.toHaveBeenCalled();
  });
});

// F4-EDI-R05-SRV (B2): the resolutions of the record on the page.
describe("readReplayPage with the resolutions of the record (F4-EDI-R05-SRV B2)", () => {
  it("names keep_local with its base for each segment on this page, and only those", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const store = await storeOf(record);
    const marks = resolutionsOf({
      status: "found",
      marks: [
        { segmentHash: record.hashes[0] as string, conflictBaseRevision: 0 },
        { segmentHash: record.hashes[2] as string, conflictBaseRevision: 1 },
        // A mark of no listed segment is never shown.
        { segmentHash: docHash(42), conflictBaseRevision: 2 },
      ],
    });
    const first = await page(sourceOf(found(record.hashes)), store, 0, null, marks);
    expect(first.status === "ok" && first.page.resolutions).toStrictEqual({
      [record.hashes[0] as string]: { kind: "keep_local", conflictBaseRevision: 0 },
      [record.hashes[2] as string]: { kind: "keep_local", conflictBaseRevision: 1 },
    });
    expect(marks.readResolutions).toHaveBeenCalledWith(DOCUMENT);

    // A later page names only its own segments.
    const later = await page(
      sourceOf(found(record.hashes)),
      store,
      1,
      headOf(record.hashes),
      marks,
    );
    expect(later.status === "ok" && later.page.resolutions).toStrictEqual({
      [record.hashes[2] as string]: { kind: "keep_local", conflictBaseRevision: 1 },
    });
    // A page pinned to an earlier head does not name a segment past it.
    const pinned = await page(
      sourceOf(found(record.hashes)),
      store,
      1,
      headOf(record.hashes.slice(0, 2)),
      marks,
    );
    expect(pinned.status === "ok" && pinned.page).toMatchObject({
      segments: record.payloads.slice(1, 2),
      resolutions: {},
    });
  });

  it("gives the same bytes for every reader bound to the same record", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const answer: ReplayResolutionsResult = {
      status: "found",
      marks: [{ segmentHash: record.hashes[1] as string, conflictBaseRevision: 0 }],
    };
    const owner = await page(sourceOf(found(record.hashes)), store, 0, null, resolutionsOf(answer));
    const teacher = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      resolutionsOf(answer),
    );
    expect(owner).toStrictEqual(teacher);
    expect(owner.status === "ok" && owner.body).toContain('"resolutions":{"');
  });

  it("does not read the resolutions when access is refused or the record is empty", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const marks = resolutionsOf({ status: "found", marks: [] });
      expect(await page(sourceOf(refused), store, 0, null, marks)).toStrictEqual(refused);
      expect(marks.readResolutions).not.toHaveBeenCalled();
    }
    const marks = resolutionsOf({ status: "found", marks: [] });
    const empty = await page(sourceOf(found([])), store, 0, null, marks);
    expect(empty.status === "ok" && empty.page.resolutions).toStrictEqual({});
    expect(marks.readResolutions).not.toHaveBeenCalled();
  });

  it("fails the whole page, never a page without its resolutions, when they cannot be read", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    expect(
      await page(
        sourceOf(found(record.hashes)),
        store,
        0,
        null,
        resolutionsOf({ status: "unauthenticated" }),
      ),
    ).toStrictEqual({ status: "unauthenticated" });
    expect(
      await page(
        sourceOf(found(record.hashes)),
        store,
        0,
        null,
        resolutionsOf({ status: "unavailable", reason: "resolutions_malformed" }),
      ),
    ).toStrictEqual({ status: "unavailable", reason: "resolutions_unavailable" });
    const throwing: ReplayResolutionReader = {
      readResolutions: vi.fn(async () => {
        throw new Error("connection lost");
      }),
    };
    expect(await page(sourceOf(found(record.hashes)), store, 0, null, throwing)).toStrictEqual({
      status: "unavailable",
      reason: "resolutions_unavailable",
    });
  });

  it("reads the resolutions after the listing", async () => {
    const record = await buildRecord([{}]);
    const order: string[] = [];
    const source = sourceOf(found(record.hashes));
    const readSource = source.readSource;
    const listed = {
      ...source,
      readSource: vi.fn(async (documentId: string) => {
        order.push("source");
        return readSource(documentId);
      }),
    } satisfies ReplaySource;
    const marks: ReplayResolutionReader = {
      readResolutions: vi.fn(async () => {
        order.push("resolutions");
        return { status: "found", marks: [] } as ReplayResolutionsResult;
      }),
    };
    expect((await page(listed, await storeOf(record), 0, null, marks)).status).toBe("ok");
    expect(order).toStrictEqual(["source", "resolutions"]);
  });
});

describe("readReplayPage with the writing sessions of the record (REPRO-SESIJE-SRV)", () => {
  it("starts a session at the first segment and wherever the client session changes", () => {
    const hashes = [docHash(1), docHash(2), docHash(3), docHash(4), docHash(5)];
    const rows = [
      // Out of order and with a row past the listing: matched by hash, never by position.
      row(docHash(3), "b", "2026-10-14T11:00:00.000Z"),
      row(docHash(1), "a", "2026-10-14T09:00:00.000Z"),
      row(docHash(2), "a", "2026-10-14T09:05:00.000Z"),
      row(docHash(4), "b", "2026-10-14T11:20:00.000Z"),
      row(docHash(5), "a", "2026-10-15T08:00:00.000Z"),
      row(docHash(6), "c", "2026-10-16T08:00:00.000Z"),
    ];
    expect(sessionsOf(hashes, rows)).toStrictEqual([
      {
        number: 1,
        firstIndex: 0,
        lastIndex: 1,
        startedAt: "2026-10-14T09:00:00.000Z",
        endedAt: "2026-10-14T09:05:00.000Z",
      },
      {
        number: 2,
        firstIndex: 2,
        lastIndex: 3,
        startedAt: "2026-10-14T11:00:00.000Z",
        endedAt: "2026-10-14T11:20:00.000Z",
      },
      // The same client session again after another is a new session.
      {
        number: 3,
        firstIndex: 4,
        lastIndex: 4,
        startedAt: "2026-10-15T08:00:00.000Z",
        endedAt: "2026-10-15T08:00:00.000Z",
      },
    ]);
    expect(sessionsOf([], rows)).toStrictEqual([]);
    expect(sessionsOf(hashes, rows.slice(1))).toBeNull();
  });

  it("names the sessions of the whole record on the first page only, the same for every reader", async () => {
    const record = await buildRecord(
      Array.from({ length: MAX_REPLAY_PAGE_SEGMENTS + 2 }, () => ({})),
    );
    const store = await storeOf(record);
    const last = record.hashes.length - 1;
    const answer: ReplaySessionsResult = {
      status: "found",
      segments: record.hashes.map((hash, index) =>
        row(
          hash,
          index < 10 ? "first" : "second",
          index < 10 ? MINUTE : "2026-10-15T07:59:00.000Z",
        ),
      ),
    };
    const first = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      sessionReaderOf(answer),
    );
    expect(first.status === "ok" && first.page.next).toBe(MAX_REPLAY_PAGE_SEGMENTS);
    expect(first.status === "ok" && first.page.sessions).toStrictEqual([
      { number: 1, firstIndex: 0, lastIndex: 9, startedAt: MINUTE, endedAt: MINUTE },
      {
        number: 2,
        firstIndex: 10,
        lastIndex: last,
        startedAt: "2026-10-15T07:59:00.000Z",
        endedAt: "2026-10-15T07:59:00.000Z",
      },
    ]);
    const again = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      sessionReaderOf(answer),
    );
    expect(again).toStrictEqual(first);
    const reader = sessionReaderOf(answer);
    const second = await page(
      sourceOf(found(record.hashes)),
      store,
      MAX_REPLAY_PAGE_SEGMENTS,
      headOf(record.hashes),
      NONE,
      reader,
    );
    expect(second.status === "ok" && second.page.sessions).toStrictEqual([]);
    // R-132: the rows are read for the arrivals of the page, never sent as sessions.
    expect(reader.readSessions).toHaveBeenCalledTimes(1);
  });

  it("names only the sessions up to the head the page is pinned to", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const listed = record.hashes.slice(0, 2);
    const answer: ReplaySessionsResult = {
      status: "found",
      segments: [
        row(listed[0] as string, "a", MINUTE),
        row(listed[1] as string, "a", MINUTE),
        row(record.hashes[2] as string, "b", MINUTE),
      ],
    };
    const result = await page(
      sourceOf(found(listed)),
      await storeOf(record),
      0,
      null,
      NONE,
      sessionReaderOf(answer),
    );
    expect(result.status === "ok" && result.page.sessions).toStrictEqual(oneSession(2));
  });

  it("does not read the sessions when access is refused or the record is empty", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const reader = sessionReaderOf();
      expect(await page(sourceOf(refused), store, 0, null, NONE, reader)).toStrictEqual(refused);
      expect(reader.readSessions).not.toHaveBeenCalled();
    }
    const reader = sessionReaderOf();
    const empty = await page(sourceOf(found([])), store, 0, null, NONE, reader);
    expect(empty.status === "ok" && empty.page.sessions).toStrictEqual([]);
    expect(reader.readSessions).not.toHaveBeenCalled();
  });

  it("fails the whole page, never a page without its sessions, when they cannot be read", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const read = (reader: ReplaySessionReader) =>
      page(sourceOf(found(record.hashes)), store, 0, null, NONE, reader);
    expect(await read(sessionReaderOf({ status: "unauthenticated" }))).toStrictEqual({
      status: "unauthenticated",
    });
    expect(
      await read(sessionReaderOf({ status: "unavailable", reason: "sessions_malformed" })),
    ).toStrictEqual({ status: "unavailable", reason: "sessions_unavailable" });
    expect(
      await read({
        readSessions: vi.fn(async () => {
          throw new Error("connection lost");
        }),
      }),
    ).toStrictEqual({ status: "unavailable", reason: "sessions_unavailable" });
    // A listed segment without a row, the record still holding the head: unavailable.
    const partial = sessionReaderOf({
      status: "found",
      segments: [row(record.hashes[0] as string, "a", MINUTE)],
    });
    expect(await read(partial)).toStrictEqual({
      status: "unavailable",
      reason: "sessions_unavailable",
    });
  });

  it("answers record_changed when a segment has no row because the record no longer holds the head", async () => {
    const record = await buildRecord([{}, {}]);
    const source = sourceOf(found(record.hashes));
    // The listing first, then a record cut below the head (a submission since).
    source.readSource
      .mockResolvedValueOnce(found(record.hashes))
      .mockResolvedValueOnce(found(record.hashes.slice(0, 1)));
    const partial = sessionReaderOf({
      status: "found",
      segments: [row(record.hashes[0] as string, "a", MINUTE)],
    });
    expect(await page(source, await storeOf(record), 0, null, NONE, partial)).toStrictEqual({
      status: "record_changed",
    });
  });

  it("reads the sessions after the listing and the resolutions", async () => {
    const record = await buildRecord([{}]);
    const order: string[] = [];
    const source = sourceOf(found(record.hashes));
    const readSource = source.readSource;
    const listed = {
      ...source,
      readSource: vi.fn(async (documentId: string) => {
        order.push("source");
        return readSource(documentId);
      }),
    } satisfies ReplaySource;
    const marks: ReplayResolutionReader = {
      readResolutions: vi.fn(async () => {
        order.push("resolutions");
        return { status: "found", marks: [] } as ReplayResolutionsResult;
      }),
    };
    const sessions: ReplaySessionReader = {
      readSessions: vi.fn(async () => {
        order.push("sessions");
        return { status: "found", segments: [...STORED_SESSIONS.values()] } as ReplaySessionsResult;
      }),
    };
    expect((await page(listed, await storeOf(record), 0, null, marks, sessions)).status).toBe("ok");
    expect(order).toStrictEqual(["source", "resolutions", "sessions"]);
  });
});

describe("readReplayPage with the arrival of each segment (R-132, R-169)", () => {
  const at = (minute: string) => `2026-10-20T${minute}:00.000Z`;
  const rowsOf = (record: { hashes: string[] }, minutes: readonly string[]) =>
    sessionReaderOf({
      status: "found",
      segments: record.hashes.map((hash, i) => ({
        ...row(hash, "a", at(minutes[i] as string)),
        late: i === 2,
      })),
    });

  it("gives every segment of the page its minute and mark, and nothing about the delay", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const result = await page(
      sourceOf(found(record.hashes)),
      await storeOf(record),
      0,
      null,
      NONE,
      rowsOf(record, ["10:00", "10:05", "10:05"]),
    );
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.page.arrivals).toStrictEqual({
      [record.hashes[0] as string]: { receivedAt: at("10:00"), late: false },
      [record.hashes[1] as string]: { receivedAt: at("10:05"), late: false },
      [record.hashes[2] as string]: { receivedAt: at("10:05"), late: true },
    });
    // Even in the same acceptance minute, only the SQL view knows which crossed the threshold.
    // The late one keeps its place in the chain and its bytes.
    expect(result.page.segments).toStrictEqual(record.payloads);
  });

  it("names each segment on exactly one page", async () => {
    const record = await buildRecord(
      Array.from({ length: MAX_REPLAY_PAGE_SEGMENTS + 2 }, () => ({})),
    );
    const store = await storeOf(record);
    const source = sourceOf(found(record.hashes));
    const first = await page(source, store);
    const second = await page(source, store, MAX_REPLAY_PAGE_SEGMENTS, headOf(record.hashes));
    if (first.status !== "ok" || second.status !== "ok") throw new Error("no page");
    const named = [...Object.keys(first.page.arrivals), ...Object.keys(second.page.arrivals)];
    expect(named).toHaveLength(record.hashes.length);
    expect(new Set(named)).toStrictEqual(new Set(record.hashes));
    expect(Object.keys(second.page.arrivals)).toHaveLength(2);
  });

  it("refuses a later page whose segment has no arrival, or that was cut since the listing", async () => {
    const record = await buildRecord(
      Array.from({ length: MAX_REPLAY_PAGE_SEGMENTS + 1 }, () => ({})),
    );
    const store = await storeOf(record);
    const partial = sessionReaderOf({
      status: "found",
      segments: record.hashes.slice(0, -1).map((hash) => row(hash, "a", MINUTE)),
    });
    const read = (source: ReplaySource) =>
      page(source, store, MAX_REPLAY_PAGE_SEGMENTS, headOf(record.hashes), NONE, partial);
    expect(await read(sourceOf(found(record.hashes)))).toStrictEqual({
      status: "unavailable",
      reason: "sessions_unavailable",
    });
    const cut = sourceOf(found(record.hashes));
    cut.readSource
      .mockResolvedValueOnce(found(record.hashes))
      .mockResolvedValueOnce(found(record.hashes.slice(0, 1)));
    expect(await read(cut)).toStrictEqual({ status: "record_changed" });
  });
});

describe("readReplayPage with the accepted teacher's suggestions (SRV-PRIJEDLOG-DNEVNIK)", () => {
  const SUGGESTION = "0e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b";
  const ANCHOR = {
    nodeId: "0f1e2d3c-4b5a-4968-8776-655443322110",
    quote: "tri trga",
    prefix: "ima ",
    suffix: ".",
    startHint: 20,
    endHint: 28,
  };
  const event = (segmentHash: string, revision: number): ReplaySuggestionEvent => ({
    segmentHash,
    suggestionId: SUGGESTION,
    authorRole: "teacher",
    anchor: ANCHOR,
    revision,
    beforeRevision: revision - 1,
  });

  it("names the event at its segment, with the version before it, the same for every reader", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const store = await storeOf(record);
    const reader = suggestionReaderOf({
      status: "found",
      events: [event(record.hashes[1] as string, 2)],
    });
    const first = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      reader,
    );
    expect(first.status === "ok" && first.page.suggestions).toStrictEqual({
      [record.hashes[1] as string]: {
        kind: "accepted_suggestion",
        suggestionId: SUGGESTION,
        authorRole: "teacher",
        anchor: ANCHOR,
        beforeRevision: 1,
      },
    });
    // The segment bytes are as stored: the event is beside the chain, never in it.
    expect(first.status === "ok" && first.page.segments).toStrictEqual(record.payloads);
    const again = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      reader,
    );
    expect(again).toStrictEqual(first);
  });

  it("names only the events of segments on this page", async () => {
    const record = await buildRecord([{}, {}, {}]);
    const store = await storeOf(record);
    const reader = suggestionReaderOf({
      status: "found",
      events: [event(record.hashes[0] as string, 1), event(record.hashes[2] as string, 3)],
    });
    const pinned = await page(
      sourceOf(found(record.hashes)),
      store,
      1,
      headOf(record.hashes.slice(0, 2)),
      NONE,
      SESSIONS,
      reader,
    );
    expect(pinned.status === "ok" && pinned.page.suggestions).toStrictEqual({});
    const tail = await page(
      sourceOf(found(record.hashes)),
      store,
      2,
      headOf(record.hashes),
      NONE,
      SESSIONS,
      reader,
    );
    expect(tail.status === "ok" && Object.keys(tail.page.suggestions)).toStrictEqual([
      record.hashes[2],
    ]);
  });

  it("does not read the events when access is refused", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const reader = suggestionReaderOf({ status: "found", events: [] });
      expect(await page(sourceOf(refused), store, 0, null, NONE, SESSIONS, reader)).toStrictEqual(
        refused,
      );
      expect(reader.readSuggestions).not.toHaveBeenCalled();
    }
  });

  it("fails the whole page, never a page without its events, when they cannot be read", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const read = (reader: ReplaySuggestionReader) =>
      page(sourceOf(found(record.hashes)), store, 0, null, NONE, SESSIONS, reader);
    expect(await read(suggestionReaderOf({ status: "unauthenticated" }))).toStrictEqual({
      status: "unauthenticated",
    });
    expect(
      await read(suggestionReaderOf({ status: "unavailable", reason: "suggestions_malformed" })),
    ).toStrictEqual({ status: "unavailable", reason: "suggestions_unavailable" });
    expect(
      await read({
        readSuggestions: vi.fn(async () => {
          throw new Error("connection lost");
        }),
      }),
    ).toStrictEqual({ status: "unavailable", reason: "suggestions_unavailable" });
  });
});

describe("readReplayPage with the restores of the record (SRV-VRACANJE-VERZIJE-DNEVNIK)", () => {
  it("names the revision and the revision restored from for each restore on this page, and only those", async () => {
    const record = await buildRecord([{}, {}, { source: "unattributed" }]);
    const store = await storeOf(record);
    const restores = restoresOf({
      status: "found",
      marks: [
        { segmentHash: record.hashes[2] as string, revision: 3, restoredFromRevision: 1 },
        // A mark of no listed segment is never shown.
        { segmentHash: docHash(43), revision: 9, restoredFromRevision: 2 },
      ],
    });
    const first = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(first.status === "ok" && first.page.restores).toStrictEqual({
      [record.hashes[2] as string]: { kind: "restore", revision: 3, restoredFromRevision: 1 },
    });
    expect(restores.readRestores).toHaveBeenCalledWith(DOCUMENT);
    // A restore is not a conflict resolution: the other marks stay as they are.
    expect(first.status === "ok" && first.page.resolutions).toStrictEqual({});

    // A later page names only its own segments, and a pinned head nothing past it.
    const later = await page(
      sourceOf(found(record.hashes)),
      store,
      2,
      headOf(record.hashes),
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(later.status === "ok" && later.page.restores).toStrictEqual({
      [record.hashes[2] as string]: { kind: "restore", revision: 3, restoredFromRevision: 1 },
    });
    const pinned = await page(
      sourceOf(found(record.hashes)),
      store,
      1,
      headOf(record.hashes.slice(0, 2)),
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(pinned.status === "ok" && pinned.page).toMatchObject({
      segments: record.payloads.slice(1, 2),
      restores: {},
    });
  });

  it("keeps the segment bytes unchanged and gives every reader the same page", async () => {
    const record = await buildRecord([{}, { source: "unattributed" }]);
    const store = await storeOf(record);
    const answer: ReplayRestoresResult = {
      status: "found",
      marks: [{ segmentHash: record.hashes[1] as string, revision: 2, restoredFromRevision: 1 }],
    };
    const owner = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restoresOf(answer),
    );
    const teacher = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restoresOf(answer),
    );
    expect(owner).toStrictEqual(teacher);
    expect(owner.status === "ok" && owner.page.segments).toStrictEqual(record.payloads);
    expect(owner.status === "ok" && owner.body).toContain(
      `"restores":{"${record.hashes[1]}":{"kind":"restore","restoredFromRevision":1,"revision":2}}`,
    );
  });

  it("never marks a segment whose last change is not a restore's, even when the record names it", async () => {
    // Review of #1655: app.revision_restore_record records the lowest later
    // revision with the restored text, which can be one typing brought back to
    // it (type a word, delete it). That typed segment is never shown as a restore.
    const record = await buildRecord([{}, {}, {}, { source: "unattributed" }]);
    const store = await storeOf(record);
    const restores = restoresOf({
      status: "found",
      marks: [
        { segmentHash: record.hashes[2] as string, revision: 3, restoredFromRevision: 1 },
        { segmentHash: record.hashes[3] as string, revision: 4, restoredFromRevision: 2 },
      ],
    });
    const result = await page(
      sourceOf(found(record.hashes)),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(result.status === "ok" && result.page.restores).toStrictEqual({
      [record.hashes[3] as string]: { kind: "restore", revision: 4, restoredFromRevision: 2 },
    });
  });

  it("takes the shape of a restore from the last change of a segment only", () => {
    const of = (...sources: string[]) =>
      restoreShaped({ events: sources.map((source) => ({ source })) });
    expect(of("unattributed")).toBe(true);
    expect(of("editor", "unattributed")).toBe(true);
    for (const other of [
      "editor",
      "paste",
      "drop",
      "cut",
      "composition",
      "keyless-input",
      "system-replacement",
    ]) {
      expect(of(other)).toBe(false);
      expect(of("unattributed", other)).toBe(false);
    }
    expect(of()).toBe(false);
  });

  it("does not read the restores when access is refused or the record is empty", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const restores = restoresOf({ status: "found", marks: [] });
      expect(
        await page(sourceOf(refused), store, 0, null, NONE, SESSIONS, NO_SUGGESTIONS, restores),
      ).toStrictEqual(refused);
      expect(restores.readRestores).not.toHaveBeenCalled();
    }
    const restores = restoresOf({ status: "found", marks: [] });
    const empty = await page(
      sourceOf(found([])),
      store,
      0,
      null,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(empty.status === "ok" && empty.page.restores).toStrictEqual({});
    expect(restores.readRestores).not.toHaveBeenCalled();
  });

  it("fails the whole page, never a page without its restores, when they cannot be read", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const at = (restores: ReplayRestoreReader) =>
      page(
        sourceOf(found(record.hashes)),
        store,
        0,
        null,
        NONE,
        SESSIONS,
        NO_SUGGESTIONS,
        restores,
      );
    expect(await at(restoresOf({ status: "unauthenticated" }))).toStrictEqual({
      status: "unauthenticated",
    });
    expect(
      await at(restoresOf({ status: "unavailable", reason: "restores_malformed" })),
    ).toStrictEqual({ status: "unavailable", reason: "restores_unavailable" });
    const throwing: ReplayRestoreReader = {
      readRestores: vi.fn(async () => {
        throw new Error("connection lost");
      }),
    };
    expect(await at(throwing)).toStrictEqual({
      status: "unavailable",
      reason: "restores_unavailable",
    });
  });

  it("reads the restores after the listing and the resolutions", async () => {
    const record = await buildRecord([{}]);
    const order: string[] = [];
    const source = sourceOf(found(record.hashes));
    const readSource = source.readSource;
    const listed = {
      ...source,
      readSource: vi.fn(async (documentId: string) => {
        order.push("source");
        return readSource(documentId);
      }),
    } satisfies ReplaySource;
    const marks: ReplayResolutionReader = {
      readResolutions: vi.fn(async () => {
        order.push("resolutions");
        return { status: "found", marks: [] } as ReplayResolutionsResult;
      }),
    };
    const restores: ReplayRestoreReader = {
      readRestores: vi.fn(async () => {
        order.push("restores");
        return { status: "found", marks: [] } as ReplayRestoresResult;
      }),
    };
    const result = await page(
      listed,
      await storeOf(record),
      0,
      null,
      marks,
      SESSIONS,
      NO_SUGGESTIONS,
      restores,
    );
    expect(result.status).toBe("ok");
    expect(order).toStrictEqual(["source", "resolutions", "restores"]);
  });
});

/** IP-13: the people of a shared record; `luka` and `namesake` have the same name. */
const PEOPLE = {
  ana: ["aaaaaaaa-0000-4000-8000-000000000001", "Ana", "Žagar"],
  iva: ["aaaaaaaa-0000-4000-8000-000000000002", "Iva", "Čop"],
  luka: ["aaaaaaaa-0000-4000-8000-000000000003", "Luka", "Babić"],
  namesake: ["aaaaaaaa-0000-4000-8000-000000000004", "Luka", "Babić"],
} as const;
type Sent = [who: keyof typeof PEOPLE, sessionId: string, acceptedAt?: string];

const authorRows = (hashes: readonly string[], sent: readonly Sent[]): ReplaySegmentAuthor[] =>
  sent.map(([who, sessionId, acceptedAt = MINUTE], index) => {
    const [authorId, givenName, familyName] = PEOPLE[who];
    const segmentHash = hashes[index] as string;
    return { segmentHash, sessionId, acceptedAt, authorId, givenName, familyName };
  });

function authorsOf(answer: ReplayAuthorsResult) {
  return { readAuthors: vi.fn(async (_documentId: string) => structuredClone(answer)) };
}

async function authorsPage(
  source: ReplaySource,
  payloads: InstitutionEvidencePayloadReader,
  authors: ReturnType<typeof authorsOf>,
  from = 0,
  pin: EvidenceChainHeadV2 | null = null,
) {
  const shared = { resolutions: NONE, suggestions: NO_SUGGESTIONS, restores: NO_RESTORES };
  const result = await readReplayAuthorsPage(
    { source, payloads, authors, ...shared },
    DOCUMENT,
    from,
    pin,
  );
  return result.status === "ok"
    ? { ...result, page: JSON.parse(result.body) as ReplayAuthorsPage }
    : result;
}

async function shared(sent: Sent[]) {
  const record = await buildRecord(sent.map(() => ({})));
  const authors = authorsOf({ status: "found", segments: authorRows(record.hashes, sent) });
  const result = await authorsPage(sourceOf(found(record.hashes)), await storeOf(record), authors);
  if (result.status !== "ok") throw new Error(result.status);
  const nameOf = new Map(result.page.persons.map((p) => [p.person, p]));
  return { record, body: result.body, page: result.page, nameOf };
}

describe("readReplayAuthorsPage (IP-13)", () => {
  it("adds only people, authors and their sessions to the page of the replay", async () => {
    const { record, page: withAuthors } = await shared([
      ["ana", "s1"],
      ["iva", "s2"],
    ]);
    const plain = await page(sourceOf(found(record.hashes)), await storeOf(record));
    if (plain.status !== "ok") throw new Error(plain.status);
    const { replayFormat, notice, persons, authors, sessions } = withAuthors;
    const changed = ["replayFormat", "notice", "persons", "authors", "sessions"];
    const common = (whole: object) =>
      Object.fromEntries(Object.entries(whole).filter(([key]) => !changed.includes(key)));
    expect(withAuthors).not.toHaveProperty("arrivals");
    expect(plain.page.arrivals).toHaveProperty(record.hashes[0]!);
    expect({ ...common(withAuthors), arrivals: plain.page.arrivals }).toStrictEqual(
      common(plain.page),
    );
    expect(replayFormat).toBe("ductura.replay-authors.v1");
    expect(notice).toBe("not_authorship_evidence");
    expect([persons.length, authors.length, sessions.length]).toStrictEqual([2, 2, 2]);
  });

  it("puts people in alphabetical order, whoever wrote first or more often", async () => {
    const { page: result } = await shared([
      ["ana", "s1"],
      ["ana", "s1"],
      ["iva", "s2"],
      ["luka", "s3"],
    ]);
    expect(result.persons.map((p) => p.familyName)).toStrictEqual(["Babić", "Čop", "Žagar"]);
  });

  it("keeps two people of the same name two people", async () => {
    const { page: result, nameOf } = await shared([
      ["luka", "s1"],
      ["namesake", "s2"],
    ]);
    expect(nameOf.size).toBe(2);
    expect(result.persons.map((p) => p.familyName)).toStrictEqual(["Babić", "Babić"]);
    expect(result.authors[0]?.person).not.toBe(result.authors[1]?.person);
  });

  it("does not open a session for every segment while two people write in turn", async () => {
    const later = "2026-10-14T10:05:00.000Z";
    const { page: result } = await shared([
      ["ana", "s1"],
      ["iva", "s2"],
      ["ana", "s1", later],
      ["iva", "s2", later],
    ]);
    const [ana, iva] = result.authors.map((author) => author.person);
    const times = { startedAt: MINUTE, endedAt: later };
    expect(result.sessions).toStrictEqual([
      { number: 1, person: ana, firstIndex: 0, lastIndex: 2, ...times },
      { number: 2, person: iva, firstIndex: 1, lastIndex: 3, ...times },
    ]);
    expect(result.authors.map((author) => author.session)).toStrictEqual([1, 2, 1, 2]);
  });

  it("keeps two devices of one person apart and never joins two people by a session name", async () => {
    const { page: result } = await shared([
      ["ana", "same"],
      ["ana", "other"],
      ["iva", "same"],
    ]);
    const [first, second, third] = result.authors;
    expect(first?.person).toBe(second?.person);
    expect(third?.person).not.toBe(first?.person);
    expect(result.authors.map((author) => author.session)).toStrictEqual([1, 2, 3]);
  });

  it("carries no account, no session name of a device and no amount per person", async () => {
    const { body, page: result } = await shared([
      ["ana", "device-label-7"],
      ["iva", "device-label-8"],
    ]);
    expect(body).not.toContain("device-label");
    for (const [authorId] of Object.values(PEOPLE)) expect(body).not.toContain(authorId);
    for (const person of result.persons) {
      expect(Object.keys(person).sort()).toStrictEqual(["familyName", "givenName", "person"]);
    }
  });

  it("gives the same people and authors on every page, and the sessions on the first", async () => {
    const count = MAX_REPLAY_PAGE_SEGMENTS + 2;
    const record = await buildRecord(Array.from({ length: count }, () => ({})));
    const sent = record.hashes.map((_, i): Sent => (i % 2 === 0 ? ["ana", "s1"] : ["iva", "s2"]));
    const authors = authorsOf({ status: "found", segments: authorRows(record.hashes, sent) });
    const store = await storeOf(record);
    const source = sourceOf(found(record.hashes), {
      [docHash(MAX_REPLAY_PAGE_SEGMENTS)]: CHECKPOINT_TEXT,
    });
    const first = await authorsPage(source, store, authors);
    if (first.status !== "ok") throw new Error(first.status);
    expect(first.page.next).toBe(MAX_REPLAY_PAGE_SEGMENTS);
    expect(first.page.authors).toHaveLength(MAX_REPLAY_PAGE_SEGMENTS);
    const second = await authorsPage(
      source,
      store,
      authors,
      first.page.next ?? 0,
      headOf(record.hashes),
    );
    if (second.status !== "ok") throw new Error(second.status);
    expect(second.page.persons).toStrictEqual(first.page.persons);
    expect(second.page.authors).toStrictEqual(first.page.authors.slice(0, 2));
    expect(second.page.sessions).toStrictEqual([]);
  });

  it("is no page at all when a segment has no author", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const refused = { status: "unavailable", reason: "authors_unavailable" };
    const [only] = authorRows(record.hashes, [["ana", "s1"]]);
    for (const answer of [
      { status: "found", segments: [] },
      { status: "found", segments: [only as ReplaySegmentAuthor] },
      { status: "unavailable", reason: "authors_malformed" },
    ] satisfies ReplayAuthorsResult[]) {
      const source = sourceOf(found(record.hashes));
      expect(await authorsPage(source, store, authorsOf(answer))).toStrictEqual(refused);
    }
    const failing = { readAuthors: vi.fn(async () => Promise.reject(new Error("db"))) };
    expect(await authorsPage(sourceOf(found(record.hashes)), store, failing)).toStrictEqual(
      refused,
    );
  });

  it("answers as the record stands when it or the access changed between the two reads", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const none = authorsOf({ status: "found", segments: [] });
    const now = found(record.hashes);
    const cases: [ReplaySourceResult, string][] = [
      [{ status: "not_found" }, "not_found"],
      [{ status: "unauthenticated" }, "unauthenticated"],
      [{ ...now, withheld: true } as ReplaySourceResult, "not_found"],
      [found(record.hashes.slice(0, 1)), "record_changed"],
    ];
    for (const [after, status] of cases) {
      expect(await authorsPage(changingSource([now, after]), store, none)).toStrictEqual({
        status,
      });
    }
    const gone = authorsOf({ status: "unauthenticated" });
    expect(await authorsPage(sourceOf(now), store, gone)).toStrictEqual({
      status: "unauthenticated",
    });
  });

  it("reads no author when access is refused, and has no people while nothing is written", async () => {
    const store = await storeOf(await buildRecord([{}]));
    const authors = authorsOf({ status: "found", segments: [] });
    const withheld = { ...found([docHash(1)]), withheld: true } as ReplaySourceResult;
    for (const source of [{ status: "not_found" } as const, withheld]) {
      expect(await authorsPage(sourceOf(source), store, authors)).toStrictEqual({
        status: "not_found",
      });
    }
    const empty = await authorsPage(sourceOf(found([])), store, authors);
    expect(empty).toMatchObject({ page: { persons: [], authors: [], sessions: [], segments: [] } });
    expect(authors.readAuthors).not.toHaveBeenCalled();
  });
});

describe("readReplayPage with the client's statement of a segment (OPORAVAK-SLANJA)", () => {
  const statedOf = (...hashes: (string | undefined)[]) =>
    stepsNotReceivedOf({
      status: "found",
      marks: hashes.map((hash) => ({ segmentHash: hash as string, statedBy: "client" })),
    });
  const read = (
    record: Stored,
    store: InstitutionEvidencePayloadReader,
    reader: ReplayStepsNotReceivedReader,
    from = 0,
    pin: EvidenceChainHeadV2 | null = null,
  ) =>
    page(
      sourceOf(found(record.hashes)),
      store,
      from,
      pin,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      NO_RESTORES,
      reader,
    );

  it("names the segment with the statement and no other, the same for every reader", async () => {
    const record = await buildRecord([{}, { source: "unattributed" }, {}]);
    const store = await storeOf(record);
    const result = await read(record, store, statedOf(record.hashes[1]));
    expect(result.status === "ok" && result.page.stepsNotReceived).toStrictEqual({
      [record.hashes[1] as string]: { statedBy: "client" },
    });
    // The segment bytes are as stored: the statement is beside the chain, never in it.
    expect(result.status === "ok" && result.page.segments).toStrictEqual(record.payloads);
    expect(await read(record, store, statedOf(record.hashes[1]))).toStrictEqual(result);
  });

  it("has no key at all, and the same bytes as before, when no segment has the statement", async () => {
    const record = await buildRecord([{}, {}]);
    const store = await storeOf(record);
    const result = await read(record, store, statedOf());
    expect(result.status === "ok" && "stepsNotReceived" in result.page).toBe(false);
    expect(result.status === "ok" && result.body).not.toContain("stepsNotReceived");
  });

  it("names a statement only on the page of its segment", async () => {
    const count = MAX_REPLAY_PAGE_SEGMENTS + 2;
    const record = await buildRecord(Array.from({ length: count }, () => ({})));
    const store = await storeOf(record);
    const reader = statedOf(record.hashes[3], record.hashes[count - 1]);
    const first = await read(record, store, reader);
    expect(first.status === "ok" && first.page.next).toBe(MAX_REPLAY_PAGE_SEGMENTS);
    expect(first.status === "ok" && Object.keys(first.page.stepsNotReceived ?? {})).toStrictEqual([
      record.hashes[3],
    ]);
    const second = await read(
      record,
      store,
      reader,
      MAX_REPLAY_PAGE_SEGMENTS,
      headOf(record.hashes),
    );
    expect(second.status === "ok" && Object.keys(second.page.stepsNotReceived ?? {})).toStrictEqual(
      [record.hashes[count - 1]],
    );
    // A page whose own segments have none has no key, though the record has one elsewhere.
    const none = await read(
      record,
      store,
      statedOf(record.hashes[3]),
      MAX_REPLAY_PAGE_SEGMENTS,
      headOf(record.hashes),
    );
    expect(none.status === "ok" && "stepsNotReceived" in none.page).toBe(false);
  });

  it("does not read the statements when access is refused", async () => {
    const store = await storeOf(await buildRecord([{}]));
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const reader = statedOf();
      expect(
        await page(
          sourceOf(refused),
          store,
          0,
          null,
          NONE,
          SESSIONS,
          NO_SUGGESTIONS,
          NO_RESTORES,
          reader,
        ),
      ).toStrictEqual(refused);
      expect(reader.readStepsNotReceived).not.toHaveBeenCalled();
    }
  });

  it("reads the statements and the suggestions before the sessions, which alone show a record cut since", async () => {
    const record = await buildRecord([{}, { source: "unattributed" }]);
    const store = await storeOf(record);
    const kept = record.hashes.slice(0, 1);
    const suggestionOf = (segmentHash: string): ReplaySuggestionEvent => ({
      segmentHash,
      suggestionId: "0e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b",
      authorRole: "teacher",
      anchor: {
        nodeId: "0f1e2d3c-4b5a-4968-8776-655443322110",
        quote: "tri trga",
        prefix: "ima ",
        suffix: ".",
        startHint: 20,
        endHint: 28,
      },
      revision: 2,
      beforeRevision: 1,
    });
    // A submission of the first revision cuts the second segment, with its
    // statement and suggestion, right before the read number `cutAt` after the listing.
    const readWithCut = async (cutAt: number) => {
      const order: string[] = [];
      const visible = (name: string) => {
        order.push(name);
        return order.length > cutAt ? kept : record.hashes;
      };
      const source = sourceOf(found(record.hashes));
      const result = await page(
        { ...source, readSource: vi.fn(async () => found(visible("source"))) },
        store,
        0,
        null,
        NONE,
        {
          readSessions: vi.fn(async (): Promise<ReplaySessionsResult> => {
            const hashes = visible("sessions");
            return {
              status: "found",
              segments: [...STORED_SESSIONS.values()].filter((r) => hashes.includes(r.segmentHash)),
            };
          }),
        },
        {
          readSuggestions: vi.fn(async (): Promise<ReplaySuggestionsResult> => {
            const marked = record.hashes[1] as string;
            return {
              status: "found",
              events: visible("suggestions").includes(marked) ? [suggestionOf(marked)] : [],
            };
          }),
        },
        NO_RESTORES,
        {
          readStepsNotReceived: vi.fn(async (): Promise<ReplayStepsNotReceivedResult> => {
            const marked = record.hashes[1] as string;
            return {
              status: "found",
              marks: visible("statements").includes(marked)
                ? [{ segmentHash: marked, statedBy: "client" }]
                : [],
            };
          }),
        },
        {
          readDeviceOffsets: vi.fn(async (): Promise<ReplayDeviceOffsetsResult> => {
            const marked = record.hashes[1] as string;
            return {
              status: "found",
              marks: visible("offsets").includes(marked)
                ? [{ segmentHash: marked, utcOffsetMinutes: 120, statedBy: "client" }]
                : [],
            };
          }),
        },
      );
      return { order, result };
    };

    const uncut = await readWithCut(5);
    expect(uncut.order).toStrictEqual([
      "source",
      "statements",
      "offsets",
      "suggestions",
      "sessions",
    ]);
    expect(uncut.result.status === "ok" && uncut.result.page.stepsNotReceived).toStrictEqual({
      [record.hashes[1] as string]: { statedBy: "client" },
    });
    expect(
      uncut.result.status === "ok" && Object.keys(uncut.result.page.suggestions),
    ).toStrictEqual([record.hashes[1]]);
    for (const cutAt of [1, 2, 3, 4]) {
      expect((await readWithCut(cutAt)).result).toStrictEqual({ status: "record_changed" });
    }
  });

  it("fails the whole page, never a page without its statements, when they cannot be read", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    const failed = { status: "unavailable", reason: "steps_not_received_unavailable" };
    expect(
      await read(record, store, stepsNotReceivedOf({ status: "unauthenticated" })),
    ).toStrictEqual({ status: "unauthenticated" });
    expect(
      await read(
        record,
        store,
        stepsNotReceivedOf({ status: "unavailable", reason: "steps_not_received_malformed" }),
      ),
    ).toStrictEqual(failed);
    expect(
      await read(record, store, {
        readStepsNotReceived: vi.fn(async () => {
          throw new Error("connection lost");
        }),
      }),
    ).toStrictEqual(failed);
  });
});

describe("readReplayPage with the UTC offset of the device (R-169)", () => {
  const offsetsOf = (...marks: [string | undefined, number][]) =>
    deviceOffsetsOf({
      status: "found",
      marks: marks.map(([hash, utcOffsetMinutes]) => ({
        segmentHash: hash as string,
        utcOffsetMinutes,
        statedBy: "client",
      })),
    });
  const read = (
    record: Stored,
    store: InstitutionEvidencePayloadReader,
    reader: ReplayDeviceOffsetReader,
    from = 0,
    pin: EvidenceChainHeadV2 | null = null,
    source: ReplaySource = sourceOf(found(record.hashes)),
  ) =>
    page(
      source,
      store,
      from,
      pin,
      NONE,
      SESSIONS,
      NO_SUGGESTIONS,
      NO_RESTORES,
      NONE_STATED,
      reader,
    );

  it("labels the segments that have one, zero included, and never orders the record by it", async () => {
    const record = await buildRecord([{}, {}, {}, {}]);
    const store = await storeOf(record);
    // The later the segment, the earlier its device clock stands; the chain decides all the same.
    const reader = offsetsOf(
      [record.hashes[3], -210],
      [record.hashes[1], 0],
      [record.hashes[0], 840],
    );
    const result = await read(record, store, reader);
    expect(result.status === "ok" && result.page.deviceOffsets).toStrictEqual({
      [record.hashes[0] as string]: { utcOffsetMinutes: 840, statedBy: "client" },
      [record.hashes[1] as string]: { utcOffsetMinutes: 0, statedBy: "client" },
      [record.hashes[3] as string]: { utcOffsetMinutes: -210, statedBy: "client" },
    });
    expect(result.status === "ok" && result.page.segments).toStrictEqual(record.payloads);
    const plain = await read(record, store, offsetsOf());
    expect(plain.status === "ok" && "deviceOffsets" in plain.page).toBe(false);
    expect(plain.status === "ok" && plain.body).not.toContain("deviceOffsets");
    expect(plain.status === "ok" && plain.page.sessions).toStrictEqual(
      result.status === "ok" && result.page.sessions,
    );
  });

  it("names an offset only on the page of its segment", async () => {
    const count = MAX_REPLAY_PAGE_SEGMENTS + 2;
    const record = await buildRecord(Array.from({ length: count }, () => ({})));
    const store = await storeOf(record);
    const reader = offsetsOf([record.hashes[3], 60], [record.hashes[count - 1], 120]);
    const first = await read(record, store, reader);
    expect(first.status === "ok" && Object.keys(first.page.deviceOffsets ?? {})).toStrictEqual([
      record.hashes[3],
    ]);
    const second = await read(
      record,
      store,
      reader,
      MAX_REPLAY_PAGE_SEGMENTS,
      headOf(record.hashes),
    );
    expect(second.status === "ok" && Object.keys(second.page.deviceOffsets ?? {})).toStrictEqual([
      record.hashes[count - 1],
    ]);
  });

  it("does not read the offsets when access is refused", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    for (const refused of [{ status: "not_found" }, { status: "unauthenticated" }] as const) {
      const reader = offsetsOf();
      expect(await read(record, store, reader, 0, null, sourceOf(refused))).toStrictEqual(refused);
      expect(reader.readDeviceOffsets).not.toHaveBeenCalled();
    }
  });

  it("fails the whole page, never a page without its offsets, when they cannot be read", async () => {
    const record = await buildRecord([{}]);
    const store = await storeOf(record);
    const failed = { status: "unavailable", reason: "device_offsets_unavailable" };
    expect(await read(record, store, deviceOffsetsOf({ status: "unauthenticated" }))).toStrictEqual(
      { status: "unauthenticated" },
    );
    expect(
      await read(
        record,
        store,
        deviceOffsetsOf({ status: "unavailable", reason: "device_offsets_malformed" }),
      ),
    ).toStrictEqual(failed);
    expect(
      await read(record, store, {
        readDeviceOffsets: vi.fn(async () => {
          throw new Error("connection lost");
        }),
      }),
    ).toStrictEqual(failed);
  });
});
