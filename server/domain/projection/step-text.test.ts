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
/** Each argument is the segments of one record, given by the steps of their events; the record has no gap. */
const segmentsOf = (...segments: unknown[][][]) => {
  let sequence = 0;
  return segments.map((events) => ({
    events: events.map((steps) => {
      sequence += 1;
      const hashes = { beforeDocumentHash: `h${sequence - 1}`, afterDocumentHash: `h${sequence}` };
      return { steps, sequence, ...hashes };
    }),
  })) as unknown as EvidenceSegment[];
};
/** Each argument is the steps of one event, all in one segment. */
const read = (...events: unknown[][]) => eventTexts(segmentsOf(events))[0]!;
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
    const result = eventTexts(
      segmentsOf(
        [created([["a"]])],
        [[insert(3, [table([["bbb"]], null)]), named(3, B)]],
        [[write([["ax"]])]],
        [[write([["bbbyy"]], B, 3)]],
      ),
    );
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

  it("is known for a table put in with its id, as undo does", () => {
    const [, result] = read([insert(2, [table([["ab"]], A)])], [write([["abc"]])]);
    expect(result).toEqual({ insertedCharacters: 1, removesText: false });
  });

  it.each(["sequence", "document"])("is not known after a gap of the %s", (kind) => {
    const segments = segmentsOf(
      [created([["Broj"]])],
      // In the gap 500 characters were written in the cell, or its text removed.
      [[write([[`Broj${"x".repeat(500)}abc`]])], [write([[`Broj${"x".repeat(500)}abcd`]])]],
    );
    for (const [at, event] of segments[1]!.events.entries()) {
      if (kind === "sequence") event.sequence += 3;
      else if (at === 0) event.beforeDocumentHash = "other";
    }
    expect(eventTexts(segments)[1]).toEqual([none, { insertedCharacters: 1, removesText: false }]);
  });

  it("when it is not known, the write claims nothing", () => {
    const segments = segmentsOf([[write([["abc"]])], [write([["abcd"]])]]);
    // The record starts after its first event.
    for (const event of segments[0]!.events) event.sequence += 1;
    expect(eventTexts(segments)).toEqual([[none, { insertedCharacters: 1, removesText: false }]]);
  });

  describe("when the whole record is read, a table that is not known in its place is new", () => {
    const X = "x".repeat(50);
    const whole = { insertedCharacters: 50, removesText: true };
    const other = (type: string) => [insert(2, [{ type, nodeId: null }]), named(2, A)];

    it.each(["pageBreak", "image", "formula"])("written over a block of type %s", (type) => {
      expect(read(other(type), [write([[X]])])).toEqual([none, whole]);
      expect(read(other(type), [write([[X]], B)])).toEqual([none, whole]);
      expect(read([...other(type), write([[X]])])).toEqual([whole]);
    });

    it("written with an id over a table left without one", () => {
      expect(read([insert(2, [table([[""]], null)])], [write([[X]])])).toEqual([none, whole]);
    });
  });
});

