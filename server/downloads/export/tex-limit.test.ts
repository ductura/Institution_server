import { describe, expect, it } from "vitest";

import { renderDocx } from "./docx.ts";
import type { ExportModel, ExportRun } from "./model.ts";
import { texToOmml } from "./omml.ts";

const omml = (tex: string, limit?: number) => texToOmml(tex, false, { limit });

describe("the bound on the expansion of a formula", () => {
  it("takes a formula up to the bound and leaves it as LaTeX past it", () => {
    // The body is two tokens and its argument takes the place of both.
    const tex = "\\newcommand{\\f}[1]{#1}\\f{abc}";
    expect(omml(tex, 3)).toBe(omml("abc"));
    expect(omml(tex, 2)).toBeNull();
  });

  it("counts every place of an argument and the arguments left out", () => {
    const twice = "\\newcommand{\\f}[2]{#2+#2}\\f{abcd}{ab}";
    expect(omml(twice, 5)).toBe(omml("ab+ab"));
    expect(omml(twice, 4)).toBeNull();
  });

  it("counts all commands of the formula together", () => {
    const tex = "\\newcommand{\\f}{ab}\\f\\f";
    expect(omml(tex, 4)).toBe(omml("abab"));
    expect(omml(tex, 3)).toBeNull();
  });

  it("starts again for each formula", () => {
    const tex = "\\newcommand{\\f}{ab}\\f";
    expect(omml(tex, 2)).toBe(omml(tex, 2));
    expect(omml(tex, 2)).not.toBeNull();
  });

  it("counts the formulas that share a budget together", () => {
    const tex = "\\newcommand{\\f}{ab}\\f";
    const work = { left: 5 };
    expect(texToOmml(tex, false, { work })).toBe(omml("ab"));
    expect(texToOmml(tex, false, { work })).toBe(omml("ab"));
    expect(texToOmml(tex, false, { work })).toBeNull();
    // What is refused takes nothing, and a formula without commands is still converted.
    expect(work.left).toBe(1);
    expect(texToOmml("ab", false, { work })).toBe(omml("ab"));
  });

  it("does not count a formula without commands that are written out", () => {
    expect(omml("a+b=\\frac{c}{d}", 0)).toBe(omml("a+b=\\frac{c}{d}"));
  });

  it("does not change what a formula within it gives", () => {
    for (const tex of [
      "\\frac{a}{b}\\implies\\sqrt{x}",
      "\\ce{2H2 + O2 -> 2H2O}",
      "\\begin{align} a &= b \\\\ c &= d \\end{align}",
      "\\SI{9.81}{m/s^2}",
      "\\newcommand{\\f}[2]{\\vec{#1}\\cdot #2}\\f{a}{\\f{b}{c}}",
    ]) {
      expect(omml(tex)).not.toBeNull();
      expect(omml(tex)).toBe(omml(tex, Number.POSITIVE_INFINITY));
    }
  });
});

describe("the bound on the formulas of one work", () => {
  const tex = "\\newcommand{\\f}{ab}\\f";
  const plain = { text: "", bold: false, italic: false, superscript: false, subscript: false };
  const formula: ExportRun = { ...plain, text: tex, formula: tex };
  const model: ExportModel = {
    title: "Izmišljeni rad",
    blocks: [
      {
        kind: "paragraph",
        runs: [formula, { ...plain, footnote: { number: 1, runs: [formula] } }],
      },
      { kind: "formula", tex, number: 1 },
    ],
  };
  const cover = {
    institution: "Sveučilište",
    unit: "Fakultet",
    workType: "Rad",
    student: "Demo",
    mentor: "Demo",
  };
  // The archive is not compressed, so its parts can be read as they are.
  const equations = (left?: number) => {
    const work = left === undefined ? undefined : { left };
    const bytes = renderDocx(model, cover, undefined, undefined, work);
    const text = new TextDecoder().decode(bytes);
    return { math: text.split("<m:oMath>").length - 1, latex: text.split(tex).length - 1 };
  };

  it("holds for the text, the notes and the numbered formulas together", () => {
    expect(equations()).toEqual({ math: 3, latex: 0 });
    expect(equations(6)).toEqual({ math: 3, latex: 0 });
    expect(equations(4)).toEqual({ math: 2, latex: 1 });
    expect(equations(0)).toEqual({ math: 0, latex: 3 });
  });
});
