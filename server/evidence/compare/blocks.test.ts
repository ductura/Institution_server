// SRV-9E: the blocks of a reconstructed document and their difference.
// Synthetic only: invented ids and filler text.
import { describe, expect, it } from "vitest";

import {
  blockIdsOf,
  blocksOf,
  type CompareBlock,
  diffBlocks,
  diffStructuredBlocks,
  moveSummary,
  structuredBlocksOf,
} from "./blocks.ts";

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const doc = (nodes: unknown[]) => JSON.stringify({ schemaVersion: 1, nodes });
const p = (value: string): CompareBlock => ({ kind: "paragraph", text: value });

describe("a music block of v5 (§2.28)", () => {
  const work = (fields: object) =>
    JSON.stringify({
      schemaVersion: 5,
      sources: [],
      nodes: [{ type: "music", id: ID, notation: "abc", source: "X:1\nK:C", ...fields }],
    });

  it("is shown as its caption, notation and source, so a change of any is a difference", () => {
    const before = blocksOf(work({}))!;
    expect(before).toStrictEqual([p("abc\nX:1\nK:C")]);
    expect(blocksOf(work({ caption: "Ljestvica" }))).toStrictEqual([p("Ljestvica\nabc\nX:1\nK:C")]);
    for (const fields of [{ caption: "A" }, { notation: "musicxml" }, { source: "X:2" }])
      expect(JSON.stringify(diffBlocks(before, blocksOf(work(fields))!))).toContain('"added"');
  });
});

it("reads a horizontal rule of v5 (§2.36) as an empty line, like a page break", () => {
  const work = (type: string) =>
    JSON.stringify({ schemaVersion: 5, sources: [], nodes: [{ type, id: ID }] });
  expect(blocksOf(work("horizontalRule"))).toStrictEqual(blocksOf(work("pageBreak")));
  expect(blocksOf(work("horizontalRule"))).toStrictEqual([p("")]);
});

describe("blocksOf", () => {
  it("reads every block kind in order, text children joined", () => {
    expect(
      blocksOf(
        doc([
          { type: "heading", id: ID, level: 2, children: [text("Naslov")] },
          { type: "paragraph", id: ID, children: [text("Odlomak "), text("lorem.")] },
          { type: "bulletItem", id: ID, children: [text("Stavka")] },
          { type: "quote", id: ID, children: [] },
        ]),
      ),
    ).toStrictEqual([
      { kind: "heading", level: 2, text: "Naslov" },
      { kind: "paragraph", text: "Odlomak lorem." },
      { kind: "bulletItem", text: "Stavka" },
      { kind: "quote", text: "" },
    ]);
  });

  it("adds no character for an inline node that is not text", () => {
    expect(
      blocksOf(
        doc([
          {
            type: "paragraph",
            id: ID,
            children: [text("Prije"), { type: "citation", sourceId: ID }, text(" poslije")],
          },
        ]),
      ),
    ).toStrictEqual([p("Prije poslije")]);
  });

  it("reads a line break of v5 as a line feed, so putting one in is a change", () => {
    const of = (...children: unknown[]) =>
      blocksOf(
        JSON.stringify({ schemaVersion: 5, nodes: [{ type: "paragraph", id: ID, children }] }),
      );
    expect(of(text("Prije"), { type: "hardBreak" }, text("poslije"))).toStrictEqual([
      p("Prije\nposlije"),
    ]);
  });

  it("shows every block of v4 and v5 with no kind of its own as text, one block for one node", () => {
    const line = (value: string) => ({ type: "paragraph", id: ID, children: [text(value)] });
    const nodes = [
      { type: "orderedItem", id: ID, level: 1, children: [text("Prvi korak")] },
      { type: "codeBlock", id: ID, caption: "Ispis", children: [text("a\nb")] },
      { type: "codeBlock", id: ID, children: [text("c")] },
      { type: "box", id: ID, kind: "note", children: [line("Prvi"), line("Drugi")] },
      {
        type: "table",
        id: ID,
        title: "Naslov",
        rows: [
          ["A", "B"],
          ["1", ""],
        ],
        note: "Bilješka",
        source: "Izvor",
      },
      { type: "formula", id: ID, tex: "a^2" },
      { type: "image", id: ID, title: "Slika", alt: "Opis" },
      { type: "pageBreak", id: ID },
    ];
    expect(blocksOf(doc(nodes))).toStrictEqual([
      { kind: "bulletItem", text: "Prvi korak" },
      p("Ispis\na\nb"),
      p("c"),
      p("Prvi\nDrugi"),
      p("Naslov\nA\tB\n1\t\nBilješka\nIzvor"),
      p("a^2"),
      p("Slika\nOpis"),
      p(""),
    ]);
    expect(blockIdsOf(doc(nodes))).toHaveLength(nodes.length);
  });

  it.each([
    ["a kind no version has", { type: "video", id: ID, children: [] }],
    ["a table with a cell that is no text", { type: "table", id: ID, rows: [["A"], [1]] }],
    ["a box without its paragraphs", { type: "box", id: ID, children: [text("A")] }],
    ["a formula without its text", { type: "formula", id: ID }],
    ["a numbered item without children", { type: "orderedItem", id: ID }],
    ["a code block without children", { type: "codeBlock", id: ID }],
  ])("refuses the whole document for %s", (_, node) => {
    expect(blocksOf(doc([{ type: "paragraph", id: ID, children: [text("A")] }, node]))).toBeNull();
  });

  it.each([
    ["not JSON", "{"],
    ["no nodes", JSON.stringify({ schemaVersion: 1 })],
    ["an unknown block", doc([{ type: "table", id: ID, children: [] }])],
    ["a block without children", doc([{ type: "paragraph", id: ID }])],
    ["a heading without a level", doc([{ type: "heading", id: ID, children: [] }])],
    [
      "a text without its string",
      doc([{ type: "paragraph", id: ID, children: [{ type: "text" }] }]),
    ],
  ])("refuses %s", (_, canonical) => {
    expect(blocksOf(canonical)).toBeNull();
  });
});