describe("a table the client writes without an id", () => {
  /** As the web writes an atom: its fields on the node itself, the id `null` until the change ends. */
  const flat = (rows: string[][]) => ({ type: "table", nodeId: null, header: true, rows });
  const over = (rows: string[][], position = 0) => ({
    stepType: "replace",
    from: position,
    to: position + 1,
    slice: { content: [flat(rows)] },
  });
  const remove = (from: number, to = from + 1) => ({ stepType: "replace", from, to });
  /** The first table of a document rewritten: the new one, the removal of the old one, the old id. */
  const rewritten = (rows: string[][], id = A) => [
    insert(0, [flat(rows)]),
    remove(1),
    named(0, id),
  ];
  const first = (rows: string[][]) => [insert(0, [flat(rows)]), named(0, A)];

  it("is the same table when it gets the id of the one removed next to it", () => {
    const [, written, shortened] = read(
      first([["Grad", ""]]),
      rewritten([["Grad", "abc"]]),
      rewritten([["Grad", "c"]]),
    );
    expect(written).toEqual({ insertedCharacters: 3, removesText: false });
    expect(shortened).toEqual({ insertedCharacters: 0, removesText: true });
  });

  it("is a new table, and the removal a removal, when it gets an id of its own", () => {
    const [, replaced] = read(first([["Grad"]]), rewritten([["abcde"]], B));
    expect(replaced).toEqual({ insertedCharacters: 5, removesText: true });
  });

  it.each<[string, unknown[], boolean]>([
    [
      "the removal is not next to it",
      [insert(0, [flat([["abcde"]])]), remove(5), named(0, A)],
      true,
    ],
    ["the removal takes more", [insert(0, [flat([["abcde"]])]), remove(1, 3), named(0, A)], true],
    ["the removal comes first", [remove(0), insert(0, [flat([["abcde"]])]), named(0, A)], true],
    [
      "another step stands between",
      [insert(0, [flat([["abcde"]])]), insert(1, [flat([[""]])]), remove(2), named(0, A)],
      true,
    ],
    ["nothing is removed", [insert(0, [flat([["abcde"]])]), named(0, B)], false],
    ["it never gets an id", [insert(0, [flat([["abcde"]])]), remove(1)], true],
    ["it is put over the old one in one step", [over([["abcde"]]), named(0, A)], true],
  ])("is a new table when %s", (_, steps, removesText) => {
    expect(read(first([["abcd"]]), steps)[1]).toEqual({ insertedCharacters: 5, removesText });
  });

  it("is a new table when what goes behind it is another block", () => {
    const pageBreak = { type: "pageBreak", nodeId: null };
    const breaks = [insert(0, [pageBreak]), named(0, B)];
    const steps = [insert(0, [flat([["abcde"]])]), remove(1), named(0, A)];
    const placed = [over([["abcde"]]), named(0, A)];
    for (const event of [steps, placed]) {
      expect(read(first([["abcd"]]), breaks, event)[2]).toEqual({
        insertedCharacters: 5,
        removesText: true,
      });
    }
  });

  it("is followed through the steps of the same change", () => {
    const text = (from: number, value: string) => insert(from, [{ type: "text", text: value }]);
    const [, twice, behind] = read(
      first([["ab"]]),
      // Rewritten twice in one change: the id comes only at the end.
      [
        insert(0, [flat([["abc"]])]),
        remove(1),
        insert(0, [flat([["abcd"]])]),
        remove(1),
        named(0, A),
      ],
      // Put in behind a paragraph that then grows, and written in before it has an id.
      [insert(9, [flat([["x"]])]), text(3, "de"), over([["xyz"]], 11), named(11, B)],
    );
    expect(twice).toEqual({ insertedCharacters: 2, removesText: false });
    expect(behind).toEqual({ insertedCharacters: 1 + 2 + 2, removesText: false });
  });

  it("moves with a block wrapped in front of it", () => {
    const wrap = {
      stepType: "replaceAround",
      from: 0,
      to: 4,
      gapFrom: 0,
      gapTo: 4,
      insert: 1,
      structure: true,
      slice: { content: [{ type: "box", attrs: { nodeId: null } }] },
    };
    const [, written] = read(
      [insert(4, [flat([["ab"]])]), wrap, named(6, A)],
      [write([["abc"]], A, 6)],
    );
    expect(written).toEqual({ insertedCharacters: 1, removesText: false });
  });

  describe("after a gap of the record", () => {
    const afterGap = (before: unknown[][], ...events: unknown[][]) => {
      const segments = segmentsOf(before, events);
      for (const event of segments[1]!.events) event.sequence += 3;
      return eventTexts(segments)[1];
    };

    it.each<[string, unknown[][]]>([
      ["known before it", [first([["Grad"]])]],
      ["removed before it", [first([["abcde"]]), [remove(0)]]],
      ["never seen", []],
    ])(
      "starts from the first recorded form of a table %s, as when it is written in one step",
      (_, before) => {
        expect(afterGap(before, rewritten([["Gradovi"]]))).toEqual([none]);
      },
    );

    it("counts what is written in it from then on", () => {
      const [first, ...rest] = rewritten([["Gradovi"]]);
      const written = [first, rest[0], over([["Gradovi!"]]), rest[1]];
      expect(afterGap([], written)).toEqual([{ insertedCharacters: 1, removesText: false }]);
    });

    it("compares each later form with the one before it", () => {
      const forms = ["ab", "abc", "abcdef"].map((cell) => rewritten([[cell]]));
      expect(afterGap([], ...forms)).toEqual([
        none,
        { insertedCharacters: 1, removesText: false },
        { insertedCharacters: 3, removesText: false },
      ]);
    });

    it("still counts a table put in without taking anything out", () => {
      expect(afterGap([], [insert(0, [flat([["abcde"]])]), named(0, A)])).toEqual([
        { insertedCharacters: 5, removesText: false },
      ]);
    });
  });

  it("counts the text that was not in the table when its shape changes too", () => {
    const [, other, moved] = read(
      first([["abc", "de"]]),
      rewritten([["xyzw"], ["de"]]),
      rewritten([["de"], ["xyzw"], [""]]),
    );
    expect(other).toEqual({ insertedCharacters: 4, removesText: true });
    expect(moved).toEqual(none);
  });

  it("counts the text a paste adds together with rows", () => {
    const [, grown] = read(
      first([["a", ""]]),
      rewritten([
        ["a", "bcd"],
        ["ef", "g"],
      ]),
    );
    expect(grown).toEqual({ insertedCharacters: 6, removesText: false });
  });
});

