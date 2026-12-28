import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { EvidenceSegment } from "../forensics/index.ts";
import { pasteAndDeletionCounts } from "./process-summary.ts";
import { eventTexts } from "./step-text.ts";

/**
 * Segments as the web's own recorder wrote them (EvidenceRecorder of
 * Institution_front_web_chrome at bfc9de86), in works of document v3, v4 and
 * v5: invented text, one event for each `did`. The web's replay reads the same
 * figures from the same steps (replay-footnotes.ts, #3400).
 */
const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/footnote-steps-from-web.json", import.meta.url), "utf8"),
) as Record<string, { did: string[]; payload: string }>;

const TEXT_OF: Record<string, [insertedCharacters: number, removesText: boolean]> = {
  "text typed": [9, false],
  "a footnote put in": [9, false],
  "a footnote typed in": [5, false],
  "a word of a footnote replaced": [4, true],
  "text of a footnote removed": [0, true],
  "the removal undone": [11, false],
  "a second footnote put in front": [2, false],
  "the second of two footnotes typed in": [1, false],
  "text typed in front of both": [5, false],
  "the first of two footnotes typed in": [1, false],
  "a footnote deleted": [0, true],
  "the deletion undone": [16, false],
  "a footnote typed in after the deletion was undone": [1, false],
  "a paragraph with a footnote pasted": [3 + 242, false],
  "the pasted footnote typed in": [3, false],
  "the paragraph moved to the front": [3 + 245, true],
  "the moved footnote typed in": [1, false],
  "a footnote pasted over a footnote": [248, true],
  "a footnote replaced by text": [2, true],
  "a footnote only formatted": [0, false],
  "a source added": [0, false],
  "a citation put in a footnote": [0, false],
};

describe.each(Object.entries(recorded))("%s", (_, { did, payload }) => {
  const segment = JSON.parse(payload) as EvidenceSegment;

  it("each event says what was done to the text", () => {
    const read = eventTexts([segment])[0]!;
    expect(read.map((text, index) => [did[index], text])).toEqual(
      did.map((what) => [
        what,
        { insertedCharacters: TEXT_OF[what]![0], removesText: TEXT_OF[what]![1] },
      ]),
    );
  });

  it("the largest paste and the deletions are those the person made", () => {
    expect(pasteAndDeletionCounts([segment])).toEqual({
      largestPasteCharacters: 248,
      deletionCount: 6,
    });
  });
});
