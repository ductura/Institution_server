// IP-17: a work checked in parts gets the answer of a single pass, wherever
// the parts are cut and wherever its breaks are. Every expected break is
// written here by hand (step, segment, code), not taken from the code under
// test. Invented data only: eight invented texts and an ephemeral key.
import { generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { SERVER_CHAIN_REPLAYERS } from "../../../scripts/evidence-verify/index.ts";
import {
  canonicalEvidenceSegment,
  digestEvidenceReceiptPayloadV2,
  sha256WebCrypto,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceChainHeadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type EvidenceSegment,
  type JcsJsonValue,
} from "../../../server/domain/index.ts";
import {
  verifyEvidenceChainInParts,
  verifyEvidenceChainSource,
  type ChainPartsSource,
  type ChainRead,
} from "../../../server/evidence/chain-verify/index.ts";
import { buildV4Work } from "../../../test-support/v4-work/index.ts";

const TEXTS = ["Izmisljeni ", "rad ", "od ", "osam ", "odsjecaka ", "za ", "ovu ", "provjeru."];
const COUNT = TEXTS.length;
// Random version 4 UUIDs drawn for this test; they name no institution and no person.
const DOMAIN = "0c6f7a52-91de-4b3a-8f27-5d1e9b60c4a8";
const PRINCIPAL = "e83b1d4f-27c9-4a65-b0f1-6a9c2e7d5038";
const PACKAGE = "paket-izmisljeni-dijelovi";
const KEY_ID = "dijelovi-test-key";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const KEY = {
  algorithm: "Ed25519",
  keyId: KEY_ID,
  keyVersion: "1",
  encoding: "spki-der",
  keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  evidenceDomainId: DOMAIN,
  purpose: "receipt",
  validFrom: "2026-01-01T00:00:00.000Z",
  validTo: null,
  revokedAt: null,
} as EvidenceDomainKey;

type Receipt = {
  payload: EvidenceReceiptPayloadV2;
  payloadDigestSha256: string;
  signature: Record<string, string>;
};

async function signedReceipt(payload: EvidenceReceiptPayloadV2): Promise<Receipt> {
  const digest = await digestEvidenceReceiptPayloadV2(payload);
  return {
    payload,
    payloadDigestSha256: digest.sha256,
    signature: {
      algorithm: "Ed25519",
      keyId: KEY_ID,
      keyVersion: "1",
      signatureEncoding: "raw",
      signatureBase64Url: sign(null, digest.signingInput, privateKey).toString("base64url"),
    },
  };
}

async function receiptsFor(segments: readonly Uint8Array[]): Promise<Receipt[]> {
  const receipts: Receipt[] = [];
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const segment = verified.segment;
    const previous = receipts.at(-1)?.payload;
    receipts.push(
      await signedReceipt({
        receiptSchema: "ductus-evidence-receipt-v2",
        receiptId: `dijelovi-potvrda-${index + 1}`,
        evidenceDomainId: DOMAIN,
        evidencePackageId: PACKAGE,
        documentId: segment.documentId,
        revision: index + 1,
        clientTransactionId: `dijelovi-tx-${index + 1}`,
        principalId: PRINCIPAL,
        sessionId: segment.sessionId,
        segmentId: segment.segmentId,
        segmentHash: verified.sha256,
        predecessorSegmentHash: previous?.segmentHash ?? null,
        previousReceiptId: previous?.receiptId ?? null,
        evidenceSchema: segment.evidenceSchema,
        evidenceProfileId: segment.evidenceProfileId,
        sequenceFrom: segment.sequenceFrom,
        sequenceTo: segment.sequenceTo,
        eventCount: segment.events.length,
        payloadBytes: verified.byteLength,
        acceptedAt: "2026-12-01T08:45:00.000Z",
      }),
    );
  }
  return receipts;
}

/** The work as one test sees it; a break edits it. */
type Work = {
  segments: Uint8Array[];
  receipts: (() => Promise<ChainRead<unknown>>)[];
  head: EvidenceChainHeadV2;
  receiptCount: number;
  initial: ChainRead<{ document: JcsJsonValue } | null>;
};

/** Where a single pass stops: the step's place in its order, then the segment. */
type Expected = {
  step: number;
  segment: number | null;
  problem: string;
  sequence?: number;
  detail?: string;
};
type Break = Expected & {
  name: string;
  /** Edits parsed segments before they are linked and signed again. */
  content?: (segments: EvidenceSegment[]) => void;
  /** Edits the stored work, after that. */
  stored?: (work: Work) => void | Promise<void>;
};