describe("rows that change places", () => {
  it.each([
    ["editor", none],
    ["paste", { insertedCharacters: 4, removesText: true }],
    ["drop", { insertedCharacters: 4, removesText: true }],
  ])("when the source is %s", (source, expected) => {
    const segments = segmentsOf([created([["ab"], ["cd"]]), [write([["cd"], ["ab"]])]]);
    Object.assign(segments[0]!.events[1]!, { source });
    expect(eventTexts(segments)[0]![1]).toEqual(expected);
  });
});

describe("a second table with the id of one that stands", () => {
  const X = "x".repeat(50);
  const remove = (from: number) => ({ stepType: "replace", from, to: from + 1 });
  const all = { insertedCharacters: 50, removesText: false };
  const start = created([["", ""]]);
  const total = (events: unknown[][]) =>
    read(...events).reduce((sum, { insertedCharacters }) => sum + insertedCharacters, 0);
  const behind = [insert(3, [table([["", ""]], null)]), named(3, A), remove(3)];
  const before = [insert(2, [table([["", ""]], null)]), named(2, A), remove(2)];

  it.each([
    ["behind it", behind],
    ["in front of it", before],
  ])("leaves the first one known when it stood %s and is gone", (_, copy) => {
    expect(read(start, copy, [write([[X, ""]])])[2]).toEqual(all);
    expect(total([start, [...copy, write([[X, ""]])]])).toBe(50);
    expect(total([[...start, ...copy, write([[X, ""]])]])).toBe(50);
  });

  it("is the one that is known when the first one is removed", () => {
    const copy = [insert(3, [table([["ab", ""]], null)]), named(3, A), remove(2)];
    expect(read(start, copy, [write([[`ab${X}`, ""]])])).toEqual([
      none,
      { insertedCharacters: 2, removesText: true },
      all,
    ]);
  });

  it("is compared with the form of its own place", () => {
    const copy = [insert(3, [table([[X, ""]], null)]), named(3, A)];
    expect(total([start, [...copy, write([[X, ""]]), remove(3)]])).toBe(100);
  });

  it("is a new table when it is written where another one stood", () => {
    const other = [insert(3, [table([["", ""]], null)]), named(3, B)];
    expect(read(start, other, [write([[X, ""]], A, 3), remove(2)])[2]).toEqual({
      insertedCharacters: 50,
      removesText: true,
    });
  });
});

