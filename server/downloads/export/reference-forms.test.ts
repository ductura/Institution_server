import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { NodeId, PageSetup, RichDocument } from "../../domain/index.ts";
import { captionLists } from "./caption-lists.ts";
import { buildExportModel, renderDocx, renderOdt, type ExportCover } from "./index.ts";

const LABELS = merlinHr.exportLabels;
const COVER: ExportCover = {
  institution: "Ustanova",
  unit: "",
  workType: "",
  student: "Demo Student",
  mentor: "",
};
type Form = "short" | "number" | "page" | undefined;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NodeId;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const ref = (n: number, form?: Form) => ({
  type: "crossReference",
  targetId: id(n),
  ...(form === undefined ? {} : { form }),
});
const paragraph = (n: number, ...children: object[]) => ({
  type: "paragraph",
  id: id(n),
  children: children.length > 0 ? children : [text(`Odlomak ${n}`)],
});
const table = (n: number) => ({
  type: "table",
  id: id(n),
  title: "Prinos",
  rows: [["a"]],
  header: false,
  stripes: false,
  landscape: false,
});
const note = (n: number | undefined, value: string) => ({
  type: "footnote",
  text: value,
  ...(n === undefined ? {} : { id: id(n) }),
});

const HEADING = 2;
const TABLE = 3;
const FORMULA = 4;
const BOX = 5;
const LISTING = 6;
const NOTE = 7;
const APPENDIX = 8;
const targets = [
  { type: "heading", id: id(HEADING), level: 1, children: [text("Metode")] },
  table(TABLE),
  { type: "formula", id: id(FORMULA), tex: "a+b" },
  {
    type: "box",
    id: id(BOX),
    kind: "theorem",
    children: [{ type: "paragraph", id: id(20), children: [text("Tvrdnja")] }],
  },
  { type: "codeBlock", id: id(LISTING), caption: "Zbroj", children: [text("x = 1")] },
  paragraph(21, text("Prva"), note(undefined, "Bez oznake"), text(" druga"), note(NOTE, "Cilj")),
  { type: "heading", id: id(APPENDIX), level: 1, appendix: true, children: [text("Upitnik")] },
];
const work = (...references: object[]) =>
  ({
    schemaVersion: 5,
    sources: [],
    nodes: [paragraph(1, ...references), ...targets],
  }) as unknown as RichDocument;

const model = (doc: RichDocument, layout?: PageSetup["layout"]) =>
  buildExportModel(doc, LABELS, { kind: "legacy" }, layout);

/** One file of the deterministic (uncompressed) ZIP. */
function part(bytes: Uint8Array, name: string): string {
  const zip = Buffer.from(bytes);
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 30, at + 30 + nameLength) === name)
      return zip.toString("utf8", start, start + size);
    at = start + size;
  }
  throw new Error(`no ${name}`);
}
const word = (doc: RichDocument) => part(renderDocx(model(doc), COVER), "word/document.xml");
const odt = (doc: RichDocument) => part(renderOdt(model(doc), COVER), "content.xml");
const plain = (xml: string) => xml.split(/<[^>]+>/u).join("");

/** What a writer without fields prints for one reference. */
function printed(n: number, form: Form, layout?: PageSetup["layout"]): string {
  const [first] = model(work(ref(n, form)), layout).blocks;
  return first?.kind === "paragraph" ? first.runs.map((run) => run.text).join("") : "";
}
/** What the Word bookmark covers, as plain text. */
function covered(xml: string, name: string): string {
  const start = new RegExp(`<w:bookmarkStart w:id="(\\d+)" w:name="${name}"/>`, "u").exec(xml)!;
  const from = start.index + start[0].length;
  return plain(xml.slice(from, xml.indexOf(`<w:bookmarkEnd w:id="${start[1]}"/>`, from)));
}
function coveredInOdt(xml: string, name: string): string {
  const open = `<text:bookmark-start text:name="${name}"/>`;
  const from = xml.indexOf(open) + open.length;
  return plain(xml.slice(from, xml.indexOf(`<text:bookmark-end text:name="${name}"/>`, from)));
}

const FORMS = [undefined, "short", "number"] as const;
const PRINTED: readonly [string, number, readonly [string, string, string]][] = [
  ["a heading", HEADING, ["1", "pogl. 1", "1"]],
  ["a table", TABLE, ["Tablica 1", "tab. 1", "1"]],
  ["a formula", FORMULA, ["(1)", "(1)", "1"]],
  ["a box", BOX, ["Teorem 1", "Teorem 1", "1"]],
  ["a listing", LISTING, ["Ispis 1", "isp. 1", "1"]],
  ["a footnote", NOTE, ["bilješka 2", "bilj. 2", "2"]],
  ["an appendix", APPENDIX, ["Prilog A", "Prilog A", "A"]],
];