const utf8 = new TextEncoder();
const hashOf = (label: string): Promise<string> => sha256WebCrypto(label);
let intact: EvidenceSegment[];
let otherHash: string;
const wrong: string[] = [];

function withPredecessor(segment: EvidenceSegment, hash: string | null): EvidenceSegment {
  return { ...segment, predecessorSegmentHash: hash } as EvidenceSegment;
}

function withBefore(segment: EvidenceSegment, hash: string): EvidenceSegment {
  const [event, ...rest] = segment.events;
  return {
    ...segment,
    initialDocumentHash: hash,
    events: [{ ...event!, beforeDocumentHash: hash }, ...rest],
  } as EvidenceSegment;
}

function withAfter(segment: EvidenceSegment, hash: string): EvidenceSegment {
  const last = segment.events.at(-1)!;
  return {
    ...segment,
    finalDocumentHash: hash,
    events: [...segment.events.slice(0, -1), { ...last, afterDocumentHash: hash }],
  } as EvidenceSegment;
}

/** The stored work after `breaks`: content edits, then links, head and receipts, then stored edits. */
async function workWith(breaks: readonly Break[]): Promise<Work> {
  const edited = [...intact];
  for (const one of breaks) one.content?.(edited);
  const segments: Uint8Array[] = [];
  let previous: string | null = null;
  for (const segment of edited) {
    const text = canonicalEvidenceSegment(withPredecessor(segment, previous));
    segments.push(utf8.encode(text));
    previous = await sha256WebCrypto(text);
  }
  const receipts = await receiptsFor(segments);
  const work: Work = {
    segments,
    receipts: receipts.map((value) => async () => ({ ok: true as const, value })),
    head: { segmentHash: previous!, segmentCount: segments.length },
    receiptCount: segments.length,
    initial: { ok: true, value: null },
  };
  for (const one of breaks) await one.stored?.(work);
  return work;
}

async function receiptOf(work: Work, index: number): Promise<Receipt> {
  const read = await work.receipts[index]!();
  if (!read.ok) throw new Error("test receipt is not there");
  return read.value as Receipt;
}

function partsOf(segments: readonly Uint8Array[], size: number): Uint8Array[][] {
  const parts: Uint8Array[][] = [];
  for (let from = 0; from < segments.length; from += size) {
    parts.push(segments.slice(from, from + size));
  }
  return parts;
}

const common = (work: Work): Omit<ChainPartsSource, "segmentCount" | "parts"> => ({
  head: work.head,
  receiptCount: work.receiptCount,
  receipt: (index) => work.receipts[index]!(),
  initialDocument: async () => work.initial,
  keys: [KEY],
});
const whole = (work: Work) =>
  verifyEvidenceChainSource({ ...common(work), segments: work.segments }, SERVER_CHAIN_REPLAYERS);
const inParts = (work: Work, parts: ChainPartsSource["parts"], segmentCount = COUNT) =>
  verifyEvidenceChainInParts({ ...common(work), segmentCount, parts }, SERVER_CHAIN_REPLAYERS);

/** One break of each step at segment `index` (0-based); the pairs are made of these. */
function breaksAt(index: number): Break[] {
  const segment = index + 1;
  const breaks: Break[] = [
    {
      name: `link ${segment}`,
      step: 1,
      segment,
      problem: "invalid_segment",
      stored: (work) => {
        work.segments[index] = utf8.encode(`${new TextDecoder().decode(work.segments[index])} `);
      },
    },
    {
      name: `receipt ${segment}`,
      step: 5,
      segment,
      problem: "receipt_segment_mismatch",
      detail: "payloadBytes",
      stored: async (work) => {
        const { payload } = await receiptOf(work, index);
        const value = await signedReceipt({ ...payload, payloadBytes: payload.payloadBytes + 1 });
        work.receipts[index] = async () => ({ ok: true, value });
      },
    },
    {
      name: `replay ${segment}`,
      step: 6,
      segment,
      problem: "document_hash_mismatch",
      sequence: segment,
      content: (segments) => {
        segments[index] = withAfter(segments[index]!, wrong[index]!);
        const next = segments[index + 1];
        if (next !== undefined) segments[index + 1] = withBefore(next, wrong[index]!);
      },
    },
  ];
  if (index > 0) {
    breaks.push({
      name: `record ${segment}`,
      step: 3,
      segment,
      problem: "record_break",
      sequence: segment,
      content: (segments) => {
        segments[index] = withBefore(segments[index]!, otherHash);
      },
    });
  }
  return breaks;
}

