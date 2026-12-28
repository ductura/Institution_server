import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { EvidenceSegment } from "../forensics/index.ts";
import { pasteAndDeletionCounts } from "./process-summary.ts";
import { eventTexts } from "./step-text.ts";

/**
 * Segments as the web's own recorder wrote them (EvidenceRecorder of
 * Institution_front_web_chrome at 9e2fcbdf), in works of document v4 and v5:
 * invented text, one event for each `did`. The web's replay reads the same
 * figures from the same steps (replay-tables.ts, #3402).
 */
const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/table-moves-from-web.json", import.meta.url), "utf8"),
) as Record<string, { did: string[]; payload: string }>;

const TEXT_OF: Record<string, [insertedCharacters: number, removesText: boolean]> = {
  "a table put in": [36, false],
  "a row moved": [0, false],
  "the move undone": [0, false],
  "the rows sorted": [0, false],
  "a column moved": [0, false],
  "the column moved back": [0, false],
  "a row moved and a cell typed in": [1, false],
  "the same rows pasted in another order": [19, true],
  // The space at the edge of a cell went and the one between the texts came: the same space.
  "two cells merged": [0, false],
  "the merge undone": [0, false],
  "a row put in": [0, false],
  "a row put in with text": [9, false],
  "a row removed": [0, true],
  "a column removed as another cell grew as much": [27, true],
  "text of a cell removed": [0, true],
  "the table deleted": [0, true],
  "the deletion undone": [19, false],
  "the first block removed": [0, true],
  "a row of the first table moved": [0, false],
  "a word pasted in the first table": [9, false],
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
      largestPasteCharacters: 19,
      deletionCount: 6,
    });
  });
});