describe("forms of a cross reference in an export", () => {
  it.each(PRINTED)("prints %s in the full and short form and as a number", (_, n, expected) => {
    expect(FORMS.map((form) => printed(n, form))).toEqual(expected);
  });

  it("names a heading without a number by its title in every form", () => {
    const doc = {
      schemaVersion: 5,
      sources: [],
      nodes: [
        paragraph(1, ref(9), text("|"), ref(9, "short"), text("|"), ref(9, "number")),
        { type: "heading", id: id(9), level: 1, children: [text("Sadržaj")] },
      ],
    } as unknown as RichDocument;
    const [first] = model(doc, {
      numberStart: "all",
      numberPosition: "center",
      romanFront: false,
    } as PageSetup["layout"]).blocks;
    expect(first?.kind === "paragraph" && first.runs.map((run) => run.text).join("")).toBe(
      "Sadržaj|Sadržaj|Sadržaj",
    );
  });

  it("leaves a missing target marked in every form", () => {
    for (const form of [undefined, "short", "number", "page"] as const)
      expect(printed(99, form)).toBe("[?]");
  });

  it("points every number field of Word and ODT to exactly that number", () => {
    for (const [, n, [, , number]] of PRINTED) {
      const xml = word(work(ref(n, "number")));
      const field = /w:instr="(REF|NOTEREF) (_Ref\d+) \\h"/u.exec(xml)!;
      if (n === NOTE) {
        expect(field[1]).toBe("NOTEREF");
        expect(xml).toMatch(
          new RegExp(`w:name="${field[2]}"/><w:r>.{0,90}<w:footnoteReference w:id="2"/>`, "u"),
        );
        expect(odt(work(ref(n, "number")))).toContain(
          '<text:note-ref text:note-class="footnote" text:reference-format="text" text:ref-name="ftn2">2</text:note-ref>',
        );
        continue;
      }
      expect(covered(xml, field[2]!)).toBe(number);
      const content = odt(work(ref(n, "number")));
      const name = /text:reference-format="text" text:ref-name="([^"]+)"/u.exec(content)![1]!;
      expect(coveredInOdt(content, name)).toBe(number);
    }
  });

  it("prints a page as a field with its word, also for a heading and a footnote", () => {
    for (const [, n] of PRINTED) {
      const xml = word(work(ref(n, "page")));
      const field =
        /<w:t xml:space="preserve">na str\. <\/w:t><\/w:r><w:fldSimple w:instr="PAGEREF (_Ref\d+) \\h" w:dirty="true">/u.exec(
          xml,
        )!;
      expect(xml).toContain(`w:name="${field[1]}"`);
      const content = odt(work(ref(n, "page")));
      const name =
        /na str\. <text:(?:bookmark|note)-ref [^>]*text:reference-format="page" text:ref-name="([^"]+)"/u.exec(
          content,
        )![1]!;
      expect(content).toMatch(new RegExp(`text:(?:name|id)="${name}"`, "u"));
    }
    expect(printed(TABLE, "page")).toBe("Tablica 1");
  });

  it("points to the number also where a list of captions counts it", () => {
    const own = model(work(ref(TABLE, "number"), ref(FORMULA, "number")));
    const lists = captionLists(own.blocks, ["tables", "formulas"], LABELS.lists);
    const content = part(renderOdt(own, COVER, undefined, undefined, lists), "content.xml");
    const names = [...content.matchAll(/reference-format="text" text:ref-name="([^"]+)"/gu)];
    expect(names.map((m) => coveredInOdt(content, m[1]!))).toEqual(["1", "1"]);
    expect(content).toMatch(new RegExp(`text:name="${names[0]![1]}"/><text:sequence `, "u"));
  });

  it("gives every bookmark one name and one number", () => {
    const all = PRINTED.flatMap(([, n]) =>
      ([undefined, "short", "number", "page"] as const).map((form) => ref(n, form)),
    );
    const marks = [
      ...word(work(...all)).matchAll(/<w:bookmarkStart w:id="(\d+)" w:name="([^"]+)"/gu),
    ];
    expect(new Set(marks.map((m) => m[1])).size).toBe(marks.length);
    expect(new Set(marks.map((m) => m[2])).size).toBe(marks.length);
    expect(marks.length).toBeGreaterThan(10);
  });

  it("writes no new bookmark for a work that uses only the full form", () => {
    const full = work(ref(HEADING), ref(TABLE), ref(FORMULA), ref(APPENDIX));
    for (const xml of [word(full), odt(full)]) expect(xml).not.toMatch(/_Ref[579]\d{5}/u);
  });
});

describe("a caption inside an appendix", () => {
  const work = (...references: object[]) =>
    ({
      schemaVersion: 5,
      sources: [],
      nodes: [
        paragraph(1, ...references),
        { type: "heading", id: id(2), level: 1, appendix: true, children: [text("Upitnik")] },
        table(3),
        { type: "formula", id: id(4), tex: "a+b" },
      ],
    }) as unknown as RichDocument;

  it("keeps the letter of the appendix in every form", () => {
    const print = (n: number, form: Form) => {
      const [first] = model(work(ref(n, form))).blocks;
      return first?.kind === "paragraph" ? first.runs.map((run) => run.text).join("") : "";
    };
    expect(FORMS.map((form) => print(3, form))).toEqual(["Tablica A1", "tab. A1", "A1"]);
    expect(FORMS.map((form) => print(4, form))).toEqual(["(A1)", "(A1)", "A1"]);
  });

  it("covers the letter with the bookmark of the number", () => {
    const doc = work(ref(3, "number"), ref(4, "number"));
    const names = (xml: string, at: RegExp) => [...xml.matchAll(at)].map((m) => m[1]!);
    const inWord = word(doc);
    const fields = names(inWord, /w:instr="REF (_Ref\d+) /gu);
    expect(fields.map((name) => covered(inWord, name))).toEqual(["A1", "A1"]);
    const inOdt = odt(doc);
    const refs = names(inOdt, /<text:bookmark-ref [^>]*text:ref-name="([^"]+)"/gu);
    expect(refs.map((name) => coveredInOdt(inOdt, name))).toEqual(["A1", "A1"]);
  });
});

it("prints a field of a work that also refers to a footnote", () => {
  const doc = work(ref(NOTE), text(" "), { type: "field", field: "title" });
  const facts = { title: "Naslov rada" };
  const [first] = buildExportModel(doc, LABELS, { kind: "legacy" }, undefined, facts).blocks;
  expect(first?.kind === "paragraph" && first.runs.map((run) => run.text).join("")).toBe(
    "bilješka 2 Naslov rada",
  );
});
