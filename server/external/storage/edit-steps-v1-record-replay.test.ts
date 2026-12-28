// ARH-R3: what the server itself does with a record of ductus-edit-steps-v1
// over document v1, on the code it ships: the chain check
// (verifyEvidenceChainV2), the start of a replay (findEvidenceStartBreakV2)
// and the replay (replayEvidenceSegmentsV2 with createEditStepsV1Replayer, as
// the reconstruction, readDocumentAtRevision, the work comparison and the
// nightly chain check bind it). These guarantees used to be checked through a
// server copy of the browser's replay timeline and player, which no server
// code ran; the step-by-step view (kinds, blocks, pauses, a paragraph's
// history) is the browser's and is tested there. Synthetic only: invented ids
// and filler text (replay-record.fixture.ts), no real work or person.
import * as fc from "fast-check";
import type { Node as PmNode } from "@tiptap/pm/model";
import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeJcs,
  findEvidenceStartBreakV2,
  type JcsJsonValue,
  replayEvidenceSegmentsV2,
  REVISION_ZERO_JCS,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
} from "../../domain/index.ts";

import {
  BLOCK_A as A,
  BLOCK_D as D,
  buildRecord,
  jcsOf,
  recordSchema as schema,
  serverReplayer as server,
  sha,
  startNode as start,
  type BuiltRecord,
  type RecordSegmentPlan,
} from "./replay-record.fixture.ts";

// Building and replaying the evidence records involves real cryptography.
vi.setConfig({ testTimeout: 30_000 });

type Edit = RecordSegmentPlan["events"][number];
const typeAt = (pos: number, value: string): Edit => ({
  edit: (tr) => tr.insert(pos, schema.text(value)),
});
const canonical = (document: PmNode) => JSON.parse(jcsOf(document)) as JcsJsonValue;

/** The segments as the replay takes them: each one verified canonical first. */
async function parsed(payloads: readonly string[]) {
  return Promise.all(
    payloads.map(async (payload) => {
      const verified = await verifyCanonicalEvidencePayloadV2(payload);
      if (!verified.ok) throw new Error(verified.reason);
      return verified.segment;
    }),
  );
}

/** The server's replay of `payloads` from `from`. */
async function replay(from: JcsJsonValue, payloads: readonly string[]) {
  return replayEvidenceSegmentsV2(from, await parsed(payloads), server);
}

// Synthetic: a document a segment starts from after a break in the chain.
const elsewhere = server.load({
  schemaVersion: 1,
  nodes: [
    { type: "paragraph", id: A, children: [{ type: "text", text: "Drugi tekst.", marks: [] }] },
    { type: "paragraph", id: D, children: [] },
  ],
} as JcsJsonValue);

