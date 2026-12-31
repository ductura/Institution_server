import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  newNodeId,
  type CanonicalDocumentV5,
  type FormulaMacro,
  type NodeId,
} from "../../domain/index.ts";
import {
  buildExportModel,
  renderDocx,
  renderOdt,
  type ExportCover,
  type ExportLabels,
} from "./index.ts";
import { texToOmml } from "./omml.ts";

const macro = (name: string, args: number, body: string): FormulaMacro => ({ name, args, body });
const REALS = macro("\\R", 0, "\\mathbb{R}");

/** The formula with the macros is the equation of the same formula written out in full. */
function same(tex: string, macros: FormulaMacro[], full: string): void {
  const expected = texToOmml(full, false);
  expect(expected).not.toBeNull();
  expect(texToOmml(tex, false, macros)).toBe(expected);
}

describe("macros of a work in a Word equation (document v5 §2.25)", () => {
  it("writes the body in place of the command", () => {
    same("x \\in \\R", [REALS], "x \\in \\mathbb{R}");
    same("\\frac\\R 2", [REALS], "\\frac{\\mathbb{R}}{2}");
    same("x^\\R", [REALS], "x^{\\mathbb{R}}");
    same("\\R x", [macro("\\R", 0, "\\alpha")], "\\alpha x");
    same("\\left\\lbr x \\right.", [macro("\\lbr", 0, "\\{")], "\\left\\{ x \\right.");
  });

  it("puts each argument in its place, nested calls and unused arguments included", () => {
    const pair = macro("\\pair", 2, "\\langle #2, #1\\rangle");
    same("\\pair{a}{b+c}", [pair], "\\langle b+c, a\\rangle");
    same(
      "\\pair{\\R}{\\pair{a}{b}}",
      [pair, REALS],
      "\\langle \\langle b, a\\rangle, \\mathbb{R}\\rangle",
    );
    same("\\snd{a}{b}c", [macro("\\snd", 2, "#2")], "bc");
    same("\\fst{a}{b}c", [macro("\\fst", 2, "#1")], "ac");
    same("\\hat{\\by{x}}", [macro("\\by", 1, "\\bar#1")], "\\hat{\\bar x}");
  });

  it("reads units in a body, also of an argument, and lets a macro take the name of a unit", () => {
    same("\\g", [macro("\\g", 0, "\\SI{9.81}{m/s^2}")], "\\SI{9.81}{m/s^2}");
    same("\\len{12.5}", [macro("\\len", 1, "\\SI{#1}{cm}")], "\\SI{12.5}{cm}");
    same("\\num{5}", [macro("\\num", 1, "N(#1)")], "N(5)");
  });

  it("takes an environment that only a display formula may have from a body", () => {
    const system = macro("\\sys", 2, "\\begin{align} #1 \\\\ #2 \\end{align}");
    same("\\sys{a&=b}{c&=d}", [system], "\\begin{align} a&=b \\\\ c&=d \\end{align}");
  });

  it("changes nothing in a formula that calls none", () => {
    for (const tex of ["\\frac{1}{2}", "\\SI{5}{kg}", "\\ce{H2O}"]) same(tex, [REALS], tex);
  });

  it("refuses a call without its argument and an unknown command", () => {
    expect(texToOmml("\\one", false, [macro("\\one", 1, "#1")])).toBeNull();
    expect(texToOmml("\\Q", false, [REALS])).toBeNull();
    expect(texToOmml("\\one{#1}", false, [macro("\\one", 1, "#1")])).toBeNull();
  });

  it("stops macros that multiply their argument or lead back to themselves", () => {
    const many = macro("\\m", 1, "#1".repeat(250));
    const nested = `${"\\m{".repeat(300)}${"x".repeat(1000)}${"}".repeat(300)}`;
    const before = performance.now();
    expect(texToOmml(nested, false, [many])).toBeNull();
    // `\iff` is a command of the renderer that is itself written with the macro.
    expect(texToOmml("\\iff", false, [macro("\\Longleftrightarrow", 0, "\\iff")])).toBeNull();
    expect(performance.now() - before).toBeLessThan(2000);
  });
});

const LABELS: ExportLabels = {
  listing: "Ispis",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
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

function work(tex: string, formulaMacros?: FormulaMacro[]): CanonicalDocumentV5 {
  return {
    schemaVersion: 5,
    nodes: [
      {
        type: "paragraph",
        id: id(1),
        children: [
          { type: "text", text: "Neka je ", marks: [] },
          { type: "inlineFormula", tex },
        ],
      },
      { type: "formula", id: id(2), tex },
    ],
    sources: [],
    ...(formulaMacros ? { formulaMacros } : {}),
  };
}
const model = (doc: CanonicalDocumentV5) => buildExportModel(doc, LABELS, { kind: "legacy" });
const bytesOf = (doc: CanonicalDocumentV5) => Buffer.from(renderDocx(model(doc), COVER));

describe("macros in the exported files", () => {
  it("gives the Word file of the same work written out in full", () => {
    expect(bytesOf(work("x\\in\\R", [REALS])).equals(bytesOf(work("x\\in\\mathbb{R}")))).toBe(true);
  });

  it("keeps the file of a work whose formulas call none", () => {
    expect(bytesOf(work("\\frac{1}{2}", [REALS])).equals(bytesOf(work("\\frac{1}{2}")))).toBe(true);
  });

  it("adds nothing to the model of a work without macros", () => {
    expect(JSON.stringify(model(work("\\R")))).not.toContain("macros");
  });

  it("prints the LaTeX as the student wrote it where the file has no equations", () => {
    const odt = Buffer.from(renderOdt(model(work("x\\in\\R", [REALS])), COVER)).toString("utf8");
    expect(odt).toContain("x\\in\\R");
  });
});
