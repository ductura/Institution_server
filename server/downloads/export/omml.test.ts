import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { newNodeId, type CanonicalDocumentV4, type NodeId } from "../../domain/index.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";
import { MATH_NS, MAX_TEX_LENGTH, texToOmml } from "./omml.ts";

const LABELS: ExportLabels = {
  listing: "Ispis",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  license: "Licencija:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "D",
    theorem: "T",
    lemma: "L",
    corollary: "K",
    example: "P",
    remark: "N",
    proof: "Dokaz",
  },
};
const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const id = (n: number): NodeId =>
  newNodeId(() => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const t = (text: string) => ({ type: "text" as const, text, marks: [] as never });

/** Every opened element is closed in order: what Word needs to open the part at all. */
function wellFormed(xml: string): boolean {
  const stack: string[] = [];
  for (const m of xml.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (m[3] === "/") continue;
    if (m[1] === "/") {
      if (stack.pop() !== m[2]) return false;
    } else stack.push(m[2]!);
  }
  return stack.length === 0;
}

function documentXml(doc: CanonicalDocumentV4): string {
  const bytes = renderDocx(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    if (name === "word/document.xml") return new TextDecoder().decode(data);
    at += 30 + nameLength + size;
  }
  throw new Error("no document part");
}

describe("texToOmml", () => {
  it("writes a fraction, a root and scripts as Word equation objects", () => {
    const xml = texToOmml("\\frac{a}{b}+\\sqrt{x}+\\sqrt[3]{y}+z^{2}+z_{i}+z_i^2", false)!;
    expect(xml.startsWith("<m:oMath>")).toBe(true);
    expect(xml).toContain("<m:f><m:num>");
    expect(xml).toContain('<m:degHide m:val="1"/>');
    expect(xml).toContain("<m:sSup>");
    expect(xml).toContain("<m:sSub>");
    expect(xml).toContain("<m:sSubSup>");
    expect(xml).toMatch(/<m:rad><m:deg><m:r>.*3.*<\/m:r><\/m:deg>/);
    expect(wellFormed(xml)).toBe(true);
  });

  it("keeps a sum, an integral and a limit as n-ary objects with their limits", () => {
    const sum = texToOmml("\\sum_{i=0}^{n} i", true)!;
    expect(sum.startsWith("<m:oMathPara><m:oMath>")).toBe(true);
    expect(sum).toContain('<m:naryPr><m:chr m:val="∑"/>');
    expect(sum).toContain("<m:sub>");
    expect(sum).toContain("<m:sup>");
    expect(texToOmml("\\int_0^1 f", false)).toContain('<m:chr m:val="∫"/>');
    expect(texToOmml("\\lim_{x \\to 0} f", true)).toContain("<m:limLow>");
    expect(wellFormed(sum)).toBe(true);
  });

  it("writes brackets and a matrix as a delimiter around a matrix object", () => {
    const xml = texToOmml("\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}", true)!;
    expect(xml).toContain('<m:begChr m:val="("/><m:endChr m:val=")"/>');
    expect(xml.match(/<m:mr>/g)).toHaveLength(2);
    expect(xml.match(/<m:e>/g)!.length).toBeGreaterThanOrEqual(5);
    expect(wellFormed(xml)).toBe(true);
  });

  it("writes an accent, plain text and an upright function name", () => {
    expect(texToOmml("\\hat{x}", false)).toContain("<m:acc>");
    expect(texToOmml("\\text{brzina}", false)).toContain("<m:nor/>");
    expect(texToOmml("\\sin x", false)).toContain('<m:sty m:val="p"/>');
  });

  it("converts a chemical formula (mhchem \\ce)", () => {
    const xml = texToOmml("\\ce{2H2 + O2 -> 2H2O}", false)!;
    expect(xml).toContain("<m:sSub>");
    expect(xml).toContain("→");
    expect(xml).toContain("H");
    expect(wellFormed(xml)).toBe(true);
  });

  it("escapes markup in the text of a formula", () => {
    const xml = texToOmml("a < b \\& c", false)!;
    expect(xml).toContain("&lt;");
    expect(xml).not.toMatch(/<m:t[^>]*>[^<]*<[^/]/);
    expect(wellFormed(xml)).toBe(true);
  });

  it("returns the same text for the same input", () => {
    expect(texToOmml("\\frac{1}{2}", false)).toBe(texToOmml("\\frac{1}{2}", false));
  });

  it("returns null for LaTeX that cannot be read, an empty or an oversized formula", () => {
    expect(texToOmml("\\frac{1", false)).toBeNull();
    expect(texToOmml("\\nepoznatakomanda{x}", false)).toBeNull();
    expect(texToOmml("   ", false)).toBeNull();
    expect(texToOmml("x".repeat(MAX_TEX_LENGTH + 1), false)).toBeNull();
    expect(texToOmml("\\def\\a{\\a\\a}\\a", false)).toBeNull();
    expect(texToOmml("\\href{https://primjer.invalid}{x}", false)).toBeNull();
  });
});

/** The characters of each run, between brackets, with the run properties left out. */
const flat = (xml: string | null): string =>
  (xml ?? "")
    .replace(/<w:rPr>.*?<\/w:rPr>/g, "")
    .replace(/<m:r>(?:<m:rPr>.*?<\/m:rPr>)?<m:t[^>]*>(.*?)<\/m:t><\/m:r>/g, "[$1]");

describe("structure of the objects", () => {
  it("puts a subscript on the last atom of an mhchem group, base H and index 2", () => {
    expect(flat(texToOmml("\\ce{H2O}", false))).toBe(
      "<m:oMath><m:sSub><m:e>[H]</m:e><m:sub>[2]</m:sub></m:sSub>[O]</m:oMath>",
    );
    expect(flat(texToOmml("\\ce{CO2}", false))).toBe(
      "<m:oMath>[C]<m:sSub><m:e>[O]</m:e><m:sub>[2]</m:sub></m:sSub></m:oMath>",
    );
    expect(flat(texToOmml("\\ce{Fe^{3+}}", false))).toContain(
      "<m:sSup><m:e>[Fe]</m:e><m:sup>[3][+]</m:sup></m:sSup>",
    );
    expect(texToOmml("\\ce{H2SO4}", false)).not.toContain("<m:e></m:e>");
  });

  it("takes the operand of a sum into the n-ary object", () => {
    const xml = flat(texToOmml("\\sum_{i=1}^{n} i^{2} + 1", false));
    expect(xml).toContain("<m:sub>[i][=][1]</m:sub><m:sup>[n]</m:sup>");
    expect(xml).toContain(
      "<m:e><m:sSup><m:e>[i]</m:e><m:sup>[2]</m:sup></m:sSup></m:e></m:nary>[+][1]",
    );
  });

  it("takes the integrand of an integral into the n-ary object", () => {
    const xml = flat(texToOmml("\\int_0^1 f(x)\\,dx = 1", false));
    expect(xml).toMatch(/<m:nary>.*<m:e>.*\[f\].*\[d\]\[x\]<\/m:e><\/m:nary>\[=\]\[1\]/);
    expect(flat(texToOmml("\\int f", false))).toContain("<m:e>[f]</m:e></m:nary>");
  });

  it("keeps a box as a border box and falls back to LaTeX for what it cannot draw", () => {
    expect(flat(texToOmml("\\boxed{x}", false))).toBe(
      "<m:oMath><m:borderBox><m:e>[x]</m:e></m:borderBox></m:oMath>",
    );
    expect(texToOmml("\\fbox{x}", false)).toContain("<m:borderBox>");
    expect(texToOmml("\\cancel{x}", false)).toBeNull();
  });
});

describe("formulas in the DOCX", () => {
  const doc: CanonicalDocumentV4 = {
    schemaVersion: 4,
    sources: [],
    nodes: [
      { type: "heading", id: id(1), level: 1, children: [t("Uvod")] },
      {
        type: "paragraph",
        id: id(2),
        children: [t("Poznato je da "), { type: "inlineFormula", tex: "E=mc^{2}" }, t(".")],
      },
      { type: "formula", id: id(4), tex: "\\frac{a}{b}" },
      { type: "formula", id: id(5), tex: "\\frac{1" },
      { type: "formula", id: id(6), tex: "\\ce{H2O}" },
    ],
  };
  const xml = documentXml(doc);

  it("declares the math namespace and stays well formed", () => {
    expect(xml).toContain(`xmlns:m="${MATH_NS}"`);
    expect(wellFormed(xml)).toBe(true);
  });

  it("writes an inline formula as an equation inside its paragraph", () => {
    expect(xml).toMatch(/Poznato je da <\/w:t><\/w:r><m:oMath>.*<\/m:oMath><w:r>.*\.<\/w:t>/);
    expect(xml).not.toContain("E=mc^{2}");
  });

  it("writes a block formula as an equation with its number on the right tab", () => {
    expect(xml).toContain('<w:tab w:val="right"');
    expect(xml).toMatch(/<m:oMath>.*<m:f>.*<\/m:oMath><w:r><w:tab\/><\/w:r><w:r><w:t[^>]*>\(1\)/);
  });

  it("prints the LaTeX of a formula that cannot be converted, numbered, never dropped", () => {
    expect(xml).toContain("\\frac{1");
    expect(xml).toContain("(2)");
    expect(xml).toContain("(3)");
  });

  it("leaves a work without a formula without the math namespace", () => {
    const plain = documentXml({
      schemaVersion: 4,
      sources: [],
      nodes: [{ type: "paragraph", id: id(1), children: [t("Tekst")] }],
    });
    expect(plain).not.toContain("xmlns:m=");
    expect(plain).not.toContain("<m:");
  });
});

// IZVOZ-WORD-ALIGN-TAG-SRV: aligned equations and `\tag`, which stayed raw LaTeX in Word.
describe("aligned equations and tags", () => {
  const GAP = "   ";
  const lines = (xml: string): string[] =>
    [...xml.matchAll(/<m:e>(.*?)<\/m:e>/g)].map((line) =>
      [...line[1]!.matchAll(/<m:t[^>]*>([^<]*)<\/m:t>/g)].map((run) => run[1]).join(""),
    );
  const texts = (xml: string): string =>
    [...xml.matchAll(/<m:t[^>]*>([^<]*)<\/m:t>/g)].map((run) => run[1]).join("");

  it("writes align* as an equation array that aligns at &", () => {
    const xml = texToOmml("\\begin{align*}a&=b\\\\c&=d\\end{align*}", false)!;
    expect(xml).toMatch(/^<m:oMath><m:eqArr>.*<\/m:eqArr><\/m:oMath>$/);
    expect(lines(xml)).toEqual(["a&amp;=b", "c&amp;=d"]);
    expect(wellFormed(xml)).toBe(true);
  });

  it("keeps one tag on the row that has it", () => {
    const xml = texToOmml("\\begin{align*}a&=b\\\\c&=d\\tag{7}\\end{align*}", false)!;
    expect(lines(xml)).toEqual(["a&amp;=b", `c&amp;=d${GAP}&amp;&amp;(7)`]);
  });

  it("keeps every tag on its own row, in order", () => {
    const xml = texToOmml(
      "\\begin{align*}a&=b\\tag{1}\\\\c&=d\\\\e&=f\\tag{2a}\\end{align*}",
      false,
    )!;
    expect(lines(xml)).toEqual([
      `a&amp;=b${GAP}&amp;&amp;(1)`,
      "c&amp;=d",
      `e&amp;=f${GAP}&amp;&amp;(2a)`,
    ]);
  });

  it("aligns the tags of rows with a different number of columns", () => {
    const xml = texToOmml("\\begin{align*}a&=b&c&=d\\tag{1}\\\\e&=f\\tag{2}\\end{align*}", false)!;
    const marks = lines(xml).map((line) => line.split("&amp;").length - 1);
    expect(marks).toEqual([5, 5]);
  });

  it.each([
    ["\\begin{align*}a&=b\\tag{1}\\end{align*}", `a=b${GAP}(1)`],
    ["x=1\\tag{3}", `x=1${GAP}(3)`],
    ["x=1\\tag*{3a}", `x=1${GAP}3a`],
    ["\\begin{equation*}a=b\\end{equation*}", "a=b"],
  ])("writes the single row %s without an array", (source, text) => {
    const xml = texToOmml(source, false)!;
    expect(xml).not.toContain("<m:eqArr>");
    expect(texts(xml)).toBe(text);
  });

  it("writes gather* rows without an alignment point", () => {
    const xml = texToOmml("\\begin{gather*}a\\\\b\\tag{2}\\end{gather*}", false)!;
    expect(lines(xml)).toEqual(["a", `b${GAP}(2)`]);
  });

  it("writes aligned inside a brace as an array inside the delimiter", () => {
    const xml = texToOmml("\\left\\{\\begin{aligned}a&=b\\\\c&=d\\end{aligned}\\right.", false)!;
    expect(xml).toMatch(/<m:begChr m:val="\{"\/>.*<m:eqArr>.*<\/m:eqArr><\/m:e><\/m:d>/);
    expect(texts(xml)).toBe("a&amp;=bc&amp;=d");
    expect(wellFormed(xml)).toBe(true);
  });

  it.each([
    "\\begin{align}a&=b\\\\c&=d\\end{align}",
    "\\begin{alignat*}{2}a&=b&c&=d\\\\e&=f&g&=h\\end{alignat*}",
    "\\begin{equation}a=b\\end{equation}",
    "\\begin{multline*}a\\\\b\\end{multline*}",
    "\\begin{split}a&=b\\\\&=c\\end{split}",
    "\\begin{CD}A@>>>B\\end{CD}",
  ])("writes the display environment %s as an equation", (source) => {
    const xml = texToOmml(source, false);
    expect(xml).not.toBeNull();
    expect(texts(xml!)).not.toContain("\\");
    expect(wellFormed(xml!)).toBe(true);
  });

  it("leaves matrices and cases a matrix object", () => {
    for (const env of ["pmatrix", "cases", "dcases"]) {
      const xml = texToOmml(`\\begin{${env}}1&2\\\\3&4\\end{${env}}`, false)!;
      expect(xml).toContain("<m:m>");
      expect(xml).not.toContain("<m:eqArr>");
    }
  });

  it("keeps a literal & of a text as a character, not an alignment point", () => {
    const xml = texToOmml("\\begin{align*}a&=\\text{R\\&D}\\\\c&=d\\tag{2}\\end{align*}", false)!;
    expect(xml).not.toContain("<m:eqArr>");
    expect(xml).toContain("R&amp;D");
    expect(xml).toContain("(2)");
  });

  it("leaves no LaTeX of such a formula in the document", () => {
    const formulas = [
      "\\begin{align*}a&=b\\\\c&=d\\tag{7}\\end{align*}",
      "\\begin{align*}a&=b\\tag{1}\\\\c&=d\\tag{2}\\end{align*}",
    ];
    const xml = documentXml({
      schemaVersion: 4,
      sources: [],
      nodes: formulas.map((tex, n) => ({ type: "formula" as const, id: id(n + 1), tex })),
    });
    expect(xml.match(/<m:eqArr>/g)).toHaveLength(2);
    expect(xml).not.toMatch(/\\(begin|end|tag)|align\*/);
    expect(wellFormed(xml)).toBe(true);
  });
});
