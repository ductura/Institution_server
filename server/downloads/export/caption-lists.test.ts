import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { captionListsOf, CAPTION_LISTS } from "./caption-lists.ts";
import { renderWorkDocx, renderWorkOdt, type WorkDocxInput } from "./index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const heading = (n: number, value: string) => ({
  type: "heading",
  id: id(n),
  level: 1,
  children: [text(value)],
});
const listing = (n: number, caption: string) => ({
  type: "codeBlock",
  id: id(n),
  caption,
  children: [text("x = 1")],
});
const table = {
  type: "table",
  id: id(20),
  title: "Izmisljeni prihodi",
  rows: [["a", "b"]],
  header: false,
  stripes: false,
  landscape: false,
  columnWidths: [100, 100],
};
const NODES = [
  heading(1, "Uvod"),
  listing(2, "Prvi <ispis>"),
  table,
  { type: "formula", id: id(3), tex: "x^2" },
  listing(4, "Drugi ispis"),
];
const input = (
  nodes: unknown[],
  lists?: WorkDocxInput["lists"],
  schemaVersion = 5,
): WorkDocxInput => ({
  body: JSON.stringify({ schemaVersion, sources: [], nodes }),
  revision: 3,
  savedAt: "2026-12-25T10:00:00.000Z",
  labels: merlinHr.exportLabels,
  citations: { kind: "styled", style: "fpzg" },
  ...(lists && { lists }),
});

type File = ReturnType<typeof renderWorkDocx> | ReturnType<typeof renderWorkOdt>;
function rendered(file: File) {
  if (file.status !== "rendered") throw new Error(file.status);
  return file;
}
const part = (file: File, name: string) =>
  Buffer.from(unzipStored(rendered(file).bytes).get(name)!).toString("utf8");
const word = (of: WorkDocxInput) => part(renderWorkDocx(of), "word/document.xml");
const odt = (of: WorkDocxInput) => part(renderWorkOdt(of), "content.xml");

