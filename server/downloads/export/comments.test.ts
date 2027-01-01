// ED-POB-58: the comments of a work in its Word file. Every value is invented.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { createTextAnchor, type WorkComment } from "../../domain/index.ts";
import { styledCitations } from "./uncited.ts";
import { renderWorkDocx } from "./work-docx.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const word = (text: string, marks: unknown[] = []) => ({ type: "text", text, marks });
const TEXT = "Prvi dio, drugi dio i drugi kraj.";
const NODES = [
  { type: "heading", id: id(1), level: 1, children: [word("Uvod rada")] },
  {
    type: "paragraph",
    id: id(2),
    children: [word("Prvi dio, "), word("drugi dio", ["bold"]), word(" i drugi kraj.")],
  },
  { type: "pageBreak", id: id(3) },
  { type: "codeBlock", id: id(4), children: [word("x = 1")] },
  {
    type: "box",
    kind: "theorem",
    id: id(5),
    children: [
      { type: "paragraph", id: id(6), children: [word("Prvi redak okvira")] },
      { type: "paragraph", id: id(7), children: [word("Drugi redak okvira")] },
    ],
  },
  {
    type: "table",
    id: id(8),
    title: "Popis primjera",
    rows: [["A", "B"]],
    header: true,
    stripes: false,
    landscape: false,
  },
];

const anchorOf = (node: number, text: string, quote: string) => {
  const start = text.indexOf(quote);
  return createTextAnchor({
    nodeId: id(node) as never,
    nodeText: text,
    start,
    end: start + quote.length,
  });
};
let next = 100;
const comment = (more: Partial<WorkComment> = {}): WorkComment => ({
  threadId: id(next++),
  commentId: id(next++),
  position: 1,
  authorRole: "teacher",
  body: "Pojasni ovo.",
  resolved: false,
  createdWindow: "2026-12-01T23:35:00.000Z",
  anchors: [],
  node: null,
  suggestion: null,
  ...more,
});
const reply = (to: WorkComment, position: number, more: Partial<WorkComment> = {}) =>
  comment({ threadId: to.threadId, position, authorRole: "student", ...more });

function render(list?: readonly WorkComment[], nodes: unknown[] = NODES, sources: unknown[] = []) {
  const docx = renderWorkDocx({
    body: JSON.stringify({ schemaVersion: 5, sources, nodes }),
    revision: 1,
    savedAt: "2026-12-01T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    citations: styledCitations("fpzg", undefined),
    ...(list && { comments: { list, labels: merlinHr.exportComments } }),
  });
  if (docx.status !== "rendered") throw new Error(docx.reason);
  return docx;
}

/** The parts of the file; the writer stores them without compression. */
function partsOf(list: readonly WorkComment[], nodes?: unknown[], sources?: unknown[]) {
  const text = Buffer.from(render(list, nodes, sources).bytes).toString("utf8");
  const part = (root: string) =>
    new RegExp(`<${root}[ >].*?</${root}>`, "su").exec(text)?.[0] ?? "";
  return {
    body: part("w:document"),
    comments: part("w:comments"),
    extended: part("w15:commentsEx"),
    all: text,
  };
}

/** The text between the tags. */
const plain = (xml: string) =>
  [...xml.matchAll(/(?:^|>)([^<>]+)/gu)].map(([, text]) => text).join("");
/** The text between the edges of a comment. */
function marked(body: string, comment: number): string {
  const from = body.indexOf(`<w:commentRangeStart w:id="${comment}"/>`);
  const to = body.indexOf(`<w:commentRangeEnd w:id="${comment}"/>`);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  expect(body.split(`<w:commentReference w:id="${comment}"/>`)).toHaveLength(2);
  return plain(body.slice(from, to));
}
const textsOf = (comments: string) =>
  [...comments.matchAll(/<w:comment .*?<\/w:comment>/gsu)].map(([one]) =>
    [...one.matchAll(/<w:p[ >].*?<\/w:p>/gsu)].map(([line]) => plain(line)),
  );
/** Every opened tag is closed in its order. */
function wellFormed(xml: string): boolean {
  const open: string[] = [];
  for (const [, close, name, self] of xml.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/gu)) {
    if (close) {
      if (open.pop() !== name) return false;
    } else if (!self) open.push(name!);
  }
  return open.length === 0;
}