describe("diffBlocks", () => {
  it("keeps equal versions unchanged", () => {
    expect(diffBlocks([p("A"), p("B")], [p("A"), p("B")])).toStrictEqual([
      { ...p("A"), change: "unchanged" },
      { ...p("B"), change: "unchanged" },
    ]);
  });

  it("places a removed block before the added one at the same place", () => {
    expect(diffBlocks([p("A"), p("B"), p("C")], [p("A"), p("X"), p("C"), p("D")])).toStrictEqual([
      { ...p("A"), change: "unchanged" },
      { ...p("B"), change: "removed" },
      { ...p("X"), change: "added" },
      { ...p("C"), change: "unchanged" },
      { ...p("D"), change: "added" },
    ]);
  });

  it("keeps the longest common run of a moved middle", () => {
    const result = diffBlocks([p("A"), p("B"), p("C"), p("D")], [p("C"), p("D"), p("A")]);
    expect(result.filter((e) => e.change === "unchanged").map((e) => e.text)).toStrictEqual([
      "C",
      "D",
    ]);
  });

  it("counts a change of kind or heading level as a change", () => {
    const h1: CompareBlock = { kind: "heading", level: 1, text: "A" };
    const h2: CompareBlock = { kind: "heading", level: 2, text: "A" };
    expect(diffBlocks([h1, p("A")], [h2, { kind: "quote", text: "A" }])).toStrictEqual([
      { ...h1, change: "removed" },
      { ...p("A"), change: "removed" },
      { ...h2, change: "added" },
      { kind: "quote", text: "A", change: "added" },
    ]);
  });

  it("replaces a middle whose table is over the cell limit whole, keeping start and end", () => {
    const before = [p("A"), p("B"), p("C"), p("Z")];
    const after = [p("A"), p("C"), p("B"), p("Z")];
    expect(diffBlocks(before, after, 8)).toStrictEqual([
      { ...p("A"), change: "unchanged" },
      { ...p("B"), change: "removed" },
      { ...p("C"), change: "removed" },
      { ...p("C"), change: "added" },
      { ...p("B"), change: "added" },
      { ...p("Z"), change: "unchanged" },
    ]);
  });
});

