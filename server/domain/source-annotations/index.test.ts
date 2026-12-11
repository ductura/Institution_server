import { describe, expect, it } from "vitest";

import { checkSourceAnnotationInput, SOURCE_ANNOTATION_LIMITS } from "./index.ts";

const MARK = { page: 12, paragraph: 3, textStart: 40, textEnd: 58, quote: "Vrt upija kišu." };

describe("checkSourceAnnotationInput", () => {
  it("accepts a new annotation with its page and marked text", () => {
    expect(checkSourceAnnotationInput("POST", MARK)).toEqual({ ok: true, value: MARK });
    expect(checkSourceAnnotationInput("POST", { page: 1, quote: "Samo stranica." }).ok).toBe(true);
  });

  it("accepts a change of single fields and null for the optional ones", () => {
    expect(checkSourceAnnotationInput("PATCH", { note: "Usporediti." }).ok).toBe(true);
    expect(checkSourceAnnotationInput("PATCH", { paragraph: null, note: null }).ok).toBe(true);
    expect(checkSourceAnnotationInput("PATCH", { textStart: null, textEnd: null }).ok).toBe(true);
  });

  it.each([
    ["no page", "POST", { quote: "Bez stranice." }],
    ["no marked text", "POST", { page: 1 }],
    ["empty body", "PATCH", {}],
    ["not an object", "POST", []],
    ["null body", "POST", null],
    ["unknown field", "POST", { ...MARK, studentId: "x" }],
    ["page zero", "POST", { page: 0, quote: "Nula." }],
    ["fractional page", "POST", { page: 1.5, quote: "Pola." }],
    ["page as text", "POST", { page: "3", quote: "Niz." }],
    ["page above the bound", "POST", { page: SOURCE_ANNOTATION_LIMITS.page + 1, quote: "x" }],
    ["cleared page", "PATCH", { page: null }],
    ["cleared marked text", "PATCH", { quote: null }],
    ["blank marked text", "POST", { page: 1, quote: " \t\n" }],
    ["marked text above the bound", "POST", { page: 1, quote: "a".repeat(4001) }],
    ["blank note", "PATCH", { note: "  " }],
    ["paragraph zero", "PATCH", { paragraph: 0 }],
    ["one end of the range", "POST", { page: 1, quote: "x", textStart: 4 }],
    ["one end cleared", "PATCH", { textStart: 1, textEnd: null }],
    ["empty range", "POST", { page: 1, quote: "x", textStart: 9, textEnd: 9 }],
    ["reversed range", "POST", { page: 1, quote: "x", textStart: 9, textEnd: 2 }],
    ["negative start", "POST", { page: 1, quote: "x", textStart: -1, textEnd: 2 }],
  ] as const)("refuses %s", (_name, method, input) => {
    expect(checkSourceAnnotationInput(method, input)).toEqual({
      ok: false,
      error: { code: "SOURCE_ANNOTATION_INVALID", messageKey: "errors.invalidInput" },
    });
  });

  it("counts the bound of the text in code points, as the database does", () => {
    expect(checkSourceAnnotationInput("POST", { page: 1, quote: "😀".repeat(4000) }).ok).toBe(true);
  });
});
