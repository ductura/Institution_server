// ED-POB-123-SRV (docs/contracts/document-schema-v5.md §2.22): the sections of the student in Word.
// Every value is invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { A4_PAGE, renderWorkDocx, type PageSetup } from "./index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value });
const field = (type: string) => ({ type });
const heading = (n: number, title: string, section?: object, level = 1) => ({
  type: "heading",
  id: uuid(n),
  level,
  children: [{ ...text(title), marks: [] }],
  ...(section && { section }),
});
const paragraph = (n: number, value: string) => ({
  type: "paragraph",
  id: uuid(n),
  children: [{ ...text(value), marks: [] }],
});
const wide = (n: number) => ({
  type: "table",
  id: uuid(n),
  rows: [
    ["Grad", "Udio"],
    ["Osijek", "12"],
  ],
  header: true,
  stripes: true,
  landscape: true,
});
const LAYOUT: PageSetup = {
  ...A4_PAGE,
  layout: { numberStart: "intro", numberPosition: "right", romanFront: false },
};

function filesOf(pageSetup: PageSetup, ...nodes: object[]): Map<string, string> {
  const result = renderWorkDocx({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }),
    revision: 7,
    savedAt: "2027-01-01T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
    pageSetup,
  });
  if (result.status !== "rendered") throw new Error(result.reason);
  return new Map(
    [...unzipStored(result.bytes)].map(([name, data]) => [
      name,
      Buffer.from(data).toString("utf8"),
    ]),
  );
}
const sectionsOf = (files: Map<string, string>) =>
  files.get("word/document.xml")!.match(/<w:sectPr>.*?<\/w:sectPr>/gu) ?? [];
/** The text of the header or footer one section prints on a kind of page; null without a reference. */
function printed(files: Map<string, string>, section: string, kind: string, page: string) {
  const id = new RegExp(`<w:${kind}Reference w:type="${page}" r:id="(\\w+)"/>`, "u").exec(section);
  if (!id) return null;
  const rels = files.get("word/_rels/document.xml.rels")!;
  const target = new RegExp(`Id="${id[1]}"[^>]*Target="([^"]+)"`, "u").exec(rels)![1]!;
  expect(files.get("[Content_Types].xml")).toContain(`/word/${target}`);
  const parts = files
    .get(`word/${target}`)!
    .matchAll(/<w:fldSimple w:instr="([^"]+)"\/>|<w:tab\/>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>/gu);
  return [...parts].map(([, code, text]) => (code ? `{${code}}` : (text ?? "|"))).join("");
}

describe("a work without sections", () => {
  it.each([
    [
      "the page of the faculty",
      LAYOUT,
      "d4cdce4ddbd9029480dc479a863755198a3b8d60a8833b811e030df60f0e2767",
    ],
    [
      "the page without the faculty",
      A4_PAGE,
      "dd03594b7884975ead0952078858da790c792aaa513712e89d4615c826fddc09",
    ],
  ])("is written with the bytes of the code before them, on %s", (_name, page, sha) => {
    // Computed by the export at 36316476d; recomputed when the title of the work went into
    // docProps/core.xml, the one part that differs from it.
    const files = filesOf(
      page,
      heading(1, "Sažetak"),
      wide(2),
      heading(3, "Uvod"),
      paragraph(4, "Tekst."),
      wide(5),
      paragraph(6, "Kraj."),
    );
    const all = [...files].map(([name, xml]) => `${name}\n${xml}`).join("\n");
    expect(createHash("sha256").update(all).digest("hex")).toBe(sha);
  });
});