describe("moveSummary", () => {
  const h = (t: string): CompareBlock => ({ kind: "heading", level: 1, text: t });
  const ids = (...v: (string | null)[]) => v;
  const before = [h("Uvod"), p("Prvi."), p("Drugi."), h("Metoda"), p("Treci.")];
  const beforeIds = ids("h1", "a", "b", "h2", "c");

  it("names a paragraph moved from the introduction to the method as moved, with both places", () => {
    const after = [h("Uvod"), p("Prvi."), h("Metoda"), p("Drugi."), p("Treci.")];
    const afterIds = ids("h1", "a", "h2", "b", "c");
    expect(moveSummary(before, after, beforeIds, afterIds)).toStrictEqual([
      {
        nodeId: "b",
        state: "moved",
        from: { position: 2, heading: "Uvod" },
        to: { position: 3, heading: "Metoda" },
      },
    ]);
  });

  it("names the same id with other text as changed", () => {
    const after = [...before];
    after[1] = p("Prvi, izmijenjen.");
    const moves = moveSummary(before, after, beforeIds, beforeIds);
    expect(moves.map((m) => [m.nodeId, m.state])).toStrictEqual([["a", "changed"]]);
  });

  it("names another marker or start of a list item as formatting, never as text (v5 §2.16)", () => {
    const list = (type: string, look: object) =>
      JSON.stringify({
        schemaVersion: 5,
        sources: [],
        nodes: [{ type, id: ID, ...look, children: [text("Stavka")] }],
      });
    const compared = (type: string, from: object, to: object) => {
      const [a, b] = [list(type, from), list(type, to)];
      const [old, now] = [structuredBlocksOf(a)!, structuredBlocksOf(b)!];
      const moves = moveSummary(old.blocks, now.blocks, old.ids, now.ids);
      expect(moveSummary(blocksOf(a)!, blocksOf(b)!, blockIdsOf(a)!, blockIdsOf(b)!)).toEqual(
        moves,
      );
      const shown = [{ kind: "bulletItem", text: "Stavka", change: "unchanged" }];
      expect(diffBlocks(blocksOf(a)!, blocksOf(b)!)).toEqual(shown);
      expect(diffStructuredBlocks(old.blocks, now.blocks)).toEqual(shown);
      return moves.map(({ nodeId, state, formatting }) => ({ nodeId, state, formatting }));
    };
    const formatting = [{ nodeId: ID, state: "changed", formatting: true }];
    expect(compared("orderedItem", {}, { listStyle: "decimalParen" })).toEqual(formatting);
    expect(compared("orderedItem", { start: 2 }, { start: 3 })).toEqual(formatting);
    expect(compared("bulletItem", { listStyle: "dash" }, {})).toEqual(formatting);
    expect(compared("orderedItem", { start: 2 }, { start: 2 })).toEqual([]);
    expect(compared("orderedItem", {}, { level: 1 })).toEqual([]);
  });

  it("locates a moved subheading under its preceding headings", () => {
    const intro = h("Uvod");
    const method = h("Metoda");
    const heading: CompareBlock = { kind: "heading", level: 2, text: "Mjerenja" };
    const introText = p("Pitanje.");
    const methodText = p("Postupak.");
    const reviewed = [intro, heading, introText, method, methodText];
    const current = [intro, introText, method, heading, methodText];
    expect(
      moveSummary(
        reviewed,
        current,
        ids("intro", "heading", "intro-text", "method", "method-text"),
        ids("intro", "intro-text", "method", "heading", "method-text"),
      ),
    ).toStrictEqual([
      {
        nodeId: "heading",
        state: "moved",
        from: { position: 1, heading: "Uvod" },
        to: { position: 3, heading: "Metoda" },
      },
    ]);
  });

  it("uses the preceding heading for a changed heading and the latest heading for its paragraph", () => {
    const reviewed = [h("Rezultati"), p("Mjerenje."), h("Metoda")];
    const current = [h("Metoda"), h("Nalazi"), p("Novo mjerenje.")];
    expect(
      moveSummary(
        reviewed,
        current,
        ids("result", "row", "method"),
        ids("method", "result", "row"),
      ),
    ).toStrictEqual([
      {
        nodeId: "result",
        state: "changed",
        from: { position: 0, heading: null },
        to: { position: 1, heading: "Metoda" },
      },
      {
        nodeId: "row",
        state: "changed",
        from: { position: 1, heading: "Rezultati" },
        to: { position: 2, heading: "Nalazi" },
      },
    ]);
  });

  it("reports nothing without a change, without ids or with repeated ids", () => {
    expect(moveSummary(before, before, beforeIds, beforeIds)).toStrictEqual([]);
    const after = [h("Uvod"), p("Prvi."), h("Metoda"), p("Drugi."), p("Treci.")];
    expect(moveSummary(before, after, ids(null, null, null, null, null), beforeIds)).toStrictEqual(
      [],
    );
    expect(
      moveSummary(before, after, ids("x", "x", "x", "x", "x"), ids("x", "x", "x", "x", "x")),
    ).toStrictEqual([]);
  });

  it("finds a swap of equal texts under different ids", () => {
    const b = [h("Uvod"), p("Isti tekst."), h("Metoda"), p("Isti tekst.")];
    const moves = moveSummary(b, b, ids("h1", "a", "h2", "b"), ids("h1", "b", "h2", "a"));
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.state === "moved")).toBe(true);
  });

  it("does not report unchanged blocks when the diff falls back for size", () => {
    const many = (first: string, last: string) => [
      p(first),
      ...Array.from({ length: 1999 }, (_, k) => p(`Blok ${k}.`)),
      p(last),
    ];
    const idsOf = Array.from({ length: 2001 }, (_, k) => `id-${k}`);
    const moves = moveSummary(many("A", "Z"), many("A2", "Z2"), idsOf, idsOf);
    expect(moves.map((m) => m.state)).toStrictEqual(["changed", "changed"]);
  });

  it("reads ids in the order of blocksOf", () => {
    const text = (value: string) => ({ type: "text", text: value, marks: [] });
    expect(
      blockIdsOf(
        doc([
          { type: "paragraph", id: ID, children: [text("A")] },
          { type: "paragraph", children: [text("B")] },
        ]),
      ),
    ).toStrictEqual([ID, null]);
  });
});

