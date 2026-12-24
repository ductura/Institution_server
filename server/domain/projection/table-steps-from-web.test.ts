import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { EvidenceSegment } from "../forensics/index.ts";
import { pasteAndDeletionCounts, projectProcessSummary } from "./process-summary.ts";
import { eventTexts } from "./step-text.ts";

/**
 * Segments as the web's own recorder wrote them (EvidenceRecorder of
 * Institution_front_web_chrome at 8eb77483, #3015), made by typing, pasting,
 * cutting and undoing in the real table view: invented text, one event for
 * each `did`. A step written by hand here once had a form the web never sends.
 */
const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/table-steps-from-web.json", import.meta.url), "utf8"),
) as Record<string, { did: string[]; payload: string }>;

const TEXT_OF: Record<string, [insertedCharacters: number, removesText: boolean]> = {
  "text pasted in a paragraph": [250, false],
  "an empty table put in": [8, false],
  "typed in a cell": [1, false],
  "Backspace in a cell": [0, true],
  "pasted into a cell": [230, false],
  "cut from a cell": [0, true],
  "the cut undone": [5, false],
  "an empty row added": [0, false],
  "the table deleted": [0, true],
  "the deletion undone": [8 + 8 + 230, false],
  "a table pasted in front": [120 + 121, false],
};

describe.each(Object.entries(recorded))("%s", (name, { did, payload }) => {
  const segment = JSON.parse(payload) as EvidenceSegment;
  const afterParagraph = name.endsWith("after a paragraph");

  it("each event says what was done to the text", () => {
    // Two typed characters can be one letter and the space in front of it, which the cell shows only with it.
    const read = eventTexts([segment])[0]!.map((text, index) => [did[index], text]);
    const typed = read.filter(([what]) => what === "typed in a cell");
    expect(read.filter(([what]) => what !== "typed in a cell")).toEqual(
      did
        .filter((what) => what !== "typed in a cell")
        .map((what) => [
          what,
          { insertedCharacters: TEXT_OF[what]![0], removesText: TEXT_OF[what]![1] },
        ]),
    );
    // "dva slova", "x" and "y".
    expect(typed.map(([, text]) => text)).toEqual(
      [1, 1, 1, 2, 1, 1, 1, 1, 1, 1].map((insertedCharacters) => ({
        insertedCharacters,
        removesText: false,
      })),
    );
  });

  it("the largest paste and the deletions are those the person made", () => {
    expect(pasteAndDeletionCounts([segment])).toEqual({
      largestPasteCharacters: afterParagraph ? 250 : 241,
      deletionCount: 3,
    });
  });

  it("the summary lists every paste with its characters", async () => {
    const segmentHash = createHash("sha256").update(payload).digest("hex");
    const head = { segmentHash, segmentCount: 1 };
    const result = await projectProcessSummary({
      payloads: [payload],
      head,
      thresholds: { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 200 },
    });
    expect(result).toMatchObject({
      ok: true,
      summary: {
        pastes: {
          listed: [...(afterParagraph ? [250] : []), 230, 241].map((characters) => ({
            characters,
          })),
          smallerCount: 0,
        },
        recordState: "complete",
      },
    });
  });
});
