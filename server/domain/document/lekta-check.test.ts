// PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: a Lekta change holds only when its
// range stands in the saved revision and its replaced text stood at that place
// in the revision before (new), or was recorded there already (carried). All
// texts are invented.
import { describe, expect, it } from "vitest";

import {
  blockTextsById,
  lektaChangesHold,
  noteTextsById,
  type LektaChange,
} from "./lekta-check.ts";
import { paragraphNode, textNode, type NodeId } from "./schema.ts";

const A = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
const B = "2b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a52";
const texts = (entries: Record<string, string>) => new Map(Object.entries(entries));
const change = (start: number, end: number, before: string, blockId = A): LektaChange => ({
  blockId,
  start,
  end,
  before,
});
const hold = (
  changes: LektaChange[],
  now: Record<string, string>,
  earlier: Record<string, string> | null,
  previousChanges: LektaChange[] = [],
) =>
  lektaChangesHold(changes, {
    current: texts(now),
    previous: earlier === null ? null : texts(earlier),
    previousChanges,
  });

describe("lektaChangesHold: a new change", () => {
  it("holds a replacement whose replaced text stood there in the revision before", () => {
    // "Kuca je bjela." -> Lekta: "Kuća je bijela."
    expect(
      hold(
        [change(0, 4, "Kuca"), change(8, 14, "bjela")],
        { [A]: "Kuća je bijela." },
        { [A]: "Kuca je bjela." },
      ),
    ).toBe(true);
  });

  it("refuses an invented replaced text, the finding's case", () => {
    expect(
      hold([change(0, 4, "Moja kuca")], { [A]: "Kuća je bijela." }, { [A]: "Kuca je bijela." }),
    ).toBe(false);
    expect(
      hold([change(0, 4, "Kuce")], { [A]: "Kuća je bijela." }, { [A]: "Kuca je bijela." }),
    ).toBe(false);
  });

  it("refuses a range moved away from where Lekta's text stands", () => {
    expect(
      hold([change(1, 5, "Kuca")], { [A]: "Kuća je bijela." }, { [A]: "Kuca je bijela." }),
    ).toBe(false);
  });

  it("holds a deletion (empty range) and an insertion (empty replaced text)", () => {
    expect(hold([change(3, 3, " je")], { [A]: "Ona ide." }, { [A]: "Ona je ide." })).toBe(true);
    expect(hold([change(4, 7, "")], { [A]: "Ona je ide." }, { [A]: "Ona ide." })).toBe(true);
    expect(hold([change(3, 3, " nije")], { [A]: "Ona ide." }, { [A]: "Ona je ide." })).toBe(false);
  });

  it("counts code points, so a character outside the BMP is one", () => {
    expect(hold([change(2, 3, "\u{1F600}")], { [A]: "a b c" }, { [A]: "a \u{1F600} c" })).toBe(
      true,
    );
    expect(hold([change(2, 3, "\uD83D")], { [A]: "a b c" }, { [A]: "a \u{1F600} c" })).toBe(false);
  });

  it("holds while the student changed another place of the block in the same step", () => {
    expect(
      hold([change(0, 4, "Kuca")], { [A]: "Kuća je bijela i velika." }, { [A]: "Kuca je bijela." }),
    ).toBe(true);
  });

  it("refuses a replaced text where the student also changed the text in the same step", () => {
    // R-1 never held "Kuca": the student wrote it and Lekta changed it in one save.
    expect(hold([change(0, 4, "Kuca")], { [A]: "Kuća je bijela." }, { [A]: "je bijela." })).toBe(
      false,
    );
  });
});