describe("writing in a footnote", () => {
  const note = (text: string) => ({ type: "footnote", text });
  const text = (value: string) => ({ type: "text", text: value });
  const paragraph = (...content: unknown[]) => ({
    type: "paragraph",
    attrs: { nodeId: null },
    content,
  });
  const over = (from: number, to: number, ...content: unknown[]) => ({
    stepType: "replace",
    from,
    to,
    slice: { content },
  });
  const edit = (from: number, value: string) => over(from, from + 1, note(value));
  const one = { insertedCharacters: 1, removesText: false };

  it("is known in a paragraph that gets its id after it, also inside a box", () => {
    const box = {
      type: "box",
      attrs: { nodeId: null },
      content: [paragraph(text("a"), note("b"))],
    };
    const [put, first, second] = read(
      [insert(0, [paragraph(text("Red"), note("ab")), box]), named(0, A), named(6, B)],
      [edit(4, "abc")],
      [edit(9, "bc")],
    );
    expect(put).toEqual({ insertedCharacters: 7, removesText: false });
    expect([first, second]).toEqual([one, one]);
  });

  it("is followed through every step of one event and of the segments after it", () => {
    const wrap = {
      stepType: "replaceAround",
      from: 0,
      to: 6,
      gapFrom: 0,
      gapTo: 6,
      insert: 1,
      structure: true,
      slice: { content: [{ type: "box", attrs: { nodeId: null } }] },
    };
    const result = eventTexts(
      segmentsOf(
        [[insert(1, [text("a"), note("ab")]), edit(2, "abc"), insert(1, [text("😀")])]],
        [[wrap], [edit(5, "abcd")], [over(2, 3)], [edit(4, "abcde")]],
      ),
    );
    expect(result[0]).toEqual([{ insertedCharacters: 5, removesText: false }]);
    expect(result[1]).toEqual([none, one, { insertedCharacters: 0, removesText: true }, one]);
  });

  it("pairs several in order, and a range with other text stays a removal", () => {
    const start = [insert(1, [note("ab"), note("cd"), text("e")])];
    expect(read(start, [over(1, 3, note("abX"), note("cdY"))])[1]).toEqual({
      insertedCharacters: 2,
      removesText: false,
    });
    expect(read(start, [over(1, 3, note("ab"))])[1]).toEqual({
      insertedCharacters: 0,
      removesText: true,
    });
    expect(read(start, [over(2, 4, note("cdY"))])[1]).toEqual({ ...one, removesText: true });
  });

  it("is new where another atom or a letter stood", () => {
    const start = [insert(1, [text("a"), { type: "citation", sourceId: "s" }, note("abc")])];
    for (const from of [1, 2])
      expect(read(start, [edit(from, "abc")])[1]).toEqual({
        insertedCharacters: 3,
        removesText: true,
      });
  });

  it.each(["paste", "drop"])("counts whole when the source is %s", (source) => {
    const segments = segmentsOf([[insert(1, [note("ab")])], [edit(1, "abc")]]);
    Object.assign(segments[0]!.events[1]!, { source });
    expect(eventTexts(segments)[0]![1]).toEqual({ insertedCharacters: 3, removesText: true });
  });

  it("claims nothing on the first edit after a gap, but a paste stays whole", () => {
    const after = (source: string) => {
      const segments = segmentsOf(
        [[insert(1, [note("ab")])]],
        [[edit(1, "abcdef")], [edit(1, "abcdefg")]],
      );
      for (const event of segments[1]!.events) event.sequence += 3;
      Object.assign(segments[1]!.events[0]!, { source });
      return eventTexts(segments)[1];
    };
    expect(after("editor")).toEqual([none, one]);
    expect(after("paste")).toEqual([{ insertedCharacters: 6, removesText: true }, one]);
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

describe("the marker or the start of a list item", () => {
  it("is formatting: no text written and none removed (v5 §2.16, §2.17)", () => {
    const item = {
      type: "orderedItem",
      attrs: { nodeId: A, level: null },
      content: [] as unknown[],
    };
    const text = [{ type: "text", text: "Stavka" }];
    const markup = (attrs: object) => ({
      stepType: "replaceAround",
      from: 2,
      to: 10,
      gapFrom: 3,
      gapTo: 9,
      insert: 1,
      structure: true,
      slice: { content: [{ type: "orderedItem", attrs: { nodeId: A, level: null, ...attrs } }] },
    });
    const [, styled, started] = read(
      [insert(2, [{ ...item, content: text }])],
      [markup({ listStyle: "upperRomanDot", start: null })],
      [markup({ listStyle: "upperRomanDot", start: 4 })],
    );
    expect(styled).toEqual(none);
    expect(started).toEqual(none);
  });
});
