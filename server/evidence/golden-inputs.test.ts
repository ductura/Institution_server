import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  canonicalizeJcs,
  projectProcessSummary,
  replayEvidenceSegmentsV2,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceSegment,
  type JcsJsonValue,
} from "../domain/index.ts";
import { createEditStepsV4Replayer } from "../external/storage/index.ts";

// R-179. Frozen output of the web's golden-inputs.fixture.ts, distinct from
// the five no-paste works. Each prefix is independently replayable.
const work = JSON.parse(
  readFileSync(new URL("./fixtures/golden-inputs.json", import.meta.url), "utf8"),
) as {
  startDocument: string;
  segments: string[];
  head: { segmentHash: string; segmentCount: number };
};
const expected = [
  ["paste", "Plavi brod ⚓"],
  ["cut", "Plavi brod"],
  ["drop", "Plavi brod plovi"],
  ["composition", "Plavi brod plovi u luku"],
  ["system-replacement", "Plavi brod plovi u luku."],
  ["citation-form", "Plavi brod plovi u luku. (Ogled, 2026)"],
] as const;

it("reconstructs the web's six recorded inputs at each boundary, twice", async () => {
  expect(work.head).toEqual({
    segmentHash: "1d0466d0c499209575134f234b394acf4faf3698579c5d606ce4223b1c9f9fbd",
    segmentCount: expected.length,
  });
  const segments: EvidenceSegment[] = [];
  let previous: string | null = null;
  expect(work.segments).toHaveLength(expected.length);
  for (const [index, [source, text]] of expected.entries()) {
    const checked = await verifyCanonicalEvidencePayloadV2(work.segments[index]);
    if (!checked.ok) throw new Error(checked.reason);
    const { segment } = checked;
    expect(segment.predecessorSegmentHash).toBe(previous);
    expect(segment.events.map((e) => [e.sequence, e.source])).toEqual([[index + 1, source]]);
    previous = checked.sha256;
    segments.push(segment);
    const read = () =>
      replayEvidenceSegmentsV2(
        JSON.parse(work.startDocument) as JcsJsonValue,
        segments,
        createEditStepsV4Replayer(),
      );
    const one = await read();
    if (!one.ok) throw new Error(one.reason);
    expect(await read()).toEqual(one);
    expect(one.documentSha256).toBe(segment.finalDocumentHash);
    expect(one.canonicalDocument).toBe(
      canonicalizeJcs({
        nodes: [
          {
            children: [{ marks: [], text, type: "text" }],
            id: "00000000-0000-4000-8000-000000000000",
            type: "paragraph",
          },
        ],
        schemaVersion: 4,
        sources: [],
      }),
    );
  }
  expect(previous).toBe(work.head.segmentHash);
});

it("refuses relabelling an input in the fixed record", async () => {
  const summary = (payloads: string[]) =>
    projectProcessSummary({
      payloads,
      head: work.head,
      thresholds: { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 0 },
    });
  expect((await summary(work.segments)).ok).toBe(true);
  for (const [index, [source]] of expected.entries()) {
    const payloads = work.segments.slice();
    payloads[index] = payloads[index]!.replace(`"source":"${source}"`, '"source":"editor"');
    expect(payloads[index]).not.toBe(work.segments[index]);
    expect((await summary(payloads)).ok).toBe(false);
  }
});
