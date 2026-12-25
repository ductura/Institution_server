// IP-6 (attack plan Ductus#2103, §4 to §6 and §11): a page of a team's changes
// holds the exact bytes of consecutive segments with the member who sent each,
// or it is no page at all. Synthetic only: invented ids and Lorem ipsum.
import { describe, expect, it } from "vitest";

import type { TeamDocumentStoredChange } from "../../database/index.ts";
import {
  canonicalEvidenceSegmentV2,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  REVISION_ZERO_SHA256,
  sha256WebCrypto,
} from "../../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

import {
  boundedPayloadReads,
  MAX_TEAM_CHANGES,
  MAX_TEAM_CHANGES_BYTES,
  readTeamChangesPage,
} from "./changes-page.ts";

const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-tim-z1";
const DOCUMENT = "doc-tim-z1";
const ANA = { givenName: "Ana", familyName: "Izmišljena" };
const IVO = { givenName: "Ivo", familyName: "Izmišljen" };

type Built = { change: TeamDocumentStoredChange; text: string };

/** `count` chained segments, each inserting `insert(sequence)`. */
async function buildChain(
  count: number,
  insert: (sequence: number) => string = () => "Lorem",
  documentId = DOCUMENT,
): Promise<Built[]> {
  const chain: Built[] = [];
  let before = REVISION_ZERO_SHA256;
  for (let sequence = 1; sequence <= count; sequence++) {
    const after = sequence.toString(16).padStart(64, "0");
    const text = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "session-tim",
      segmentId: `segment-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-20T10:00:00.000Z",
      observedEndedAt: "2026-10-20T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: chain.at(-1)?.change.segmentHash ?? null,
      events: [
        {
          sequence,
          source: "editor",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: insert(sequence) }] },
            },
          ],
          beforeDocumentHash: before,
          afterDocumentHash: after,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    chain.push({
      change: {
        revision: sequence,
        segmentHash: await sha256WebCrypto(text),
        payloadBytes: Buffer.byteLength(text),
        author: sequence % 2 === 1 ? ANA : IVO,
      },
      text,
    });
    before = after;
  }
  return chain;
}

function sourceOf(chain: readonly Built[]) {
  return {
    readChanges: (_id: string, from: number, limit: number) => {
      const headRevision = chain.length;
      if (from > headRevision) return Promise.resolve({ status: "ahead" } as const);
      return Promise.resolve({
        status: "found",
        institutionId: INSTITUTION,
        evidencePackageId: PACKAGE,
        documentId: DOCUMENT,
        headRevision,
        headSegmentHash: chain.at(-1)?.change.segmentHash ?? null,
        baseSegmentHash: from === 0 ? null : chain[from - 1]!.change.segmentHash,
        changes: chain.slice(from, from + limit).map((entry) => entry.change),
      } as const);
    },
  };
}

function storageOf(chain: readonly Built[], onRead?: (hash: string) => void) {
  const texts = new Map(chain.map((entry) => [entry.change.segmentHash, entry.text]));
  const state = { reads: 0, running: 0, most: 0 };
  const payloads: InstitutionEvidencePayloadReader = {
    async readImmutable(input) {
      expect(input.institutionId).toBe(INSTITUTION);
      expect(input.evidencePackageId).toBe(PACKAGE);
      state.reads++;
      state.most = Math.max(state.most, ++state.running);
      await new Promise((resolve) => setTimeout(resolve, 0));
      state.running--;
      onRead?.(input.segmentHash);
      const text = texts.get(input.segmentHash);
      return text === undefined
        ? { status: "not_found" }
        : ({ status: "found", bytes: new TextEncoder().encode(text) } as never);
    },
  };
  return { payloads, state, texts };
}

async function page(chain: readonly Built[], from: number, payloads = storageOf(chain).payloads) {
  const result = await readTeamChangesPage(
    { source: sourceOf(chain), payloads },
    { documentId: DOCUMENT, fromRevision: from },
  );
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result.page;
}

describe("a page of a team's changes", () => {
  it("holds the exact text, hash and sender of every change after the revision", async () => {
    const hard = 'č\u2028\u2029 \ud83d\udc69\u200d\ud83d\udcbb " \\ e\u0301\ufeff';
    const chain = await buildChain(5, () => hard);
    const got = await page(chain, 2);
    expect(got).toEqual({
      format: "ductura.team-changes.v1",
      notice: "not_authorship_evidence",
      headRevision: 5,
      headSegmentHash: chain[4]!.change.segmentHash,
      baseSegmentHash: chain[1]!.change.segmentHash,
      hasMore: false,
      changes: chain.slice(2).map(({ change, text }) => ({
        revision: change.revision,
        segmentHash: change.segmentHash,
        segment: text,
        author: change.author,
      })),
    });
    for (const change of got.changes) {
      expect(await sha256WebCrypto(change.segment)).toBe(change.segmentHash);
    }
  });

  it("is empty at the head, and nothing is read from storage", async () => {
    const chain = await buildChain(3);
    const storage = storageOf(chain);
    const got = await page(chain, 3, storage.payloads);
    expect(got).toMatchObject({ headRevision: 3, changes: [], hasMore: false });
    expect(got.baseSegmentHash).toBe(got.headSegmentHash);
    expect(storage.state.reads).toBe(0);
  });

  it("gives each change once across pages, with no empty last page", async () => {
    const chain = await buildChain(MAX_TEAM_CHANGES * 2);
    const seen: number[] = [];
    let from = 0;
    let pages = 0;
    for (let more = true; more; pages++) {
      const got = await page(chain, from);
      expect(got.changes.length).toBeGreaterThan(0);
      seen.push(...got.changes.map((change) => change.revision));
      from = seen.at(-1)!;
      more = got.hasMore;
    }
    expect(pages).toBe(2);
    expect(seen).toEqual(chain.map((entry) => entry.change.revision));
  });

  it("closes on bytes before storage is read, and always holds one change", async () => {
    // One segment holds at most a part of a page, so ten of them pass its limit.
    const ninth = "x".repeat(Math.floor(MAX_TEAM_CHANGES_BYTES / 9));
    const chain = await buildChain(10, () => ninth);
    const storage = storageOf(chain);
    const got = await page(chain, 0, storage.payloads);
    expect(got.changes.map((change) => change.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(got.hasMore).toBe(true);
    expect(storage.state.reads).toBe(8);

    const huge = (await buildChain(2)).map((entry) => ({
      ...entry,
      change: { ...entry.change, payloadBytes: MAX_TEAM_CHANGES_BYTES + 1 },
    }));
    // The one change is taken; that its size is not the stored one is then found.
    const answer = await readTeamChangesPage(
      { source: sourceOf(huge), payloads: storageOf(huge).payloads },
      { documentId: DOCUMENT, fromRevision: 0 },
    );
    expect(answer).toEqual({ status: "unavailable", reason: "segment_mismatch" });
  });

  it("passes on what the source answers instead of a list", async () => {
    const { payloads, state } = storageOf([]);
    for (const answer of [
      { status: "not_found" },
      { status: "ahead" },
      { status: "unauthenticated" },
      { status: "unavailable", reason: "changes_malformed" },
    ] as const) {
      const source = { readChanges: () => Promise.resolve(answer) };
      expect(
        await readTeamChangesPage({ source, payloads }, { documentId: DOCUMENT, fromRevision: 0 }),
      ).toEqual(answer);
    }
    expect(state.reads).toBe(0);
  });
});

describe("a segment that cannot be shown as recorded", () => {
  const refused = async (chain: readonly Built[], payloads: InstitutionEvidencePayloadReader) =>
    readTeamChangesPage(
      { source: sourceOf(chain), payloads },
      { documentId: DOCUMENT, fromRevision: 0 },
    );

  it("is no page when it is missing or storage fails", async () => {
    const chain = await buildChain(3);
    expect(await refused(chain, storageOf(chain.slice(0, 2)).payloads)).toEqual({
      status: "unavailable",
      reason: "payload_missing",
    });
    const broken = { readImmutable: () => Promise.reject(new Error("izmisljeni kvar")) };
    expect(await refused(chain, broken)).toEqual({
      status: "unavailable",
      reason: "payload_unavailable",
    });
  });

  it("is no page when its bytes, its place or its document are others", async () => {
    const chain = await buildChain(3);
    const storage = storageOf(chain);
    const second = chain[1]!.change.segmentHash;
    storage.texts.set(second, chain[1]!.text.replace("Lorem", "Ipsum"));
    expect(await refused(chain, storage.payloads)).toEqual({
      status: "unavailable",
      reason: "segment_mismatch",
    });
    storage.texts.set(second, "{}");
    expect(await refused(chain, storage.payloads)).toEqual({
      status: "unavailable",
      reason: "invalid_segment",
    });

    const foreign = await buildChain(3, undefined, "doc-tudi-z1");
    expect(await refused(foreign, storageOf(foreign).payloads)).toMatchObject({
      reason: "segment_mismatch",
    });

    const gap = [chain[0]!, chain[2]!];
    expect(await refused(gap, storageOf(chain).payloads)).toMatchObject({
      reason: "segment_mismatch",
    });
  });
});

describe("reads from storage", () => {
  it("go four at a time and stop when the request is closed", async () => {
    const chain = await buildChain(40);
    const controller = new AbortController();
    let done = 0;
    const storage = storageOf(chain, () => {
      if (++done === 8) controller.abort();
    });
    const result = await readTeamChangesPage(
      { source: sourceOf(chain), payloads: storage.payloads },
      { documentId: DOCUMENT, fromRevision: 0 },
      controller.signal,
    );
    expect(result).toEqual({ status: "aborted" });
    expect(storage.state.most).toBe(4);
    expect(storage.state.reads).toBeLessThan(16);
  });

  it("stay under one bound for all pages, and past the queue a read is refused", async () => {
    const chain = await buildChain(12);
    const storage = storageOf(chain);
    const bounded = boundedPayloadReads(storage.payloads, 3, 100);
    const pages = await Promise.all(Array.from({ length: 10 }, () => page(chain, 0, bounded)));
    expect(pages.every((got) => got.changes.length === 12)).toBe(true);
    expect(storage.state.most).toBe(3);

    const tight = boundedPayloadReads(storage.payloads, 1, 1);
    const key = {
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: chain[0]!.change.segmentHash,
    };
    const settled = await Promise.allSettled([1, 2, 3].map(() => tight.readImmutable(key)));
    expect(settled.map((entry) => entry.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    // The places come back, also after a refusal.
    await expect(tight.readImmutable(key)).resolves.toMatchObject({ status: "found" });
  });
});
