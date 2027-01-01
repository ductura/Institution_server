// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs, type EvidenceEventV3, type JcsJsonValue } from "../../domain/index.ts";

import { removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";

type Vector = {
  name: string;
  document: JcsJsonValue;
  from: number;
  to: number;
  removedRange: JcsJsonValue;
  removedSha256: string;
  documentAfter: JcsJsonValue;
};

const golden = JSON.parse(
  readFileSync(new URL("./edit-steps-removed-range-image-golden.json", import.meta.url), "utf8"),
) as { vectors: Vector[]; omittedEmptyKeys: Vector[] };

/** Golden removed ranges the web editor checks its own signing against. */
describe("golden removed ranges of an image", () => {
  const replayer = createEditStepsV5Replayer();

  it.each(golden.vectors)("$name", (vector) => {
    const { from, to, removedSha256 } = vector;
    const state = replayer.load(vector.document);
    const hash = createHash("sha256")
      .update(canonicalizeJcs(vector.removedRange), "utf8")
      .digest("hex");
    expect(hash).toBe(removedSha256);
    expect(removedRangeSha256(state.doc, from, to)).toBe(removedSha256);
    const event = {
      sequence: 1,
      source: "editor",
      steps: [{ stepType: "replace", from, to, removedSha256 }],
      beforeDocumentHash: "0".repeat(64),
      afterDocumentHash: "0".repeat(64),
    } as unknown as EvidenceEventV3;
    expect(replayer.toCanonical(replayer.apply(state, event))).toEqual(vector.documentAfter);
  });

  // The web leaves an empty `usageRight` or `group` of an image out instead of writing null.
  it.each(golden.omittedEmptyKeys)("$name", (vector) => {
    const { from, to, removedSha256 } = vector;
    const state = replayer.load(vector.document);
    const hash = createHash("sha256")
      .update(canonicalizeJcs(vector.removedRange), "utf8")
      .digest("hex");
    expect(hash).toBe(removedSha256);
    expect(removedRangeSha256(state.doc, from, to)).not.toBe(removedSha256);
    const event = {
      sequence: 1,
      source: "editor",
      steps: [{ stepType: "replace", from, to, removedSha256 }],
      beforeDocumentHash: "0".repeat(64),
      afterDocumentHash: "0".repeat(64),
    } as unknown as EvidenceEventV3;
    expect(replayer.toCanonical(replayer.apply(state, event))).toEqual(vector.documentAfter);
  });
});
