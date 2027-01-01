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
 * The music block in the replay of v5 (document-schema-v5.md §2.28 and §9,
 * class 124). Invented notes and ids only.
 */
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const schema = editStepsV5Schema();
const replayer = createEditStepsV5Replayer();
const event = (steps: unknown) =>
  ({ sequence: 1, source: "editor", steps }) as unknown as EvidenceEventV3;
const NOTES = { notation: "abc", source: "X:1\n\tK:C\r\nCDEF|" };
const documentOf = (fields?: object) =>
  ({
    schemaVersion: 5,
    sources: [],
    nodes: [
      { type: "paragraph", id: P1, children: [] },
      ...(fields === undefined ? [] : [{ type: "music", id: M1, ...fields }]),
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

describe("a music block in the replay", () => {
  it.each([
    ["without a caption", NOTES],
    ["with one", { ...NOTES, caption: "Ljestvica" }],
  ])("goes in %s and comes back as it was written", (_, fields) => {
    const { steps, state } = play(documentOf(), (tr) => {
      tr.insert(2, schema.nodes.music!.create({ nodeId: null, ...fields }));
      tr.setNodeAttribute(2, "nodeId", M1);
    });
    // An absent caption is left out of the step, never sent as null.
    expect("caption" in fields).toBe(JSON.stringify(steps).includes("caption"));
    const canonical = replayer.toCanonical(state);
    expect(canonical).toEqual(documentOf(fields));
    expect(validateDocumentV5(canonical).ok).toBe(true);
    expect(replayer.load(canonical).doc.eq(state.doc)).toBe(true);
  });

  it("is changed and removed over the hash of the whole block, an absent caption as null", () => {
    const attrs = { caption: null, ...NOTES, nodeId: M1 };
    const signed = createHash("sha256")
      .update(canonicalizeJcs({ content: [{ type: "music", attrs }] } as unknown as JcsJsonValue))
      .digest("hex");
    const changed = play(documentOf(NOTES), (tr) => {
      const next = { ...attrs, notation: "musicxml", source: "<a/>", caption: "Nova" };
      tr.replaceWith(2, 3, schema.nodes.music!.create(next));
    });
    expect(changed.steps).toMatchObject([{ removedSha256: signed }]);
    expect(replayer.toCanonical(changed.state)).toEqual(
      documentOf({ notation: "musicxml", source: "<a/>", caption: "Nova" }),
    );
    const removed = play(documentOf(NOTES), (tr) => tr.delete(2, 3));
    expect(removed.steps).toMatchObject([{ removedSha256: signed }]);
    expect(replayer.toCanonical(removed.state)).toEqual(documentOf());
  });

  it("is refused over the hash of other notes, or of a block said to have no caption", () => {
    const step = play(documentOf(NOTES), (tr) => tr.delete(2, 3)).steps;
    for (const fields of [
      { ...NOTES, source: "X:1" },
      { ...NOTES, caption: "Ljestvica" },
    ]) {
      const state = replayer.load(documentOf(fields));
      expect(() => replayer.apply(state, event(step))).toThrow(/removed_range_hash/);
    }
  });

  it("is no node of the replay of v4", () => {
    expect(editStepsV4Schema().nodes).not.toHaveProperty("music");
  });
});
