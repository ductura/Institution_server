// FORM-OMML-UVOZ-SRV: a Word equation (OMML) read as LaTeX. Every equation here is invented;
// the equations of the first group are what the DOCX export writes for the LaTeX on the left
// (downloads/export/omml.ts), so the round trip export to import is held without the two areas
// importing each other.
import { describe, expect, it } from "vitest";

import { OMML_MAX_TEX_LENGTH, ommlToTex } from "./omml-to-tex.ts";
import { readXml, type XmlElement } from "./xml.ts";

const NS =
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function read(inner: string): XmlElement {
  const read = readXml(new TextEncoder().encode(`<m:oMath ${NS}>${inner}</m:oMath>`), {
    maxDepth: 200,
    maxAttributes: 64,
  });
  if (!read.ok) throw new Error(`fixture rejected: ${read.code}`);
  return read.root;
}
const tex = (inner: string) => ommlToTex(read(inner));
const r = (text: string, props = "") =>
  `<m:r>${props === "" ? "" : `<m:rPr>${props}</m:rPr>`}<m:t>${text}</m:t></m:r>`;
const e = (inner: string) => `<m:e>${inner}</m:e>`;

describe("ommlToTex: objects", () => {
  it("reads a fraction, a root and scripts", () => {
    expect(
      tex(
        `<m:f><m:num>${r("a")}</m:num><m:den>${r("b")}</m:den></m:f>` +
          `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${e(r("x"))}</m:rad>` +
          `<m:rad><m:deg>${r("3")}</m:deg>${e(r("y"))}</m:rad>` +
          `<m:sSubSup>${e(r("z"))}<m:sub>${r("i")}</m:sub><m:sup>${r("2")}</m:sup></m:sSubSup>`,
      ),
    ).toBe("\\frac{a}{b}\\sqrt{x}\\sqrt[3]{y}{z}_{i}^{2}");
  });

  it("reads an n-ary sum with limits, and a function with its argument", () => {
    expect(
      tex(
        `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r("i=0")}</m:sub><m:sup>${r("n")}</m:sup>${e(r("i"))}</m:nary>` +
          `<m:func><m:fName>${r("sin", '<m:sty m:val="p"/>')}</m:fName>${e(r("x"))}</m:func>`,
      ),
    ).toBe("\\sum_{i=0}^{n} {i}\\sin {x}");
  });

  it("reads brackets, a matrix and a binomial", () => {
    expect(
      tex(
        `<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val="}"/></m:dPr>${e(r("a"))}</m:d>` +
          `<m:m><m:mr>${e(r("1"))}${e(r("2"))}</m:mr><m:mr>${e(r("3"))}${e(r("4"))}</m:mr></m:m>` +
          `<m:d>${e(`<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${r("n")}</m:num><m:den>${r("k")}</m:den></m:f>`)}</m:d>`,
      ),
    ).toBe("\\left\\{ a \\right\\}\\begin{matrix} 1 & 2 \\\\ 3 & 4 \\end{matrix}\\binom{n}{k}");
  });

  it("keeps the characters TeX reads as commands, and normal text, as written", () => {
    expect(tex(r("{ } \\ ~ # $ % _ &amp;"))).toBe("\\{ \\} \\backslash \\sim \\# \\$ \\% \\_ \\&");
    expect(tex(r("ako je a i b", "<m:nor/>"))).toBe("\\text{ako je a i b}");
    expect(tex(r("a { b } \\ c ~ d", "<m:nor/>"))).toBe(
      "\\text{a \\{ b \\} \\textbackslash{} c \\textasciitilde{} d}",
    );
    expect(tex(r("and", "<m:nor/>"))).toBe("\\text{and}");
  });

  it("reads Greek letters, relations, styles and the invisible function sign", () => {
    expect(tex(r("α≤β∈ℝ"))).toBe("\\alpha \\leq \\beta \\in \\mathbb{R}");
    expect(tex(r("d", '<m:sty m:val="p"/>'))).toBe("\\mathrm{d}");
    expect(tex(r("x", '<m:sty m:val="b"/>'))).toBe("\\mathbf{x}");
    expect(tex(r("sin⁡", '<m:sty m:val="p"/>'))).toBe("\\sin");
  });

  it("reads an equation array with its alignment marks", () => {
    expect(tex(`<m:eqArr>${e(r("a&amp;=b"))}${e(r("c&amp;=d"))}</m:eqArr>`)).toBe(
      "\\begin{aligned} a&=b \\\\ c&=d \\end{aligned}",
    );
  });

  it("reads an element it does not know through its content, never dropping the text", () => {
    expect(tex("<m:nepoznato><m:e>" + r("x") + "</m:e></m:nepoznato>")).toBe("x");
  });

  it("gives the same text for the same input", () => {
    const inner = `<m:f><m:num>${r("1")}</m:num><m:den>${r("2")}</m:den></m:f>`;
    expect(tex(inner)).toBe(tex(inner));
  });
});

describe("ommlToTex: round trip with the export", () => {
  // [LaTeX given to the export, the OMML it writes (w:rPr runs left out), LaTeX read back]
  const cases: readonly (readonly [string, string, string])[] = [
    [
      "\\frac{a}{b}",
      `<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num>${r("a")}</m:num><m:den>${r("b")}</m:den></m:f>`,
      "\\frac{a}{b}",
    ],
    [
      "\\overline{x}+\\underline{y}",
      `<m:limUpp><m:e>${r("x")}</m:e><m:lim>${r("‾")}</m:lim></m:limUpp>${r("+")}<m:limLow><m:e>${r("y")}</m:e><m:lim>${r("_")}</m:lim></m:limLow>`,
      "\\overline{x}+\\underline{y}",
    ],
    [
      "\\{ a \\} \\backslash x \\sim y",
      `<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val="}"/></m:dPr><m:e>${r("a")}</m:e></m:d>${r("\\x∼y")}`,
      "\\left\\{ a \\right\\}\\backslash x\\sim y",
    ],
    ["\\text{a and b}", r("a and b", "<m:nor/>"), "\\text{a and b}"],
  ];
  for (const [source, omml, back] of cases) {
    it(`reads ${source} back`, () => {
      expect(tex(omml)).toBe(back);
    });
  }
});

describe("ommlToTex: bounds", () => {
  it("returns null for an empty equation", () => {
    expect(tex("")).toBeNull();
    expect(tex("<m:r><m:t></m:t></m:r>")).toBeNull();
  });

  it("returns null for an equation above the length limit, never a cut one", () => {
    expect(tex(r("x".repeat(OMML_MAX_TEX_LENGTH + 1)))).toBeNull();
    expect(tex(r("x".repeat(OMML_MAX_TEX_LENGTH)))).toHaveLength(OMML_MAX_TEX_LENGTH);
  });

  it("returns null for nesting deeper than the bound", () => {
    let inner = r("x");
    for (let i = 0; i < 80; i += 1) inner = `<m:box>${inner}</m:box>`;
    expect(tex(inner)).toBeNull();
  });
});