describe("ED-POB-129-SRV: lists of captions", () => {
  it("prints each asked list as a TOC field over its SEQ captions", () => {
    const xml = word(input(NODES, CAPTION_LISTS));
    for (const label of ["listing", "table"] as const) {
      const sequence = merlinHr.exportLabels[label];
      expect(xml).toContain(`TOC \\h \\z \\c "${sequence}"`);
      expect(xml).toContain(`SEQ ${sequence} `);
    }
    expect(xml.match(/TOC \\h \\z \\c /g)).toHaveLength(3);
    for (const title of ["Popis tablica", "Popis ispisa", "Popis jednadžbi"])
      expect(xml).toContain(title);
    expect(xml).not.toContain("Popis slika");
    expect(xml.indexOf("Popis tablica")).toBeLessThan(xml.indexOf("Popis ispisa"));
    for (const anchor of xml.matchAll(/PAGEREF (_Ref\d+) /g))
      expect(xml).toContain(`w:name="${anchor[1]}"`);
  });

  it("writes real ODT indexes whose sequences are declared and used", () => {
    const xml = odt(input(NODES, CAPTION_LISTS));
    expect(xml.match(/<text:table-index /g)).toHaveLength(1);
    expect(xml.match(/<text:illustration-index /g)).toHaveLength(2);
    for (const [, name] of xml.matchAll(/text:caption-sequence-name="([^"]+)"/g)) {
      expect(xml).toContain(
        `<text:sequence-decl text:display-outline-level="0" text:name="${name}"`,
      );
      expect(xml).toMatch(new RegExp(`<text:sequence [^>]*text:name="${name}"`));
    }
    expect(xml).toContain("Prvi &lt;ispis&gt;");
  });

  it("puts a list under the student's own heading, without a second title", () => {
    const own = [...NODES, heading(5, "Popis ispisa:")];
    for (const xml of [word(input(own, ["listings"])), odt(input(own, ["listings"]))]) {
      expect(xml.match(/>Popis ispisa</g)).toBeNull();
      expect(xml.indexOf("Popis ispisa:")).toBeLessThan(xml.lastIndexOf("Drugi ispis"));
    }
  });

  it("starts the lists on a page after the cover", () => {
    const xml = odt(input(NODES, ["tables", "listings"]));
    const style = xml.match(/<text:p text:style-name="([^"]+)">Popis tablica</)?.[1];
    expect(style).toBeDefined();
    expect(xml).toMatch(
      new RegExp(
        `<style:style style:name="${style}"[^>]*>(?:(?!</style:style>).)*fo:break-before="page"`,
      ),
    );
  });

  it("keeps our title, or none, when Writer updates an index", () => {
    const template = "<text:index-title-template";
    expect(odt(input(NODES, ["tables"]))).toContain(`${template}>Popis tablica<`);
    const own = [...NODES, heading(5, "Popis ispisa")];
    expect(odt(input(own, ["listings"]))).toContain(`${template}/>`);
  });

  it("lists a group of pictures once, by its own caption", () => {
    const picture = (n: number) => ({
      type: "image",
      id: id(n),
      widthPercent: 100,
      align: "center",
      landscape: false,
      title: `Pogled ${n}`,
      group: { id: id(30), columns: 2, title: "Izmisljeni pogledi" },
    });
    const of = input([heading(1, "Uvod"), picture(31), picture(32)], ["figures"]);
    for (const xml of [word(of), odt(of)]) {
      const list = xml.slice(xml.indexOf("Popis slika"));
      expect(list).toContain("Izmisljeni pogledi");
      expect(xml).toContain("Popis slika");
    }
    expect(word(of).match(/PAGEREF _Ref\d+ /g)).toHaveLength(1);
  });

  it("keeps the bytes and the snapshot of an export without lists", () => {
    for (const render of [renderWorkDocx, renderWorkOdt]) {
      const plain = rendered(render(input(NODES)));
      expect(rendered(render(input(NODES, [])))).toEqual(plain);
      const listed = rendered(render(input(NODES, ["tables"])));
      expect(listed.snapshotSha256).toBe(plain.snapshotSha256);
      expect(listed.bytes).not.toEqual(plain.bytes);
    }
  });

  it("leaves out a list with nothing to count, and every list before v5", () => {
    const none = [heading(1, "Uvod")];
    const paragraph = [{ type: "paragraph", id: id(9), children: [text("t")] }];
    for (const of of [
      { nodes: none, version: 5 },
      { nodes: paragraph, version: 4 },
    ]) {
      expect(renderWorkDocx(input(of.nodes, CAPTION_LISTS, of.version))).toEqual(
        renderWorkDocx(input(of.nodes, undefined, of.version)),
      );
      expect(renderWorkOdt(input(of.nodes, CAPTION_LISTS, of.version))).toEqual(
        renderWorkOdt(input(of.nodes, undefined, of.version)),
      );
    }
  });

  it("reads the query value closed", () => {
    const of = (query: string) => captionListsOf(new URLSearchParams(query));
    expect(of("")).toEqual([]);
    expect(of("lists=formulas,tables")).toEqual(["tables", "formulas"]);
    for (const bad of ["lists=", "lists=a", "lists=tables,tables", "lists=tables&lists=figures"])
      expect(of(bad)).toBe("invalid");
  });
});

describe("ED-POB-130: the list of appendices", () => {
  const appendix = (n: number, value: string) => ({ ...heading(n, value), appendix: true });
  const work = [
    heading(1, "Uvod"),
    appendix(2, 'Upitnik "A" \\ <1>'),
    { ...heading(3, "Pitanja"), level: 2 },
    appendix(4, "Tablice"),
  ];

  it("Word: a TOC over hidden TC fields of the headings that open an appendix", () => {
    const xml = word(input(work, ["appendices"]));
    expect(xml).toContain("TOC \\h \\z \\f p <");
    expect(xml).toContain(">Popis priloga<");
    expect(xml.match(/ TC "/g)).toHaveLength(2);
    expect(xml).toContain('TC "Prilog A Upitnik \\&quot;A\\&quot; \\\\ &lt;1&gt;" \\f p \\l 1 ');
    expect(xml).toContain("Prilog B Tablice</w:t></w:r></w:hyperlink>");
    for (const anchor of xml.matchAll(/PAGEREF (_Ref\d+) /g))
      expect(xml).toContain(`w:name="${anchor[1]}"`);
  });

  it("ODT: a user index over marks in those headings", () => {
    const xml = odt(input(work, ["appendices"]));
    expect(xml.match(/<text:user-index /g)).toHaveLength(1);
    expect(xml.match(/<text:user-index-mark [^>]*text:index-name="Popis priloga"/g)).toHaveLength(
      2,
    );
    expect(xml).toContain("<text:p>Prilog B Tablice</text:p>");
  });

  it("marks nothing when the list is not asked for, and is left out without an appendix", () => {
    for (const xml of [word(input(work, ["tables"])), odt(input(work, ["tables"]))])
      expect(xml).not.toMatch(/ TC "|user-index/);
    expect(word(input(NODES, ["appendices"]))).not.toContain("Popis priloga");
  });
});
