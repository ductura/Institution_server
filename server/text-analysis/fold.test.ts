import { describe, expect, it } from "vitest";

import { foldHr, wordsOf } from "./index.ts";

describe("foldHr", () => {
  it("writes every Croatian letter in lower case ASCII, d with stroke as dj", () => {
    expect(foldHr("ČĆŠŽĐ čćšžđ Dž")).toBe("ccszdj ccszdj dz");
    expect(foldHr("Ğ")).toBe("g");
  });
  it("leaves punctuation, digits and spaces where they were", () => {
    expect(foldHr("„Đak”, 2026. (str. 5)")).toBe("„djak”, 2026. (str. 5)");
  });
  it("reads composed and decomposed forms alike", () => {
    expect(foldHr("c\u030C")).toBe(foldHr("č"));
  });
});

describe("wordsOf", () => {
  it("gives the folded words without punctuation", () => {
    expect(wordsOf("Cilj ovog rada je ispitati učinke, npr. 3 metode.")).toEqual([
      "cilj",
      "ovog",
      "rada",
      "je",
      "ispitati",
      "ucinke",
      "npr",
      "3",
      "metode",
    ]);
  });
  it("gives nothing for text without letters or digits", () => {
    expect(wordsOf(" — … ")).toEqual([]);
  });
});
