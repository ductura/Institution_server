// @vitest-environment node
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs, type EvidenceEventV5, type JcsJsonValue } from "../domain/index.ts";
import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "../external/storage/index.ts";

import { studioStepCheckWorkLimit } from "./service.ts";

/**
 * The work a large honest segment counts stays far under the limit: an import
 * of 500 blocks into a work near the most a document may hold, with typing and
 * two "replace all" beside it. Counted, not timed, so it cannot depend on the
 * machine. Synthetic only.
 */

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const BLOCKS = 500;
const RESERVE = 10;
const id = (letter: string, n: number) =>
  `${letter.repeat(8)}-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

describe.each([
  [4, createEditStepsV4Replayer()],
  [5, createEditStepsV5Replayer()],
] as const)("the work limit of a Studio import, v%i", (version, replayer) => {
  it.each([
    ["long paragraphs", 1_550, 8, 0, RESERVE],
    ["one-line paragraphs", 9_000, 1, 0, RESERVE],
    // Aligning came with v5. This one has to pass, with no reserve asked of it.
    ...(version === 5
      ? [["one-line paragraphs, 4000 of them aligned", 9_000, 1, 4_000, 1] as const]
      : []),
  ] as const)(
    "takes a large import into %s",
    (_name, paragraphs, sentences, aligned, reserve) => {
      const text = "Izmisljena recenica govori o moru i kamenu u starome gradu. "
        .repeat(sentences)
        .trim();
      let state = replayer.load({
        schemaVersion: version,
        nodes: Array.from({ length: paragraphs }, (_, n) => ({
          type: "paragraph",
          id: id("a", n),
          children: [{ type: "text", text, marks: [] }],
        })),
        sources: Array.from({ length: 200 }, (_, n) => ({
          id: id("e", n),
          type: "book",
          title: `Izmisljena knjiga o moru, svezak ${n}`,
          authors: [{ kind: "person", family: "Izmisljeni", given: "Autor" }],
          year: 2020,
          place: "Izmisljeno mjesto",
          publisher: "Izmisljena naklada",
        })),
      });
      let work = 0;
      const play = (steps: unknown[]) => {
        const hash = "0".repeat(64);
        const event = { steps, beforeDocumentHash: hash, afterDocumentHash: hash };
        const run = replayer.applyInParts(state, event as unknown as EvidenceEventV5);
        let next = run.next();
        for (; !next.done; next = run.next()) work += next.value ?? 0;
        state = next.value;
      };

      const attrs = {
        nodeId: null,
        variantGroup: null,
        ...(version === 5 ? { align: null, indent: null } : {}),
      };
      const content = Array.from({ length: BLOCKS }, (_, n) => ({
        type: "paragraph",
        attrs,
        content: [{ type: "text", text: `${text} ${n}`, marks: [{ type: "imported" }] }],
      }));
      let pos = 0;
      const ids = content.map((block, n) => {
        const step = { stepType: "attr", pos, attr: "nodeId", value: id("b", n) };
        pos += block.content[0]!.text.length + 2;
        return step;
      });
      play([{ stepType: "replace", from: 0, to: 0, slice: { content } }, ...ids]);

      for (let n = 0; n < 150; n++) {
        const slice = { content: [{ type: "text", text: "c" }] };
        play([{ stepType: "replace", from: pos + 1, to: pos + 1, slice }]);
      }

      for (const [word, other] of [
        ["moru", "obal"],
        ["obal", "moru"],
      ] as const) {
        const found: number[] = [];
        state.doc.descendants((node, at) => {
          for (let i = -1; (i = node.text?.indexOf(word, i + 1) ?? -1) >= 0;) found.push(at + i);
        });
        const steps = found.slice(-1_000).map((from) => {
          const removed = state.doc.slice(from, from + 4).toJSON() as {
            content: { marks?: unknown }[];
          };
          const { marks } = removed.content[0]!;
          const node = { type: "text", text: other, ...(marks ? { marks } : {}) };
          return {
            stepType: "replace",
            from,
            to: from + 4,
            slice: { content: [node] },
            removedSha256: sha256(canonicalizeJcs(removed as unknown as JcsJsonValue)),
          };
        });
        expect(steps).toHaveLength(1_000);
        play(steps);
      }
      if (aligned > 0) {
        const steps: unknown[] = [];
        // Past the 500 imported blocks: only the work's own paragraphs.
        state.doc.forEach((node, from, index) => {
          if (index < BLOCKS || steps.length === aligned) return;
          const { indent, nodeId } = node.attrs;
          const attrs = { align: "justify", indent, nodeId, variantGroup: null };
          const to = from + node.nodeSize;
          steps.push({
            stepType: "replaceAround",
            from,
            to,
            gapFrom: from + 1,
            gapTo: to - 1,
            insert: 1,
            slice: { content: [{ type: "paragraph", attrs }] },
            structure: true,
          });
        });
        expect(steps).toHaveLength(aligned);
        play(steps);
      }
      expect(work * reserve).toBeLessThan(studioStepCheckWorkLimit(version));
    },
    60_000,
  );
});