const PLACELESS: Break[] = [
  {
    name: "head",
    step: 2,
    segment: null,
    problem: "head_mismatch",
    stored: (work) => {
      work.head = { ...work.head, segmentHash: otherHash };
    },
  },
  {
    name: "receipt count",
    step: 4,
    segment: null,
    problem: "receipt_count_mismatch",
    stored: (work) => {
      work.receiptCount -= 1;
    },
  },
  {
    name: "initial document",
    step: 6,
    segment: null,
    problem: "file_unreadable",
    stored: (work) => {
      work.initial = { ok: false, problem: "file_unreadable" };
    },
  },
];

/** The other codes of a step, at one segment. */
function otherBreaksAt(index: number): Break[] {
  const segment = index + 1;
  const breaks: Break[] = [
    {
      name: `malformed receipt ${segment}`,
      step: 5,
      segment,
      problem: "receipt_malformed",
      stored: (work) => {
        work.receipts[index] = async () => ({ ok: true, value: {} });
      },
    },
    {
      name: `unreadable receipt ${segment}`,
      step: 5,
      segment,
      problem: "file_unreadable",
      stored: (work) => {
        work.receipts[index] = async () => ({ ok: false, problem: "file_unreadable" });
      },
    },
    {
      name: `refused receipt ${segment}`,
      step: 5,
      segment,
      problem: "receipt_refused",
      stored: async (work) => {
        const receipt = await receiptOf(work, index);
        const other = await receiptOf(work, index === 0 ? 1 : 0);
        const value = { ...receipt, signature: other.signature };
        work.receipts[index] = async () => ({ ok: true, value });
      },
    },
  ];
  if (index > 0) {
    // Fields that name what came before: at a seam that is the part before.
    for (const field of ["previousReceiptId", "evidencePackageId"] as const) {
      breaks.push({
        name: `receipt ${field} ${segment}`,
        step: 5,
        segment,
        problem: "receipt_segment_mismatch",
        detail: field,
        stored: async (work) => {
          const { payload } = await receiptOf(work, index);
          const value = await signedReceipt({ ...payload, [field]: "izmisljeni-drugi" });
          work.receipts[index] = async () => ({ ok: true, value });
        },
      });
    }
    breaks.push({
      name: `predecessor ${segment}`,
      step: 1,
      segment,
      problem: "predecessor_mismatch",
      stored: (work) => {
        const parsed = JSON.parse(
          new TextDecoder().decode(work.segments[index]),
        ) as EvidenceSegment;
        work.segments[index] = utf8.encode(
          canonicalEvidenceSegment(withPredecessor(parsed, otherHash)),
        );
      },
    });
  }
  return breaks;
}

/** The break a single pass names: the earliest step, in it the earliest segment. */
function firstOf(breaks: readonly Break[]): Break {
  return [...breaks].sort(
    (left, right) => left.step - right.step || (left.segment ?? 0) - (right.segment ?? 0),
  )[0]!;
}

async function expectSameAnswer(breaks: readonly Break[], sizes: readonly number[]) {
  const work = await workWith(breaks);
  const wanted = firstOf(breaks);
  const single = await whole(work);
  const names = breaks.map((one) => one.name).join(" + ");
  expect(single, names).toMatchObject({ ok: false, problem: wanted.problem });
  if (single.ok) return;
  expect(single.at?.segment ?? null, names).toBe(wanted.segment);
  if (wanted.sequence !== undefined) expect(single.at?.sequence, names).toBe(wanted.sequence);
  if (wanted.detail !== undefined) expect(single.at?.detail, names).toBe(wanted.detail);
  for (const size of sizes) {
    expect(await inParts(work, partsOf(work.segments, size)), `${names}, by ${size}`).toEqual(
      single,
    );
  }
}

const EVERY_SIZE = Array.from({ length: COUNT }, (_unused, index) => index + 1);
const EVERY_INDEX = Array.from({ length: COUNT }, (_unused, index) => index);

beforeAll(async () => {
  const built = await buildV4Work({ texts: TEXTS });
  intact = built.segments.map((text) => JSON.parse(text) as EvidenceSegment);
  otherHash = await hashOf("izmisljeni drugi dokument");
  for (const index of EVERY_INDEX) wrong.push(await hashOf(`izmisljeni dokument ${index}`));
});

