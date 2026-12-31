import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  digestCanonicalDocumentV2,
  projectProcessSummary,
  replayEvidenceSegmentsV2,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceReplayResultV2,
  type EvidenceSegment,
  type JcsJsonValue,
} from "../domain/index.ts";
import { createEditStepsV4Replayer } from "../external/storage/index.ts";

/**
 * R-104: five invented works (honest, dictated, team, technical, offline),
 * the same bytes the web replays (golden-records.fixture.ts of
 * ductura/Institution_front_web_chrome, R-179); `headHash` is pinned on both
 * sides. The file is written by the web recorder and is never regenerated
 * from the code under test. The server must rebuild the same finished text,
 * and its summary must point at nothing in ordinary writing.
 */
type GoldenWork = {
  id: string;
  headHash: string;
  paragraphs: string[];
  startDocument: string;
  segments: string[];
};
const { works } = JSON.parse(
  readFileSync(new URL("./fixtures/golden-works.json", import.meta.url), "utf8"),
) as { works: GoldenWork[] };

const LOWEST = { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 0 };

async function segmentsOf(work: GoldenWork): Promise<EvidenceSegment[]> {
  const segments: EvidenceSegment[] = [];
  for (const text of work.segments) {
    const verified = await verifyCanonicalEvidencePayloadV2(text);
    if (!verified.ok) throw new Error(verified.reason);
    segments.push(verified.segment);
  }
  return segments;
}
const replaySegments = (work: GoldenWork, segments: readonly EvidenceSegment[]) =>
  replayEvidenceSegmentsV2(
    JSON.parse(work.startDocument) as JcsJsonValue,
    segments,
    createEditStepsV4Replayer(),
  );
async function replay(work: GoldenWork): Promise<EvidenceReplayResultV2> {
  return replaySegments(work, await segmentsOf(work));
}
const summaryOf = (work: GoldenWork, segments = work.segments) =>
  projectProcessSummary({
    payloads: segments,
    head: { segmentHash: work.headHash, segmentCount: work.segments.length },
    thresholds: LOWEST,
  });

type CanonicalNode = { type: string; children?: { type: string; text?: string }[] };
const paragraphsOf = (canonical: string) =>
  (JSON.parse(canonical) as { nodes: CanonicalNode[] }).nodes
    .filter((node) => node.type === "paragraph")
    .map((node) => (node.children ?? []).map((child) => child.text ?? "").join(""));

it("holds the five ways a work is ordinarily written", () => {
  expect(works.map((work) => work.id)).toEqual([
    "honest",
    "dictated",
    "team",
    "technical",
    "offline",
  ]);
});

describe.each(works)("the golden work $id", (work) => {
  it("rebuilds the finished text, the same twice", async () => {
    const [first, second] = [await replay(work), await replay(work)];
    if (!first.ok) throw new Error(first.reason);
    expect(paragraphsOf(first.canonicalDocument)).toEqual(work.paragraphs);
    expect(second).toEqual(first);
  });

  it("does not match a submitted text that differs in one character", async () => {
    const rebuilt = await replay(work);
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    const digestOf = async (text: string) =>
      (await digestCanonicalDocumentV2(JSON.parse(text) as JcsJsonValue)).sha256;
    expect(await digestOf(rebuilt.canonicalDocument)).toBe(rebuilt.documentSha256);
    const [word] = work.paragraphs[0]!.split(" ");
    const changed = rebuilt.canonicalDocument.replace(word!, `${word}x`);
    expect(await digestOf(changed)).not.toBe(rebuilt.documentSha256);
  });

  // M5-18 (R-73): the browser recorded the hash of the text after every segment and every event.
  it("equals the recorded snapshot at every segment", async () => {
    const segments = await segmentsOf(work);
    for (let count = 1; count <= segments.length; count++) {
      const rebuilt = await replaySegments(work, segments.slice(0, count));
      if (!rebuilt.ok) throw new Error(`${rebuilt.reason} at ${rebuilt.segmentIndex}`);
      expect(rebuilt.documentSha256).toBe(segments[count - 1]!.finalDocumentHash);
    }
  });

  // R-73, R-61: no text past the place where the two disagree, and the place is named.
  it("stops at the event whose snapshot differs and gives no text", async () => {
    const segments = await segmentsOf(work);
    for (const [segmentIndex, segment] of segments.entries()) {
      const last = segment.events.at(-1)!;
      const altered = structuredClone(segments);
      altered[segmentIndex]!.events.at(-1)!.afterDocumentHash = "0".repeat(64);
      expect(await replaySegments(work, altered)).toEqual({
        ok: false,
        reason: "document_hash_mismatch",
        segmentIndex,
        sequence: last.sequence,
      });
    }
  });

  it("stops at the segment after a missing one and gives no text", async () => {
    const segments = await segmentsOf(work);
    for (let missing = 0; missing < segments.length - 1; missing++) {
      expect(await replaySegments(work, segments.toSpliced(missing, 1))).toEqual({
        ok: false,
        reason: "document_hash_mismatch",
        segmentIndex: missing,
        sequence: null,
      });
    }
  });

  it("has a whole record with no paste and no gap, even with the lowest threshold", async () => {
    const result = await summaryOf(work);
    if (!result.ok) throw new Error(result.reason);
    expect(result.summary.recordState).toBe("complete");
    expect(result.summary.gaps.items).toEqual([]);
    expect(result.summary.pastes).toMatchObject({ listed: [], smallerCount: 0 });
    expect(await summaryOf(work)).toEqual(result);
  });

  it("gives no summary when a segment is missing, repeated, moved or changed", async () => {
    const [first, ...rest] = work.segments;
    const last = work.segments.at(-1)!;
    const broken = [
      rest,
      [...work.segments, last],
      [...work.segments].reverse(),
      [first!.replace('"sequenceFrom":1', '"sequenceFrom":2'), ...rest],
    ];
    for (const segments of broken) {
      expect(canonicalizeJcs(segments)).not.toBe(canonicalizeJcs(work.segments));
      expect((await summaryOf(work, segments)).ok).toBe(false);
    }
  });
});

it("refuses to know who reads the summary", async () => {
  const [work] = works;
  const input = {
    payloads: work!.segments,
    head: { segmentHash: work!.headHash, segmentCount: work!.segments.length },
    thresholds: LOWEST,
    role: "teacher",
  };
  await expect(projectProcessSummary(input)).rejects.toThrow("exactly payloads");
});
