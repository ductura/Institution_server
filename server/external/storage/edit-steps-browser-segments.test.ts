import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  parseEditSteps,
  replayEvidenceSegmentsV2,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceSegment,
  type JcsJsonValue,
} from "../../domain/index.ts";

import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";

/**
 * EVID-ATOM-BLOKOVI-SRV: segments the browser's own capture wrote
 * (`edit-steps-browser-segments.json`, its `about` names the source), read by the
 * server's payload check and replayer. The browser writes an atom of a block
 * with its fields flat (docs/contracts/document-schema-v4.md §9 t. 1). Never
 * edit a recording by hand: it is what the browser sends. Invented text only.
 */

type Recording = {
  name: string;
  schemaVersion: 4 | 5;
  segment: EvidenceSegment;
  document: JcsJsonValue;
};
type UndoSteps = [
  {
    from: number;
    slice: {
      content: [{ content: [{ attrs: { nodeId: string | null; indent?: number | null } }] }];
    };
  },
  ...unknown[],
];
const { recordings } = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./edit-steps-browser-segments.json", import.meta.url)),
    "utf8",
  ),
) as { recordings: Recording[] };

const READERS = {
  4: {
    format: EDIT_STEP_FORMAT_V4,
    replayer: createEditStepsV4Replayer,
    zero: REVISION_ZERO_V4_JCS,
  },
  5: {
    format: EDIT_STEP_FORMAT_V5,
    replayer: createEditStepsV5Replayer,
    zero: REVISION_ZERO_V5_JCS,
  },
} as const;

const replay = (version: 4 | 5, segment: EvidenceSegment) =>
  replayEvidenceSegmentsV2(
    JSON.parse(READERS[version].zero) as JcsJsonValue,
    [segment],
    READERS[version].replayer(),
  );
const recording = (version: 4 | 5, name: string) =>
  recordings.find((item) => item.schemaVersion === version && item.name === name)!;

describe.each([4, 5] as const)("segments of the browser's capture, v%i", (version) => {
  it.each([
    // Text, the block, Undo, Redo, text again.
    "insert image",
    "insert table",
    "insert pageBreak",
    "insert formula",
    // The block with another field (§9 t. 3), then Undo.
    "change image",
    "change table",
    "change formula",
    // Paragraphs wrapped in a box, then the whole box removed.
    "delete box",
    // A range signed without the fields the browser's schema lacks (§9 t. 4).
    "delete text with a footnote",
    "delete a list item with a footnote",
  ])("%s replays to the browser's document, its bytes as signed", async (name) => {
    const { segment, document } = recording(version, name);
    const payload = canonicalizeJcs(segment as unknown as JcsJsonValue);
    const verified = await verifyCanonicalEvidencePayloadV2(payload);
    // The reader adapts a copy: the segment stays what the browser signed.
    expect(verified.ok && canonicalizeJcs(verified.segment as unknown as JcsJsonValue)).toBe(
      payload,
    );
    expect(await replay(version, segment)).toEqual({
      ok: true,
      canonicalDocument: canonicalizeJcs(document),
      documentSha256: segment.finalDocumentHash,
    });
  });

  /**
   * Known gap, outside this reader: Undo of a removed box writes the box with
   * `nodeId: null`, but the paragraph inside it with its old id. A block a
   * slice makes has no id at any depth (owner decision 3), so the step is
   * refused. In v5 there is a second cause behind it: the browser also writes
   * `indent: 0` on that paragraph, and the replayer takes this default as an
   * absent indent only on a paragraph at the top of a slice.
   */
  it("undo delete box is refused for the id of the paragraph in the box", async () => {
    const { segment, document } = recording(version, "undo delete box");
    const undo = segment.events.at(-1)!;
    expect(parseEditSteps(READERS[version].format, undo.steps)).toEqual({
      ok: false,
      code: "new_block_has_id",
      path: "$[0].slice.content[0].content[0].attrs.nodeId",
    });
    expect(await replay(version, segment)).toMatchObject({
      ok: false,
      reason: "step_failed",
      sequence: undo.sequence,
    });

    // The same Undo with the id by the rule: `null` in the slice, then `attr`.
    const byRule = structuredClone(segment) as unknown as { events: { steps: UndoSteps }[] };
    const steps = byRule.events.at(-1)!.steps;
    const { attrs } = steps[0].slice.content[0].content[0];
    steps.push({ stepType: "attr", pos: steps[0].from + 1, attr: "nodeId", value: attrs.nodeId });
    attrs.nodeId = null;
    const replayed = { ok: true, canonicalDocument: canonicalizeJcs(document) };
    if (version === 5) {
      expect(await replay(version, byRule as unknown as EvidenceSegment)).toMatchObject({
        ok: false,
        reason: "document_hash_mismatch",
        sequence: undo.sequence,
      });
      expect(attrs.indent).toBe(0);
      attrs.indent = null;
    }
    expect(await replay(version, byRule as unknown as EvidenceSegment)).toMatchObject(replayed);
  });
});