describe("structuredBlocksOf", () => {
  const otherId = "aaaaaaaa-0000-4000-8000-000000000006";
  const asV4 = (nodes: unknown[]) => JSON.stringify({ schemaVersion: 4, nodes, sources: [] });
  const table = {
    id: ID,
    type: "table",
    rows: [["A", "B"]],
    header: true,
    stripes: false,
    landscape: false,
  };

  it("preserves table shape, code language, and positions", () => {
    const result = structuredBlocksOf(
      asV4([
        table,
        { id: otherId, type: "codeBlock", children: [text("a\nb")], language: "python" },
      ]),
    );
    expect(result).toStrictEqual({
      ids: [ID, otherId],
      blocks: [
        { kind: "table", rows: [["A", "B"]], header: true, stripes: false, landscape: false },
        { kind: "codeBlock", text: "a\nb", language: "python" },
      ],
    });
  });

  it("keeps the citations of the cells, and tells a table with another one apart (v5 §2.38)", () => {
    const sourceId = "bbbbbbbb-0000-4000-8000-000000000001";
    const cited = (fields: object) =>
      structuredBlocksOf(
        JSON.stringify({
          schemaVersion: 5,
          sources: [],
          nodes: [{ ...table, cellCitations: [{ column: 1, row: 0, sourceId, ...fields }] }],
        }),
      )!.blocks;
    expect(cited({ locator: "12" })[0]).toMatchObject({
      kind: "table",
      cellCitations: [{ column: 1, row: 0, sourceId, locator: "12" }],
    });
    const changes = diffStructuredBlocks(cited({}), cited({ locator: "12" }));
    expect(changes.map(({ change }) => change)).toEqual(["removed", "added"]);
  });

  it("shows a block with no kind of its own as text beside a table", () => {
    const item = { id: otherId, type: "orderedItem", children: [text("Korak")] };
    expect(structuredBlocksOf(asV4([table, item]))).toStrictEqual({
      ids: [ID, otherId],
      blocks: [
        { kind: "table", rows: [["A", "B"]], header: true, stripes: false, landscape: false },
        { kind: "bulletItem", text: "Korak" },
      ],
    });
  });

  it("refuses a malformed cell and an unknown block without issuing a partial projection", () => {
    expect(structuredBlocksOf(asV4([{ ...table, rows: [[123]] }]))).toBeNull();
    expect(structuredBlocksOf(asV4([table, { id: otherId, type: "video" }]))).toBeNull();
  });
});