describe("ED-POB-58: comments in the Word export", () => {
  it("marks exactly the quoted text, also across formatting", () => {
    const { body, comments, all } = partsOf([
      comment({ anchors: [anchorOf(2, TEXT, "dio, drugi")] }),
    ]);
    expect(marked(body, 0)).toBe("dio, drugi");
    expect(plain(body)).toContain(TEXT);
    expect(textsOf(comments)).toEqual([["Pojasni ovo."]]);
    expect(comments).toContain('w:author="Nastavnik"');
    // 23.35 UTC is half past midnight of the next day in Croatia.
    expect(comments).toContain('w:date="2026-12-02T00:35:00Z"');
    expect(all).toContain('PartName="/word/comments.xml"');
    expect(all).toContain('PartName="/word/commentsExtended.xml"');
    expect(all).toContain('Target="commentsExtended.xml"');
    expect([body, comments].map(wellFormed)).toEqual([true, true]);
  });

  it("marks overlapping comments and the same text twice", () => {
    const { body } = partsOf([
      comment({ anchors: [anchorOf(2, TEXT, "Prvi dio, drugi")] }),
      comment({ anchors: [anchorOf(2, TEXT, "drugi dio")] }),
      comment({ anchors: [anchorOf(2, TEXT, "drugi dio")] }),
    ]);
    expect([0, 1, 2].map((n) => marked(body, n))).toEqual([
      "Prvi dio, drugi",
      "drugi dio",
      "drugi dio",
    ]);
  });

  it("finds a moved text, and quotes a text that is gone or cannot be told apart", () => {
    const moved = anchorOf(2, `Novo. ${TEXT}`, "drugi kraj");
    const gone = anchorOf(2, "Obrisana rečenica.", "Obrisana");
    const twice = { ...anchorOf(2, "drugi", "drugi"), startHint: 90, endHint: 95 };
    const { body, comments } = partsOf([
      comment({ anchors: [moved] }),
      comment({ anchors: [gone] }),
      comment({ anchors: [twice] }),
    ]);
    expect(marked(body, 0)).toBe("drugi kraj");
    expect([marked(body, 1), marked(body, 2)]).toEqual([TEXT, TEXT]);
    expect(textsOf(comments)).toEqual([
      ["Pojasni ovo."],
      ["O tekstu: Obrisana", "Pojasni ovo."],
      ["O tekstu: drugi", "Pojasni ovo."],
    ]);
  });

  it("stands on a heading, a code block, one paragraph of a box and the caption of a table", () => {
    const node = (n: number, quote: string) => comment({ node: { nodeId: id(n), quote } });
    const { body, comments } = partsOf([
      comment({ anchors: [anchorOf(1, "Uvod rada", "rada")] }),
      comment({ anchors: [anchorOf(7, "Drugi redak okvira", "redak")] }),
      node(4, "x = 1"),
      node(8, "Popis primjera"),
    ]);
    expect([marked(body, 0), marked(body, 1)]).toEqual(["rada", "redak"]);
    expect(body.indexOf("Prvi redak okvira")).toBeLessThan(
      body.indexOf('<w:commentRangeStart w:id="1"/>'),
    );
    expect(marked(body, 2)).toContain("x = 1");
    expect(marked(body, 3)).toContain("Popis primjera");
    expect(textsOf(comments).flat()).toEqual(Array(4).fill("Pojasni ovo."));
    expect(wellFormed(body)).toBe(true);
  });

  it("stands on the number of a table without a title", () => {
    const untitled = { ...NODES[5], title: undefined };
    const { body } = partsOf(
      [comment({ node: { nodeId: id(8), quote: "A B" } })],
      [JSON.parse(JSON.stringify(untitled))],
    );
    expect(marked(body, 0)).toBe("Tablica 1.");
    expect(wellFormed(body)).toBe(true);
  });

  it("puts a general comment, a page break and a paragraph that is gone on the work", () => {
    const { body, comments } = partsOf([
      comment(),
      comment({ node: { nodeId: id(3), quote: "" } }),
      comment({ anchors: [anchorOf(99, "Nestali odlomak", "Nestali")] }),
      comment({ node: { nodeId: id(98), quote: "Nestala slika" } }),
    ]);
    const first = marked(body, 0);
    expect([1, 2, 3].map((n) => marked(body, n))).toEqual([first, first, first]);
    expect(body.indexOf("commentRangeStart")).toBeLessThan(body.indexOf("Uvod rada"));
    expect(textsOf(comments)).toEqual([
      ["Pojasni ovo."],
      ["Pojasni ovo."],
      ["O tekstu: Nestali", "Pojasni ovo."],
      ["O tekstu: Nestala slika", "Pojasni ovo."],
    ]);
  });

  it("repeats a comment at its further places, without its answers", () => {
    const opening = comment({
      anchors: [anchorOf(2, TEXT, "Prvi dio"), anchorOf(1, "Uvod rada", "Uvod")],
    });
    const { body, comments } = partsOf([opening, reply(opening, 2, { body: "Hoću." })]);
    expect([0, 1, 2].map((n) => marked(body, n))).toEqual(["Prvi dio", "Prvi dio", "Uvod"]);
    expect(textsOf(comments)).toEqual([["Pojasni ovo."], ["Hoću."], ["Pojasni ovo."]]);
  });

  it("keeps the answers under their comment and marks a resolved thread", () => {
    const opening = comment({ resolved: true });
    const { comments, extended } = partsOf([
      reply(opening, 3, { body: "Treći.", resolved: true }),
      opening,
      reply(opening, 2, { body: "Drugi.", resolved: true }),
      comment(),
    ]);
    expect(textsOf(comments)).toEqual([["Pojasni ovo."], ["Drugi."], ["Treći."], ["Pojasni ovo."]]);
    expect(comments.match(/w:author="[^"]+"/gu)).toEqual([
      'w:author="Nastavnik"',
      'w:author="Student"',
      'w:author="Student"',
      'w:author="Nastavnik"',
    ]);
    expect([...extended.matchAll(/<w15:commentEx (.*?)\/>/gu)].map(([, one]) => one)).toEqual([
      'w15:paraId="00000001" w15:done="1"',
      'w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="1"',
      'w15:paraId="00000003" w15:paraIdParent="00000001" w15:done="1"',
      'w15:paraId="00000004" w15:done="0"',
    ]);
  });

  it("leaves out a deleted comment, and says only that it was deleted when it has answers", () => {
    const answered = comment({ body: null, suggestion: "tajni prijedlog" });
    const { comments } = partsOf([
      comment({ body: null }),
      answered,
      reply(answered, 2, { body: null }),
      reply(answered, 3, { body: "Ostaje." }),
    ]);
    expect(textsOf(comments)).toEqual([["Komentar je obrisan."], ["Ostaje."]]);
  });

  it("prints the suggestion, the lines and the signs of a comment as they were written", () => {
    const { comments } = partsOf([
      comment({ body: 'Prvi <b> & "drugi"\nredak', suggestion: "bolji tekst" }),
      comment({ suggestion: "" }),
    ]);
    expect(textsOf(comments)).toEqual([
      ["Prvi &lt;b&gt; &amp; &quot;drugi&quot;", "redak", "Prijedlog: bolji tekst"],
      ["Pojasni ovo.", "Prijedlog: obrisati označeni tekst."],
    ]);
    expect(wellFormed(comments)).toBe(true);
  });

  it("stands on its own image of a group, and on the right block after the group", () => {
    const picture = (n: number, title: string, group?: object) => ({
      type: "image",
      id: id(n),
      title,
      widthPercent: 100,
      align: "center",
      landscape: false,
      ...(group && { group }),
    });
    const group = { id: id(90), columns: 2, title: "Dva pogleda" };
    const { body } = partsOf(
      [
        comment({ node: { nodeId: id(12), quote: "Straga" } }),
        comment({ node: { nodeId: id(13), quote: "Sama" } }),
        comment({ anchors: [anchorOf(14, "Tekst iza slika.", "iza slika")] }),
      ],
      [
        picture(11, "Sprijeda", group),
        picture(12, "Straga", group),
        picture(13, "Sama"),
        { type: "paragraph", id: id(14), children: [word("Tekst iza slika.")] },
      ],
    );
    expect(marked(body, 0)).toContain("(b) Straga");
    expect(marked(body, 0)).not.toMatch(/Sprijeda|Dva pogleda/u);
    expect(marked(body, 1)).toContain("Slika 2. Sama");
    expect(marked(body, 2)).toBe("iza slika");
    expect(wellFormed(body)).toBe(true);
  });

  it("stands on a block of an appendix, which follows the literature", () => {
    const source = { id: id(80), type: "book", title: "Knjiga o primjerima", year: 2020 };
    const nodes = [
      {
        type: "paragraph",
        id: id(21),
        children: [word("Tvrdnja "), { type: "citation", sourceId: id(80) }],
      },
      { type: "heading", id: id(22), level: 1, appendix: true, children: [word("Upitnik")] },
      { type: "paragraph", id: id(23), children: [word("Pitanje u prilogu.")] },
    ];
    const { body } = partsOf(
      [
        comment({ anchors: [anchorOf(23, "Pitanje u prilogu.", "u prilogu")] }),
        comment({ node: { nodeId: id(22), quote: "Upitnik" } }),
      ],
      nodes,
      [source],
    );
    expect(body.indexOf("Knjiga o primjerima")).toBeGreaterThan(-1);
    expect(body.indexOf("Knjiga o primjerima")).toBeLessThan(body.lastIndexOf("Upitnik"));
    expect(marked(body, 0)).toBe("u prilogu");
    expect(marked(body, 1)).toContain("Upitnik");
  });

  it("does not repeat the index entry of a term it begins or ends in", () => {
    const nodes = [
      {
        type: "paragraph",
        id: id(31),
        children: [word("Pojam "), word("demokratski deficit", [{ type: "indexTerm" }])],
      },
    ];
    const entries = (body: string) => body.split(" XE &quot;demokratski deficit&quot;").length - 1;
    expect(entries(partsOf([], nodes).body)).toBe(1);
    const { body } = partsOf(
      [comment({ anchors: [anchorOf(31, "Pojam demokratski deficit", "demokratski")] })],
      nodes,
    );
    expect(marked(body, 0)).toBe("demokratski");
    expect(entries(body)).toBe(1);
  });

  it("gives the bytes of the usual export without a comment to print", () => {
    const usual = render();
    for (const list of [[], [comment({ body: null })]]) expect(render(list)).toEqual(usual);
  });

  it("changes the file, not the fingerprint of the text", () => {
    const usual = render();
    const list = [comment({ anchors: [anchorOf(2, TEXT, "Prvi")] })];
    const commented = render(list);
    expect(commented.snapshotSha256).toBe(usual.snapshotSha256);
    expect(Buffer.from(commented.bytes).equals(usual.bytes)).toBe(false);
    expect(Buffer.from(render(list).bytes).equals(commented.bytes)).toBe(true);
  });
});
