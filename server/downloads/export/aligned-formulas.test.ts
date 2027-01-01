import { describe, expect, it } from "vitest";

import { texToOmml } from "./omml.ts";

const ALIGN = "\\begin{align*}a&=b\\\\cccc&=d\\end{align*}";

describe("aligned formulas in the DOCX of a PDF (ED-POB-145)", () => {
  it("is a matrix aligned right and left, without an align mark", () => {
    const xml = texToOmml(ALIGN, true, undefined, "matrix")!;
    expect(xml).toContain("<m:m><m:mPr>");
    expect(xml).not.toContain("<m:eqArr>");
    expect(xml).not.toContain("&amp;");
    expect(xml).toMatch(/m:val="right"\/>.*m:val="left"\/>/);
    expect(texToOmml(ALIGN, true)).toContain("<m:eqArr>");
  });

  it.each(["x=1", "\\begin{pmatrix}1&2\\end{pmatrix}", "\\begin{gather*}a\\\\b\\end{gather*}"])(
    "leaves %s as it was",
    (tex) => {
      expect(texToOmml(tex, true, undefined, "matrix")).toBe(texToOmml(tex, true));
    },
  );
});
