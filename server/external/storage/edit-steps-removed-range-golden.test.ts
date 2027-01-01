// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import { canonicalizeJcs, REVISION_ZERO_V5_JCS, type JcsJsonValue } from "../../domain/index.ts";

import { removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { removedRangeCanonical } from "./edit-steps-v1-rules.ts";
import { createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepJsonV4, editStepsV5Schema } from "./edit-steps-v4-rules.ts";

/**
 * The shared example for the web (v5 §9 t. 4): one deletion of a paragraph and
 * the image of a figure (`group`, §2.28) after it, with the text the removed
 * range is signed as. Synthetic only. `UPDATE_GOLDEN=1` writes the file.
 */
const FILE = fileURLToPath(new URL("./edit-steps-removed-range-golden.json", import.meta.url));
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000061";
const schema = editStepsV5Schema();
const replayer = createEditStepsV5Replayer();

function example() {
  const zero = JSON.parse(REVISION_ZERO_V5_JCS) as { nodes: object[] };
  const document = {
    ...zero,
    nodes: [
      ...zero.nodes,
      { type: "paragraph", id: P1, children: [{ type: "text", text: "Odlomak.", marks: [] }] },
      {
        type: "image",
        id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000062",
        align: "left",
        landscape: false,
        widthPercent: 60,
        group: { id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000063", columns: 2 },
      },
    ],
  };
  const state = replayer.load(document as unknown as JcsJsonValue);
  const from = state.doc.child(0).nodeSize;
  const to = state.doc.content.size;
  const tr = new Transform(state.doc).delete(from, to);
  const step = {
    ...(editStepJsonV4(tr.steps[0]!.toJSON()) as object),
    removedSha256: removedRangeSha256(state.doc, from, to),
  };
  return { document, steps: [step], removedRange: removedRangeCanonical(state.doc, from, to) };
}

/** The fields of an image that came after `group`: this example is what a client without them signs. */
const LATER_IMAGE_FIELDS = ["license", "usageRight"];

function asSignedWithoutLaterFields(made: ReturnType<typeof example>) {
  const removedRange = canonicalizeJcs(
    JSON.parse(made.removedRange, (key, value: unknown) =>
      LATER_IMAGE_FIELDS.includes(key) && value === null ? undefined : value,
    ) as JcsJsonValue,
  );
  const removedSha256 = createHash("sha256").update(removedRange, "utf8").digest("hex");
  return { ...made, removedRange, steps: [{ ...made.steps[0], removedSha256 }] };
}

describe("the removed-range example for a figure and its paragraph", () => {
  it("is what the server signs and replays", () => {
    const made = asSignedWithoutLaterFields(example());
    if (process.env.UPDATE_GOLDEN) {
      writeFileSync(FILE, `${JSON.stringify(made, null, 2)}\n`);
    }
    const golden = JSON.parse(readFileSync(FILE, "utf8")) as ReturnType<typeof example>;
    expect(made).toEqual(golden);
    expect(golden.removedRange).toContain('"group"');
    expect((golden.steps[0] as { removedSha256: string }).removedSha256).toBe(
      createHash("sha256").update(golden.removedRange, "utf8").digest("hex"),
    );
    const state = replayer.load(golden.document as unknown as JcsJsonValue);
    const next = replayer.apply(state, {
      sequence: 1,
      source: "editor",
      steps: golden.steps,
      beforeDocumentHash: "0".repeat(64),
      afterDocumentHash: "0".repeat(64),
    } as unknown as Parameters<typeof replayer.apply>[1]);
    expect(canonicalizeJcs(replayer.toCanonical(next))).toBe(REVISION_ZERO_V5_JCS);
    expect(schema).toBe(state.doc.type.schema);
  });
});