describe("diffStructuredBlocks with node ids (SRV-V21-BLOKID)", () => {
  const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const before = [p("Uvod."), p("Stari odlomak."), p("Kraj.")];
  const after = [p("Uvod."), p("Novi odlomak."), p("Kraj.")];
  const ids = { before: [id(1), id(2), id(3)], after: [id(11), id(12), id(13)] };

  it("names a removed block by its earlier id and an added or unchanged one by its later id", () => {
    expect(diffStructuredBlocks(before, after, ids)).toStrictEqual([
      { ...p("Uvod."), change: "unchanged", blockId: id(11) },
      { ...p("Stari odlomak."), change: "removed", blockId: id(2) },
      { ...p("Novi odlomak."), change: "added", blockId: id(12) },
      { ...p("Kraj."), change: "unchanged", blockId: id(13) },
    ]);
  });

  it("keeps the later id of an unchanged block in the middle and at an uneven end", () => {
    const earlier = [p("A"), p("B"), p("C"), p("D")];
    const later = [p("X"), p("B"), p("Y"), p("Z"), p("D")];
    const blocks = diffStructuredBlocks(earlier, later, {
      before: [id(1), id(2), id(3), id(4)],
      after: [id(21), id(22), id(23), id(24), id(25)],
    });
    expect(
      blocks.map((block) => ["text" in block ? block.text : null, block.change, block.blockId]),
    ).toStrictEqual([
      ["A", "removed", id(1)],
      ["X", "added", id(21)],
      ["B", "unchanged", id(22)],
      ["C", "removed", id(3)],
      ["Y", "added", id(23)],
      ["Z", "added", id(24)],
      ["D", "unchanged", id(25)],
    ]);
  });

  it("names every block when the middle falls back for size", () => {
    const blocks = diffStructuredBlocks(before, after, ids, 1);
    expect(blocks.map((block) => block.blockId)).toStrictEqual([id(11), id(2), id(12), id(13)]);
  });

  it("leaves blockId out for a node with no id, for ids of another length and without ids", () => {
    const missing = diffStructuredBlocks(before, after, {
      before: [id(1), null, id(3)],
      after: [id(11), id(12), null],
    });
    expect(missing.map((block) => "blockId" in block)).toStrictEqual([true, false, true, false]);
    for (const blocks of [
      diffStructuredBlocks(before, after, { before: [id(1)], after: ids.after }),
      diffStructuredBlocks(before, after),
      diffBlocks(before, after),
    ]) {
      expect(blocks.some((block) => "blockId" in block)).toBe(false);
    }
  });

  it("takes the ids structuredBlocksOf reads, the ids a comment anchor names", () => {
    const asV4 = (nodes: unknown[]) => JSON.stringify({ schemaVersion: 4, nodes, sources: [] });
    const node = (n: number, value: string) => ({
      id: id(n),
      type: "paragraph",
      children: [text(value)],
    });
    const earlier = structuredBlocksOf(asV4([node(1, "Prvi."), node(2, "Drugi.")]))!;
    const later = structuredBlocksOf(asV4([node(1, "Prvi."), node(2, "Drugi, izmijenjen.")]))!;
    const blocks = diffStructuredBlocks(earlier.blocks, later.blocks, {
      before: earlier.ids,
      after: later.ids,
    });
    expect(blocks.map((block) => [block.change, block.blockId])).toStrictEqual([
      ["unchanged", id(1)],
      ["removed", id(2)],
      ["added", id(2)],
    ]);
  });
});