describe("the server's replay of a ductus-edit-steps-v1 record (ARH-R3)", () => {
  it("verifies the chain and replays every revision to the document capture recorded", async () => {
    const r = buildRecord(start, [
      {
        at: "10:00",
        until: "10:02",
        events: [
          { edit: (tr) => tr.insert(17, schema.text("X")).insert(18, schema.text("Y")) },
          { edit: (tr) => tr.delete(27, 28) },
          { source: "paste", edit: (tr) => tr.replaceWith(19, 26, schema.text("Zamjena")) },
          { edit: (tr) => tr.addMark(2, 5, schema.marks.bold!.create()) },
          { edit: (tr) => tr.setBlockType(1, 1, schema.nodes.heading!, { level: 1, nodeId: A }) },
        ],
      },
      { at: "12:00", events: [typeAt(1, "Q")] },
    ]);
    expect(await verifyEvidenceChainV2(r.segments, r.head)).toStrictEqual({
      ok: true,
      head: r.head,
      discontinuities: [],
    });
    // Revision 0 is the start itself; revision n the document after segment n.
    expect(await replay(canonical(start), [])).toMatchObject({
      ok: true,
      canonicalDocument: jcsOf(start),
    });
    for (let revision = 1; revision <= r.segments.length; revision++) {
      const end = r.ends[revision - 1]!;
      expect(await replay(canonical(start), r.segments.slice(0, revision))).toStrictEqual({
        ok: true,
        canonicalDocument: jcsOf(end),
        documentSha256: sha(jcsOf(end)),
      });
    }
  });

  it("starts at revision 0 with no break, and names a break at 0 for a record that starts later", async () => {
    const zero = server.load(JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue);
    const fromZero = await parsed(
      buildRecord(zero, [{ at: "10:00", events: [typeAt(1, "L")] }]).segments,
    );
    expect(await findEvidenceStartBreakV2(canonical(zero), fromZero[0]!, server)).toStrictEqual({
      ok: true,
      discontinuity: null,
    });
    const later = await parsed(
      buildRecord(start, [{ at: "10:00", events: [typeAt(17, "X")] }]).segments,
    );
    expect(await findEvidenceStartBreakV2(canonical(zero), later[0]!, server)).toStrictEqual({
      ok: true,
      discontinuity: {
        index: 0,
        previousSequenceTo: 0,
        sequenceFrom: 1,
        sequence: "continuous",
        documentHashBreak: true,
      },
    });
  });

  it("names a break, and replays past it only from a document of exactly the next segment's start hash", async () => {
    const r = buildRecord(start, [
      { at: "10:00", events: [typeAt(17, "X")] },
      { at: "10:05", from: elsewhere, events: [typeAt(13, "!")] },
      { at: "10:06", events: [typeAt(13, "?")] },
    ]);
    // The bytes are the ones the head commits to; the break is reported, never hidden.
    expect(await verifyEvidenceChainV2(r.segments, r.head)).toStrictEqual({
      ok: true,
      head: r.head,
      discontinuities: [
        {
          index: 1,
          previousSequenceTo: 1,
          sequenceFrom: 2,
          sequence: "continuous",
          documentHashBreak: true,
        },
      ],
    });
    // From the start the replay stops at the break and replays nothing after it.
    expect(await replay(canonical(start), r.segments)).toStrictEqual({
      ok: false,
      reason: "document_hash_mismatch",
      segmentIndex: 1,
      sequence: null,
    });
    // From the document the break starts at, the rest replays to the recorded end.
    expect(await replay(canonical(elsewhere), r.segments.slice(1))).toStrictEqual({
      ok: true,
      canonicalDocument: jcsOf(r.ends[2]!),
      documentSha256: sha(jcsOf(r.ends[2]!)),
    });
    // A document under another hash is no resume for this break.
    expect(await replay(canonical(start), r.segments.slice(1))).toMatchObject({
      ok: false,
      reason: "document_hash_mismatch",
      segmentIndex: 0,
    });
  });

  it("refuses the record when one byte, the head or the start is not the record", async () => {
    const r = buildRecord(start, [
      { at: "10:00", events: [typeAt(17, "X")] },
      { at: "10:01", events: [{ edit: (tr) => tr.delete(27, 28) }] },
    ]);
    const changedLast = r.segments[1]!.replace("T10:01", "T10:02");
    expect(changedLast).not.toBe(r.segments[1]!);
    expect(await verifyEvidenceChainV2([r.segments[0]!, changedLast], r.head)).toStrictEqual({
      ok: false,
      reason: "head_mismatch",
      index: null,
    });
    const changedFirst = r.segments[0]!.replace('"X"', '"W"');
    expect(changedFirst).not.toBe(r.segments[0]!);
    expect(await verifyEvidenceChainV2([changedFirst, r.segments[1]!], r.head)).toStrictEqual({
      ok: false,
      reason: "predecessor_mismatch",
      index: 1,
    });
    expect(
      await verifyEvidenceChainV2([r.segments[0]!, `${r.segments[1]!} `], r.head),
    ).toStrictEqual({ ok: false, reason: "invalid_segment", index: 1 });
    expect(
      await verifyEvidenceChainV2(r.segments, { segmentHash: r.hashes[0]!, segmentCount: 1 }),
    ).toStrictEqual({ ok: false, reason: "head_mismatch", index: null });
    // Revision 0 is not this record's start.
    expect(await replay(JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue, r.segments)).toStrictEqual({
      ok: false,
      reason: "document_hash_mismatch",
      segmentIndex: 0,
      sequence: null,
    });
  });

  it("refuses a chain that verifies when a step does not produce its recorded document", async () => {
    const r = buildRecord(start, [{ at: "10:00", events: [typeAt(17, "X")] }]);
    // Resealed so the chain and head verify: only the replay can find it.
    const reseal = async (change: (segment: Record<string, unknown>) => void) => {
      const segment = JSON.parse(r.segments[0]!) as Record<string, unknown>;
      change(segment);
      const payload = canonicalizeJcs(segment as JcsJsonValue);
      const head = { segmentHash: sha(payload), segmentCount: 1 };
      expect(await verifyEvidenceChainV2([payload], head)).toMatchObject({ ok: true });
      return replay(canonical(start), [payload]);
    };
    const other = sha("drugi dokument");
    expect(
      await reseal((s) => {
        const events = s.events as { afterDocumentHash: string }[];
        events[0]!.afterDocumentHash = other;
        s.finalDocumentHash = other;
      }),
    ).toStrictEqual({ ok: false, reason: "document_hash_mismatch", segmentIndex: 0, sequence: 1 });
    expect(
      await reseal((s) => {
        const events = s.events as { steps: { slice?: { content: { text?: string }[] } }[] }[];
        events[0]!.steps[0]!.slice!.content[0]!.text = "Y";
      }),
    ).toStrictEqual({ ok: false, reason: "document_hash_mismatch", segmentIndex: 0, sequence: 1 });
    expect(
      await reseal((s) => {
        const events = s.events as { steps: { from: number; to: number }[] }[];
        events[0]!.steps[0]!.from = 900;
        events[0]!.steps[0]!.to = 900;
      }),
    ).toStrictEqual({ ok: false, reason: "step_failed", segmentIndex: 0, sequence: 1 });
  });

  it("verifies an empty record against no head, and replays it to the start", async () => {
    expect(await verifyEvidenceChainV2([], null)).toStrictEqual({
      ok: true,
      head: null,
      discontinuities: [],
    });
    expect(await replay(canonical(start), [])).toMatchObject({
      ok: true,
      canonicalDocument: jcsOf(start),
    });
  });
});