describe.each([
  ["with the faculty's page", LAYOUT],
  ["without it", A4_PAGE],
])("the sections of the student %s", (_name, page) => {
  const running = {
    headers: {
      default: { left: [field("chapter")], right: [text("Radni & naslov")] },
      first: {},
    },
    footers: {
      default: {
        center: [text("Stranica "), field("pageNumber"), text(" od "), field("pageCount")],
      },
    },
  };

  it("have their own headers and footers, and the next one goes on with them", () => {
    const files = filesOf(
      page,
      heading(1, "Uvod"),
      heading(2, "Metode", running),
      paragraph(3, "Tekst."),
      heading(4, "Rasprava", { gutter: 284 }),
    );
    const own = sectionsOf(files).slice(-2);
    for (const section of own) {
      expect(printed(files, section, "header", "default")).toBe("{STYLEREF 1}|Radni &amp; naslov");
      expect(printed(files, section, "header", "first")).toBe("");
      const footer = "Stranica {PAGE} od {NUMPAGES}";
      expect(printed(files, section, "footer", "default")).toBe(footer);
      // The first page has no footer of its own, so it has the one of the others.
      expect(printed(files, section, "footer", "first")).toBe(footer);
      expect(section).toContain("<w:titlePg/>");
    }
    expect(own.map((s) => /w:gutter="(\d+)"/u.exec(s)![1])).toEqual(["0", "284"]);
    // The place on the right moves with the width of the text.
    const stops = [...files].flatMap(([name, xml]) =>
      name.startsWith("word/header") ? (/w:val="right" w:pos="(\d+)"/u.exec(xml)?.[1] ?? []) : [],
    );
    expect(stops).toEqual(["9070", "8786"]);
    // The section before has nothing of this.
    expect(printed(files, sectionsOf(files).at(-3)!, "header", "default")).toBeNull();
  });

  it("name the even pages in every section once one of them has its own", () => {
    const files = filesOf(
      page,
      heading(1, "Uvod", { headers: { default: { left: [text("Svuda")] } } }),
      heading(2, "Metode", {
        headers: { default: { right: [text("Neparna")] }, even: { left: [text("Parna")] } },
      }),
    );
    const [one, two] = sectionsOf(files).slice(-2) as [string, string];
    expect(printed(files, one, "header", "even")).toBe("Svuda");
    expect(printed(files, two, "header", "default")).toBe("Neparna");
    expect(printed(files, two, "header", "even")).toBe("Parna");
    expect(files.get("word/settings.xml")).toContain("<w:evenAndOddHeaders/>");
    expect(files.get("word/_rels/document.xml.rels")).toContain('Target="settings.xml"');
    // Without them Word has no such switch.
    expect(filesOf(page, heading(1, "Uvod", running)).has("word/settings.xml")).toBe(false);
  });

  it("start the numbers where the student says and then only go on", () => {
    const files = filesOf(
      page,
      heading(1, "Zahvala", { pageNumbering: { format: "lowerRoman", start: 3 } }),
      heading(2, "Uvod"),
      heading(3, "Metode", { orientation: "landscape" }),
      heading(4, "Rasprava", { pageNumbering: { format: "decimal", start: 1 } }),
      wide(5),
      heading(6, "Zaključak"),
    );
    const numbers = sectionsOf(files)
      .slice(1)
      .map((s) => /<w:pgNumType[^>]*>/u.exec(s)?.[0]);
    const roman = '<w:pgNumType w:fmt="lowerRoman"/>';
    expect(numbers).toEqual([
      '<w:pgNumType w:fmt="lowerRoman" w:start="3"/>',
      // The faculty's page opens the introduction on a new page; the numbers go on.
      ...(page.layout ? [roman] : []),
      roman,
      // The orientation is inherited too, so the wide table opens no section of its own.
      '<w:pgNumType w:fmt="decimal" w:start="1"/>',
    ]);
    expect(
      sectionsOf(files)
        .slice(-2)
        .map((s) => s.includes('w:orient="landscape"')),
    ).toEqual([true, true]);
  });

  it("keep their header across a wide table, whose page is not a first page", () => {
    const files = filesOf(
      page,
      heading(1, "Metode", { ...running, gutter: 300 }),
      wide(2),
      paragraph(3, "Kraj."),
    );
    const [before, table, after] = sectionsOf(files).slice(-3) as [string, string, string];
    expect([before, table, after].map((s) => s.includes("<w:titlePg/>"))).toEqual([
      true,
      false,
      false,
    ]);
    for (const section of [table, after])
      expect(printed(files, section, "header", "default")).toBe("{STYLEREF 1}|Radni &amp; naslov");
    // A turned page is bound at its top.
    expect(table).toContain('w:top="1718"');
    expect(table).toContain('w:gutter="0"');
  });

  it("leave the chapter out of a work that has none", () => {
    const files = filesOf(
      page,
      heading(1, "Dio", { headers: { default: { left: [field("chapter")] } } }, 2),
    );
    expect(printed(files, sectionsOf(files).at(-1)!, "header", "default")).toBe("");
  });

  it("do not add an empty page before the first block", () => {
    const xml = filesOf(page, heading(1, "Uvod", running)).get("word/document.xml")!;
    expect(xml).not.toContain('<w:br w:type="page"/>');
    expect(sectionsOf(new Map([["word/document.xml", xml]]))).toHaveLength(2);
  });
});

it("keeps the footer of the faculty until the student sets another", () => {
  const files = filesOf(
    LAYOUT,
    heading(1, "Uvod"),
    heading(2, "Metode", { headers: { default: { left: [text("Naslov")] } } }),
    heading(3, "Rasprava", { footers: {} }),
  );
  expect(
    sectionsOf(files)
      .slice(1)
      .map((s) => printed(files, s, "footer", "default")),
  ).toEqual(["{PAGE}", "{PAGE}", ""]);
});

describe.each([
  ["with the faculty's page", LAYOUT],
  ["without it", A4_PAGE],
])("a row of a table %s", (_name, base) => {
  const page = { ...base, text: { font: "Times New Roman", halfPoints: 24, line: 360 } } as const;
  /** The most words, in steps of five, with which the row may not break over two pages. */
  function kept(section?: object): number {
    const whole = (words: number) =>
      filesOf(page, heading(1, "Uvod"), heading(2, "Prilozi", section), {
        ...wide(3),
        rows: [
          ["Ab", "Cd", "Ef", "Gh"],
          Array.from({ length: 4 }, () => Array.from({ length: words }, () => "riječ").join(" ")),
        ],
        landscape: false,
      })
        .get("word/document.xml")!
        .includes("<w:cantSplit/>");
    let words = 0;
    while (words < 160 && whole(words + 5)) words += 5;
    return words;
  }

  it("is kept whole only when it fits the page of its section", () => {
    // A taller row would lose the rest of its text in the PDF.
    const long = [text("Zaglavlje u više redaka ".repeat(8).trim())];
    const running = { default: { left: long, center: long, right: long } };
    const landscape = { orientation: "landscape" };
    const gutter = { ...landscape, gutter: 2268 };
    // The page on its side is wider and lower; the gutter and a tall header take more of it.
    const [plain, bound, tall] = [landscape, gutter, { ...landscape, headers: running }].map(kept);
    expect(plain).toBeGreaterThan(0);
    expect(plain).toBeLessThan(100);
    expect(bound).toBeLessThan(plain!);
    expect(tall).toBeLessThan(plain!);
    expect(kept({ orientation: "portrait" })).toBe(kept());
  });
});