describe("lektaChangesHold: a carried change", () => {
  it("holds a change recorded in the revision before, moved by the student's text before it", () => {
    const old = change(5, 9, "Kuca");
    expect(
      hold(
        [change(12, 16, "Kuca")],
        { [A]: "Evo, vidiš: Kuća je bijela." },
        { [A]: "Evo: Kuća je bijela." },
        [old],
      ),
    ).toBe(true);
  });

  it("refuses a change that only looks carried when the revision before recorded another replaced text", () => {
    expect(
      hold([change(0, 4, "Kuce")], { [A]: "Kuća je bijela." }, { [A]: "Kuća je bijela." }, [
        change(0, 4, "Kuca"),
      ]),
    ).toBe(false);
  });

  it("refuses a change standing unchanged since the revision before but never recorded there", () => {
    expect(
      hold([change(0, 4, "Kuca")], { [A]: "Kuća je bijela." }, { [A]: "Kuća je bijela." }),
    ).toBe(false);
  });

  it("holds a carried and a new change of one block together", () => {
    expect(
      hold(
        [change(0, 4, "Kuca"), change(8, 14, "bjela")],
        { [A]: "Kuća je bijela." },
        { [A]: "Kuća je bjela." },
        [change(0, 4, "Kuca")],
      ),
    ).toBe(true);
  });

  it("tries a change as new when the recorded one stands elsewhere", () => {
    // Lekta made the same correction twice; the second is new in this step.
    expect(
      hold(
        [change(0, 4, "Kuca"), change(8, 12, "kuca")],
        { [A]: "Kuća je kuća." },
        { [A]: "Kuća je kuca." },
        [change(0, 4, "Kuca")],
      ),
    ).toBe(true);
  });
});

describe("lektaChangesHold: the revision", () => {
  it("refuses a range past the end of the block and a block the revision does not have", () => {
    expect(hold([change(0, 20, "Kuca")], { [A]: "Kuća." }, { [A]: "Kuca." })).toBe(false);
    expect(hold([change(0, 4, "Kuca", B)], { [A]: "Kuća." }, { [A]: "Kuca.", [B]: "Kuca." })).toBe(
      false,
    );
  });

  it("refuses every change when there is no revision before to read", () => {
    expect(hold([change(0, 4, "Kuca")], { [A]: "Kuća." }, null)).toBe(false);
  });

  it("holds no change at all without reading anything", () => {
    expect(hold([], {}, null)).toBe(true);
  });

  it("refuses a change in a block new in this step, unless it replaced nothing", () => {
    expect(hold([change(0, 4, "Kuca", B)], { [A]: "x", [B]: "Kuća." }, { [A]: "x" })).toBe(false);
    expect(hold([change(0, 4, "", B)], { [A]: "x", [B]: "Kuća." }, { [A]: "x" })).toBe(true);
  });

  it("checks each block on its own", () => {
    expect(
      hold(
        [change(0, 4, "Kuca"), change(0, 4, "Kuce", B)],
        { [A]: "Kuća.", [B]: "Kuća." },
        { [A]: "Kuca.", [B]: "Kuca." },
      ),
    ).toBe(false);
  });
});

describe("blockTextsById", () => {
  it("gives each block's text nodes joined by its node id, an atom with no characters", () => {
    const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}` as NodeId;
    const map = blockTextsById({
      schemaVersion: 1,
      nodes: [
        paragraphNode(id(1), [textNode("Kuća "), textNode("je", ["bold"])]),
        paragraphNode(id(2)),
      ],
    });
    expect([...map]).toEqual([
      [id(1), "Kuća je"],
      [id(2), ""],
    ]);
  });

  it("gives the paragraphs of a v4 box in place", () => {
    const map = blockTextsById({
      schemaVersion: 4,
      nodes: [
        {
          type: "box",
          id: A,
          variant: "note",
          children: [{ type: "paragraph", id: B, children: [{ type: "text", text: "U okviru" }] }],
        },
      ],
      sources: [],
    } as never);
    expect([...map]).toEqual([[B, "U okviru"]]);
  });
});

// ED-POB-37: a range of origin may belong to a note, by its place in the block.
describe("noteTextsById", () => {
  it("gives the text of each note in the order of the block and counts only notes", () => {
    const map = noteTextsById({
      schemaVersion: 4,
      nodes: [
        {
          type: "paragraph",
          id: A,
          children: [
            { type: "footnote", text: "Prva." },
            { type: "text", text: "Tekst" },
            { type: "citation", sourceId: B },
            { type: "crossReference", targetId: B },
            // Formatted content does not change what is counted: the text of the note.
            { type: "footnote", text: "Druga 🏠", content: [{ type: "citation", sourceId: B }] },
          ],
        },
        {
          type: "box",
          id: "3b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a53",
          variant: "note",
          children: [
            { type: "paragraph", id: B, children: [{ type: "footnote", text: "U okviru" }] },
          ],
        },
        { type: "paragraph", id: "4b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a54", children: [] },
      ],
      sources: [],
    } as never);
    expect([...map]).toEqual([
      [A, ["Prva.", "Druga 🏠"]],
      [B, ["U okviru"]],
    ]);
  });
});
