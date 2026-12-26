import type { Node as PmNode } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";

import {
  REVISION_ZERO_JCS,
  REVISION_ZERO_NODE_ID,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  textNode,
  type EvidenceEventV5,
  type JcsJsonValue,
} from "../../domain/index.ts";
import { createEditStepsV1Replayer, removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV2Replayer,
  createEditStepsV3Replayer,
} from "./edit-steps-v2-replayer.ts";
import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";

type LektaEvent = Extract<EvidenceEventV5, { source: "lekta" }>;
type Replacement = LektaEvent["steps"][0];

const HASH = "0".repeat(64);
const firstEdit = {
  sequence: 1,
  beforeDocumentHash: HASH,
  afterDocumentHash: HASH,
  source: "editor",
  steps: [
    { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "a😀b" }] } },
  ],
} satisfies EvidenceEventV5;

function lekta(step: Replacement): LektaEvent {
  return {
    sequence: 2,
    beforeDocumentHash: HASH,
    afterDocumentHash: HASH,
    source: "lekta",
    steps: [step],
    // The positions must still be checked when metadata names one block.
    touchedNodeIds: [REVISION_ZERO_NODE_ID],
    lektaSuggestion: {
      suggestionId: "aaaaaaaa-aaaa-4000-8000-000000000001",
      profileId: "unit-a",
      packageVersion: "1.0.0",
      ruleId: "spelling",
      textSha256: HASH,
    },
  };
}

function examples<State>(
  label: string,
  zero: string,
  replayer: {
    load(canonical: JcsJsonValue): State;
    apply(state: State, event: EvidenceEventV5): State;
  },
  documentOf: (state: State) => PmNode,
) {
  function beforeEvent() {
    const canonical = JSON.parse(zero) as { nodes: JcsJsonValue[] };
    canonical.nodes.push({
      id: "aaaaaaaa-aaaa-4000-8000-000000000002",
      type: "paragraph",
      children: [textNode("cd")],
    });
    return replayer.apply(replayer.load(canonical), firstEdit);
  }

  describe(label, () => {
    it("applies a Lekta replacement and a deletion at verified boundaries in the prior event's state", () => {
      const state = beforeEvent();
      const replace = lekta({
        stepType: "replace",
        from: 2,
        to: 4,
        removedSha256: removedRangeSha256(documentOf(state), 2, 4),
        slice: { content: [{ type: "text", text: "x" }] },
      });
      const replaced = replayer.apply(state, replace);
      expect(documentOf(replaced).firstChild?.textContent).toBe("axb");
      const deletion = lekta({
        stepType: "replace",
        from: 2,
        to: 3,
        removedSha256: removedRangeSha256(documentOf(replaced), 2, 3),
      });
      expect(
        documentOf(replayer.apply(replaced, { ...deletion, sequence: 3 })).firstChild?.textContent,
      ).toBe("ab");
      expect(documentOf(state).firstChild?.textContent).toBe("a😀b");
    });

    it("rejects a range across paragraphs only for Lekta, even with a valid removal hash", () => {
      const state = beforeEvent();
      const step = {
        stepType: "replace",
        from: 4,
        to: 8,
        removedSha256: removedRangeSha256(documentOf(state), 4, 8),
        slice: { content: [{ type: "text", text: "x" }] },
      } satisfies Replacement;
      expect(() => replayer.apply(state, lekta(step))).toThrow(/lekta_range/);
      const plain = replayer.apply(state, { ...firstEdit, sequence: 2, steps: [step] });
      expect(documentOf(plain).childCount).toBe(1);
      expect(documentOf(plain).firstChild?.textContent).toBe("a😀xd");
    });

    it.each([
      [2, 3],
      [3, 4],
    ])("rejects a split surrogate at either end (%s–%s)", (from, to) => {
      const state = beforeEvent();
      expect(() =>
        replayer.apply(state, lekta({ stepType: "replace", from, to, removedSha256: HASH })),
      ).toThrow(/lekta_range/);
    });
  });
}

examples("steps v1 on document v1", REVISION_ZERO_JCS, createEditStepsV1Replayer(), (doc) => doc);
examples(
  "steps v1 on document v2",
  REVISION_ZERO_V2_JCS,
  createEditStepsV1OnV2Replayer(),
  (state) => state.doc,
);
examples(
  "steps v2 on document v2",
  REVISION_ZERO_V2_JCS,
  createEditStepsV2Replayer(),
  (state) => state.doc,
);
examples(
  "steps v3 on document v3",
  REVISION_ZERO_V3_JCS,
  createEditStepsV3Replayer(),
  (state) => state.doc,
);
examples(
  "steps v4 on document v4",
  REVISION_ZERO_V4_JCS,
  createEditStepsV4Replayer(),
  (state) => state.doc,
);
examples(
  "steps v5 on document v5",
  REVISION_ZERO_V5_JCS,
  createEditStepsV5Replayer(),
  (state) => state.doc,
);
