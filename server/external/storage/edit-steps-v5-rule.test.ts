// @vitest-environment node
import { createHash } from "node:crypto";

import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  type EvidenceEventV3,
  type JcsJsonValue,
  validateDocumentV5,
} from "../../domain/index.ts";
import { removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepJsonV4, editStepsV4Schema, editStepsV5Schema } from "./edit-steps-v4-rules.ts";

/**
 * The horizontal rule in the replay of v5 (document-schema-v5.md §2.36 and §9, class 126). Invented ids only.
 */
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const schema = editStepsV5Schema();
const replayer = createEditStepsV5Replayer();
const event = (steps: unknown) =>
  ({ sequence: 1, source: "editor", steps }) as unknown as EvidenceEventV3;
const documentOf = (rule: boolean) =>
  ({
    schemaVersion: 5,
    sources: [],
    nodes: [
      { type: "paragraph", id: P1, children: [] },
      ...(rule ? [{ type: "horizontalRule", id: R1 }] : []),
    ],
  }) as unknown as JcsJsonValue;

/** The steps of `build` as the editor captures them, and the state they give. */
function play(from: JcsJsonValue, build: (tr: Transform) => void) {
  const state = replayer.load(from);
  const tr = new Transform(state.doc);
  build(tr);
  const steps = tr.steps.map((step, i) => {
    const json = editStepJsonV4(step.toJSON()) as Record<string, unknown>;
    const [a, b] = [json.from as number, json.to as number];
    if (json.stepType === "replace" && b > a)
      json.removedSha256 = removedRangeSha256(tr.docs[i]!, a, b);
    return json;
  });
  return { steps, state: replayer.apply(state, event(steps)) };
}

describe("a horizontal rule in the replay", () => {
  it("goes in and comes back as it was written", () => {
    const { state } = play(documentOf(false), (tr) => {
      tr.insert(2, schema.nodes.horizontalRule!.create());
      tr.setNodeAttribute(2, "nodeId", R1);
    });
    const canonical = replayer.toCanonical(state);
    expect(canonical).toEqual(documentOf(true));
    expect(validateDocumentV5(canonical).ok).toBe(true);
    expect(replayer.load(canonical).doc.eq(state.doc)).toBe(true);
  });

  it("is removed over the hash of the whole block", () => {
    const range = { content: [{ type: "horizontalRule", attrs: { nodeId: R1 } }] };
    const signed = createHash("sha256").update(canonicalizeJcs(range)).digest("hex");
    const removed = play(documentOf(true), (tr) => tr.delete(2, 3));
    expect(removed.steps).toMatchObject([{ removedSha256: signed }]);
    expect(replayer.toCanonical(removed.state)).toEqual(documentOf(false));
  });

  it("is no node of the replay of v4", () => {
    expect(editStepsV4Schema().nodes).not.toHaveProperty("horizontalRule");
  });
});