describe("every break of a record shows in the server's chain check (ARH-R3)", () => {
  // Synthetic: a document no resume is ever offered for.
  const nowhere = server.load({
    schemaVersion: 1,
    nodes: [
      { type: "paragraph", id: A, children: [{ type: "text", text: "Treći tekst.", marks: [] }] },
    ],
  } as JcsJsonValue);

  it("reports one break per segment that starts elsewhere, and the replay stops at the first", async () => {
    const segmentPlan = fc.record({
      break: fc.constantFrom("none", "elsewhere", "nowhere"),
      typed: fc.array(fc.constantFrom("a", "b", "č"), { minLength: 1, maxLength: 3 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(segmentPlan, { minLength: 1, maxLength: 5 }), async (plans) => {
        const from = (kind: string) =>
          kind === "elsewhere" ? elsewhere : kind === "nowhere" ? nowhere : undefined;
        const r: BuiltRecord = buildRecord(
          start,
          plans.map((plan, i) => ({
            at: "10:00",
            from: i === 0 ? undefined : from(plan.break),
            // Position 1 is the start of the first block in every document.
            events: plan.typed.map((value) => typeAt(1, value)),
          })),
        );
        const breaks = plans
          .map((plan, i) => (i > 0 && plan.break !== "none" ? i : -1))
          .filter((i) => i > 0);
        const verified = await verifyEvidenceChainV2(r.segments, r.head);
        if (!verified.ok) throw new Error(verified.reason);
        expect(verified.discontinuities.map((d) => d.index)).toStrictEqual(breaks);
        const replayed = await replay(canonical(start), r.segments);
        if (breaks.length === 0) {
          expect(replayed).toMatchObject({ ok: true, canonicalDocument: jcsOf(r.ends.at(-1)!) });
        } else {
          expect(replayed).toMatchObject({ ok: false, segmentIndex: breaks[0] });
        }
      }),
      { numRuns: 40 },
    );
  });
});