describe("a work checked in parts (IP-17)", () => {
  it("is valid with the summary of a single pass for every part size", async () => {
    const work = await workWith([]);
    const single = await whole(work);
    expect(single).toMatchObject({ ok: true, summary: { segments: COUNT, receipts: COUNT } });
    for (const size of EVERY_SIZE) {
      expect(await inParts(work, partsOf(work.segments, size)), `by ${size}`).toEqual(single);
    }
    // Uneven parts, one of them empty.
    const { segments } = work;
    const uneven = [segments.slice(0, 1), [], segments.slice(1, 6), segments.slice(6)];
    expect(await inParts(work, uneven)).toEqual(single);
  });

  it.each(EVERY_INDEX)("names the same break at segment index %i", async (index) => {
    for (const one of [...breaksAt(index), ...otherBreaksAt(index)]) {
      await expectSameAnswer([one], EVERY_SIZE);
    }
  });

  it("names the same break that has no segment", async () => {
    for (const one of PLACELESS) await expectSameAnswer([one], EVERY_SIZE);
  });

  it("names the break of the earliest step when there are two", async () => {
    // First, middle and last place; parts of 1, 3 (a seam before the middle one) and 4.
    const all = [...PLACELESS, ...[0, 3, COUNT - 1].flatMap(breaksAt)];
    for (const [at, left] of all.entries()) {
      for (const right of all.slice(at + 1)) await expectSameAnswer([left, right], [1, 3, 4]);
    }
  }, 60_000);

  it("asks for the next part only after the one before is checked", async () => {
    const work = await workWith([]);
    const log: string[] = [];
    const receipts = work.receipts.map((read, index) => () => {
      log.push(`receipt ${index}`);
      return read();
    });
    function* parts() {
      for (const [index, part] of partsOf(work.segments, 4).entries()) {
        log.push(`part ${index}`);
        yield part;
      }
    }
    expect((await inParts({ ...work, receipts }, parts())).ok).toBe(true);
    expect(log).toEqual([
      "part 0",
      ...[0, 1, 2, 3].map((index) => `receipt ${index}`),
      "part 1",
      ...[4, 5, 6, 7].map((index) => `receipt ${index}`),
    ]);
  });

  it("reads no receipt after a break that comes before them, and no part after a broken link", async () => {
    const count = PLACELESS.find((one) => one.name === "receipt count")!;
    const link = breaksAt(1).find((one) => one.step === 1)!;
    for (const [breaks, asked] of [
      [[count], 4],
      [[count, link], 1],
    ] as const) {
      const work = await workWith(breaks);
      work.receipts = work.receipts.map(() => () => Promise.reject(new Error("receipt was read")));
      let given = 0;
      function* parts() {
        for (const part of partsOf(work.segments, 2)) {
          given += 1;
          yield part;
        }
      }
      expect((await inParts(work, parts())).ok).toBe(false);
      expect(given).toBe(asked);
    }

    // The head is known to be wrong at the last segment, before the receipts of its part.
    const work = await workWith([PLACELESS.find((one) => one.name === "head")!]);
    const read = new Set<number>();
    const receipts = work.receipts;
    work.receipts = receipts.map((receipt, index) => () => {
      read.add(index);
      return receipt();
    });
    expect((await inParts(work, partsOf(work.segments, 3))).ok).toBe(false);
    expect([...read]).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("refuses parts that hold fewer or more segments than the source says", async () => {
    const work = await workWith([]);
    const broken = { ok: false, problem: "head_mismatch" };
    const { segments } = work;
    expect(await inParts(work, partsOf(segments.slice(0, 6), 2))).toMatchObject(broken);
    expect(await inParts(work, [])).toMatchObject(broken);
    expect(await inParts(work, partsOf(segments, 2), COUNT - 1)).toMatchObject(broken);
    // The head and the receipts are those of the first six segments, the parts hold two more.
    const verified = await verifyCanonicalEvidencePayloadV2(segments[5]!);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const six = {
      ...work,
      head: { segmentHash: verified.sha256, segmentCount: 6 },
      receiptCount: 6,
    };
    expect((await inParts(six, partsOf(segments.slice(0, 6), 2), 6)).ok).toBe(true);
    expect(await inParts(six, partsOf(segments, 2), 6)).toMatchObject(broken);
  });

  it("gives an empty record the answer of a single pass", async () => {
    const work = await workWith([]);
    const empty = { ...work, segments: [], receipts: [], receiptCount: 0, head: null as never };
    const single = await whole(empty);
    expect(single).toMatchObject({ ok: true, summary: { segments: 0, transactionFormat: null } });
    expect(await inParts(empty, [], 0)).toEqual(single);
    const unreadable = {
      ...empty,
      initial: { ok: false as const, problem: "file_unreadable" as const },
    };
    expect(await inParts(unreadable, [], 0)).toMatchObject({
      ok: false,
      problem: "file_unreadable",
    });
  });
});
