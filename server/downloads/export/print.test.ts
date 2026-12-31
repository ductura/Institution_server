import { describe, expect, it } from "vitest";

import { hasPrintPages, printOptionsOf } from "./print.ts";

const of = (query: string) => printOptionsOf(new URLSearchParams(query));
const pagesOf = (pages: string) => {
  const options = of(`pages=${pages}`);
  return options === "invalid" ? options : options.pages;
};

describe("the print options of the PDF (ED-POB-161)", () => {
  it("without parameters is the whole work, one page per sheet, no mark and no comments", () => {
    const plain = { mark: null, pages: null, pagesPerSheet: 1, comments: false };
    expect(of("")).toEqual(plain);
    expect(of("pagesPerSheet=1&comments=false")).toEqual(plain);
  });

  it("reads every choice", () => {
    expect(of("mark=draft&pages=2-5,8&pagesPerSheet=2&comments=true")).toEqual({
      mark: "draft",
      pages: [
        { from: 2, to: 5 },
        { from: 8, to: 8 },
      ],
      pagesPerSheet: 2,
      comments: true,
    });
  });

  it("gives each page once and in document order", () => {
    expect(pagesOf("8,2-5,4-6")).toEqual([
      { from: 2, to: 6 },
      { from: 8, to: 8 },
    ]);
    expect(pagesOf("1,2,3")).toEqual([{ from: 1, to: 3 }]);
    expect(pagesOf("1-9,3")).toEqual([{ from: 1, to: 9 }]);
  });

  it("refuses pages that are no range", () => {
    for (const pages of ["", "0", "5-2", "1-", "-3", "1,,2", "1;2", "01", "a", "10000", "1 -2"])
      expect(pagesOf(encodeURIComponent(pages)), pages).toBe("invalid");
    expect(pagesOf(Array(50).fill("1").join(","))).toEqual([{ from: 1, to: 1 }]);
    expect(pagesOf(Array(51).fill("1").join(","))).toBe("invalid");
  });

  it("refuses an unknown value and a repeated parameter", () => {
    for (const query of [
      "mark=final",
      "mark=",
      "pagesPerSheet=3",
      "comments=1",
      "mark=draft&mark=draft",
      "pages=1&pages=2",
      "pagesPerSheet=1&pagesPerSheet=2",
      "comments=true&comments=false",
    ])
      expect(of(query), query).toBe("invalid");
  });

  it("knows whether the PDF has the asked pages", () => {
    const has = (query: string, count: number) => {
      const options = of(query);
      return options !== "invalid" && hasPrintPages(options, count);
    };
    expect(has("", 1)).toBe(true);
    expect(has("pages=2-5", 5)).toBe(true);
    expect(has("pages=1,6", 5)).toBe(false);
  });
});