describe("another picture is a difference", () => {
  const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
  const image = (sha: string, texts: object = {}) => ({
    type: "image",
    id: id(2),
    attachmentId: id(9),
    attachmentSha256: sha.repeat(64),
    widthPercent: 100,
    align: "center",
    landscape: false,
    ...texts,
  });
  const work = (node: object) =>
    JSON.stringify({
      schemaVersion: "usageRight" in node || "license" in node ? 5 : 4,
      nodes: [{ type: "paragraph", id: id(1), children: [text("Prije")] }, node],
      sources: [],
    });
  const changesOf = (before: object, after: object) => {
    const [a, b] = [work(before), work(after)];
    const [c, d] = [structuredBlocksOf(a)!, structuredBlocksOf(b)!];
    const shown = [
      diffBlocks(blocksOf(a)!, blocksOf(b)!),
      diffStructuredBlocks(c.blocks, d.blocks),
    ];
    expect(shown[1]).toStrictEqual(shown[0]);
    expect(JSON.stringify(shown)).not.toMatch(/a{64}|b{64}/);
    return {
      changes: shown[0]!.map((entry) => entry.change),
      moves: moveSummary(blocksOf(a)!, blocksOf(b)!, blockIdsOf(a)!, blockIdsOf(b)!).map(
        (move) => move.state,
      ),
    };
  };
  const replaced = { changes: ["unchanged", "removed", "added"], moves: ["changed"] };
  const same = { changes: ["unchanged", "unchanged"], moves: [] };
  const titled = { title: "Graf", source: "Izvor" };

  it.each([
    ["without texts", image("a"), image("b"), replaced],
    ["with the same texts", image("a", titled), image("b", titled), replaced],
    ["for a page break", image("a"), { type: "pageBreak", id: id(2) }, replaced],
    [
      "for an empty paragraph",
      image("a"),
      { type: "paragraph", id: id(2), children: [] },
      replaced,
    ],
    [
      "with another usage right",
      image("a", { usageRight: "own" }),
      image("a", { usageRight: "licence" }),
      replaced,
    ],
    ["with a usage right added", image("a"), image("a", { usageRight: "own" }), replaced],
    [
      "with another licence",
      image("a", { license: "CC0" }),
      image("a", { license: "CC BY" }),
      replaced,
    ],
    ["with a licence added", image("a"), image("a", { license: "CC0" }), replaced],
    ["and not the same picture", image("a", titled), image("a", titled), same],
    ["and not its width", image("a"), { ...image("a"), widthPercent: 50 }, same],
  ])("%s", (_, before, after, expected) => {
    expect(changesOf(before, after)).toStrictEqual(expected);
  });
});

describe("the border of a table in a structured block", () => {
  it.each([
    ["noVertical", { lineStyle: "noVertical" }],
    ["none", { tableBorder: "none" }],
    ["outer", { tableBorder: "outer" }],
    ["three", { tableBorder: "three" }],
  ])("writes %s without widening the published `lineStyle`", (lineStyle, expected) => {
    const document = {
      schemaVersion: 5,
      nodes: [
        {
          type: "table",
          id: "00000000-0000-4000-8000-000000000001",
          header: false,
          landscape: false,
          stripes: false,
          rows: [["a"]],
          lineStyle,
        },
      ],
      sources: [],
    };
    const [block] = structuredBlocksOf(JSON.stringify(document))!.blocks;
    expect(block).toEqual({
      kind: "table",
      header: false,
      landscape: false,
      stripes: false,
      rows: [["a"]],
      ...expected,
    });
  });
});
