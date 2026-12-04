import { describe, expect, it } from "vitest";

import { loadSources, parseSources } from "./sources.ts";

describe("izvori.json", () => {
  const sources = loadSources(new URL("./izvori.json", import.meta.url));

  it("starts with ERF and FPZ and gives rules only to them", () => {
    expect(sources.slice(0, 2).map((s) => [s.key, s.extractor])).toEqual([
      ["erf", "erf"],
      ["fpz", "fpz"],
    ]);
    expect(
      sources
        .slice(2)
        .every((s) => s.extractor === "" && s.examPageUrl === "" && s.academicCalendarUrl === ""),
    ).toBe(true);
    expect(sources.length).toBeGreaterThan(20);
  });

  it("only has https URLs and unique keys", () => {
    expect(new Set(sources.map((s) => s.key)).size).toBe(sources.length);
    for (const s of sources)
      for (const url of [s.examPageUrl, s.academicCalendarUrl])
        expect(url === "" || url.startsWith("https://")).toBe(true);
  });

  it("rejects a malformed file", () => {
    expect(() => parseSources({})).toThrow();
    expect(() => parseSources({ sources: [{ key: "A b" }] })).toThrow();
    const ok = {
      key: "a",
      name: "A",
      examPageUrl: "http://a.test",
      academicCalendarUrl: "",
      extractor: "",
      limitations: [],
    };
    expect(() => parseSources({ sources: [ok] })).toThrow(/https/);
    expect(() =>
      parseSources({
        sources: [
          { ...ok, examPageUrl: "" },
          { ...ok, examPageUrl: "" },
        ],
      }),
    ).toThrow(/repeated/);
  });
});
