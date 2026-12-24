import { describe, expect, it } from "vitest";

import type { EvidenceSegment } from "../forensics/index.ts";
import { eventTexts } from "./step-text.ts";

// Synthetic only: invented ids and texts.
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const table = (rows: string[][], nodeId: string | null) => ({
  type: "table",
  attrs: { nodeId, header: true, landscape: false, rows, stripes: false },
});
const insert = (from: number, content: unknown[], openStart?: number) => ({
  stepType: "replace",
  from,
  to: from,
  slice: { content, ...(openStart ? { openStart } : {}) },
});
const named = (pos: number, value: string) => ({ stepType: "attr", attr: "nodeId", pos, value });
const write = (rows: string[][], nodeId = A, from = 2) => ({
  stepType: "replace",
  from,
  to: from + 1,
  slice: { content: [table(rows, nodeId)] },
});
/** Each argument is the steps of one event, all in one segment. */
const read = (...events: unknown[][]) =>
  eventTexts([{ events: events.map((steps) => ({ steps })) } as unknown as EvidenceSegment])[0]!;
const created = (rows: string[][]) => [insert(2, [table(rows, null)]), named(2, A)];
const none = { insertedCharacters: 0, removesText: false };

describe("writing in a table cell", () => {
  it("counts the text of the cell, never as a removal", () => {
    const result = read(created([["", ""]]), [write([["", "abc"]])], [write([["", "abXYc"]])]);
    expect(result.slice(1)).toEqual([
      { insertedCharacters: 3, removesText: false },
      { insertedCharacters: 2, removesText: false },
    ]);
  });

  it("counts a removal only when text went away", () => {
    const [, removed, replaced, same] = read(
      created([["abcd", "x"]]),
      [write([["ad", "x"]])],
      [write([["aQd", "y"]])],
      [write([["aQd", "y"]])],
    );
    expect(removed).toEqual({ insertedCharacters: 0, removesText: true });
    // "Q" between "a" and "d", and "x" replaced by "y".
    expect(replaced).toEqual({ insertedCharacters: 2, removesText: true });
    expect(same).toEqual(none);
  });

  it("counts code points and handles repeated letters", () => {
    const [, emoji, repeated] = read(
      created([["aa", "č"]]),
      [write([["aa", "č😀"]])],
      [write([["aaa", "č😀"]])],
    );
    expect(emoji).toEqual({ insertedCharacters: 1, removesText: false });
    expect(repeated).toEqual({ insertedCharacters: 1, removesText: false });
  });

  it("counts a cell filled in several cells at once and emptied at once", () => {
    const [, filled, emptied] = read(
      created([["", ""]]),
      [write([["ab", "cd"]])],
      [write([["", ""]])],
    );
    expect(filled).toEqual({ insertedCharacters: 4, removesText: false });
    expect(emptied).toEqual({ insertedCharacters: 0, removesText: true });
  });
});

describe("a change of the table's shape", () => {
  it("inserts nothing, and removes only when text went with the row", () => {
    const [, added, emptyRow, textRow] = read(
      created([["a", "b"]]),
      [
        write([
          ["a", "b"],
          ["", ""],
        ]),
      ],
      [write([["a", "b"]])],
      [write([["a"]])],
    );
    expect(added).toEqual(none);
    expect(emptyRow).toEqual(none);
    expect(textRow).toEqual({ insertedCharacters: 0, removesText: true });
  });
});

describe("the earlier form of a table", () => {
  it("is kept across segments and per table", () => {
    const segment = (steps: unknown[]) => ({ events: [{ steps }] }) as unknown as EvidenceSegment;
    const result = eventTexts([
      segment(created([["a"]])),
      segment([insert(3, [table([["bbb"]], null)]), named(3, B)]),
      segment([write([["ax"]])]),
      segment([write([["bbbyy"]], B, 3)]),
    ]);
    expect(result.slice(2)).toEqual([
      [{ insertedCharacters: 1, removesText: false }],
      [{ insertedCharacters: 2, removesText: false }],
    ]);
  });

  it("is found for a table inserted after other blocks, by its position", () => {
    const paragraph = {
      type: "paragraph",
      attrs: { nodeId: null },
      content: [
        { type: "text", text: "Lorem" },
        { type: "citation", sourceId: "s" },
      ],
    };
    const empty = { type: "paragraph", attrs: { nodeId: null } };
    const breakPage = { type: "pageBreak", attrs: { nodeId: null } };
    // 8 for the paragraph, 2 for the empty one, 1 for the page break; the open first block starts one before `from`.
    const [, result] = read(
      [insert(5, [paragraph, empty, breakPage, table([["a"]], null)], 1), named(15, A)],
      [write([["ab"]], A, 15)],
    );
    expect(result).toEqual({ insertedCharacters: 1, removesText: false });
  });

  it("when it is not known, the write claims nothing", () => {
    expect(read([write([["abc"]])])).toEqual([none]);
  });
});

describe("text outside tables stays counted as before", () => {
  it("counts blocks, a footnote once and a box, and skips an atom without text", () => {
    const text = (value: string) => ({ type: "text", text: value });
    const content = [
      {
        type: "paragraph",
        attrs: { nodeId: null },
        content: [
          text("abc"),
          { type: "footnote", text: "de", content: [text("de")] },
          { type: "citation", sourceId: "s" },
        ],
      },
      {
        type: "box",
        attrs: { nodeId: null },
        content: [{ type: "paragraph", attrs: { nodeId: null }, content: [text("fg")] }],
      },
    ];
    expect(read([insert(1, content)])).toEqual([{ insertedCharacters: 7, removesText: false }]);
  });

  it("a deleted table is a removal, a change of structure or of a mark is not", () => {
    expect(
      read(
        created([["a"]]),
        [{ stepType: "replace", from: 2, to: 3 }],
        [{ stepType: "replace", from: 1, to: 3, structure: true }],
        [{ stepType: "addMark", from: 1, to: 3 }],
      ).map(({ removesText }) => removesText),
    ).toEqual([false, true, false, false]);
  });
});
