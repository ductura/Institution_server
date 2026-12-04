import { describe, expect, it } from "vitest";

import { academicWindow, checkTerms } from "./checks.ts";
import type { Term } from "./types.ts";

const term = (id: string, startsOn: string, endsOn: string, parentId?: string): Term => ({
  faculty: "x",
  id,
  name: id,
  startsOn,
  endsOn,
  kind: "regular",
  granularity: parentId ? "written_window" : "period",
  sourceUrl: "https://example.test/",
  ...(parentId ? { parentId } : {}),
});

const WINDOW = academicWindow("2026/2027", "2026-10-01");

describe("academicWindow", () => {
  it("runs from the start of classes (or 1 October) to 30 September", () => {
    expect(WINDOW).toEqual({ startsOn: "2026-10-01", endsOn: "2027-09-30" });
    expect(academicWindow("2026/2027")?.startsOn).toBe("2026-10-01");
  });
  it("is null for a malformed or non-consecutive year", () => {
    expect(academicWindow("2026")).toBeNull();
    expect(academicWindow("2026/2028")).toBeNull();
  });
});

describe("checkTerms", () => {
  it("passes a clean calendar untouched", () => {
    const terms = [
      term("a", "2027-02-01", "2027-02-26"),
      term("a1", "2027-02-01", "2027-02-05", "a"),
    ];
    expect(checkTerms(terms, WINDOW)).toEqual({ terms, findings: [] });
  });

  it("omits a term completely outside the academic year and flags a partial one", () => {
    const out = checkTerms(
      [term("old", "2026-08-24", "2026-09-11"), term("edge", "2026-09-28", "2026-10-03")],
      WINDOW,
    );
    expect(out.terms.map((t) => t.id)).toEqual(["edge"]);
    expect(out.findings.map((f) => [f.code, f.termId, f.action])).toEqual([
      ["OUTSIDE_ACADEMIC_YEAR", "old", "omitted"],
      ["OUTSIDE_ACADEMIC_YEAR", "edge", "kept"],
    ]);
  });

  it("flags an end before the start and keeps the term for a person", () => {
    const out = checkTerms([term("a", "2027-02-10", "2027-02-01")], WINDOW);
    expect(out.terms).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ code: "END_BEFORE_START", action: "kept" });
  });

  it("flags a sub-term outside its parent and a sub-term without a parent", () => {
    const out = checkTerms(
      [
        term("p", "2027-02-01", "2027-02-26"),
        term("w", "2027-02-20", "2027-03-02", "p"),
        term("o", "2027-02-01", "2027-02-02", "nema"),
      ],
      WINDOW,
    );
    expect(out.findings.map((f) => [f.code, f.termId]).sort()).toEqual([
      ["PARENT_MISSING", "o"],
      ["WINDOW_OUTSIDE_PARENT", "w"],
    ]);
  });

  it("drops a repeated id and a malformed date", () => {
    const out = checkTerms(
      [
        term("a", "2027-02-01", "2027-02-02"),
        term("a", "2027-03-01", "2027-03-02"),
        term("b", "1.2.2027", "2027-02-02"),
      ],
      WINDOW,
    );
    expect(out.terms.map((t) => t.id)).toEqual(["a"]);
    expect(out.findings.map((f) => f.code)).toEqual(["DUPLICATE_ID", "INVALID_DATE"]);
  });

  it("drops a day or a time that does not exist, whatever rule produced it", () => {
    const out = checkTerms(
      [
        term("feb", "2027-02-01", "2027-02-29"),
        term("jun", "2027-06-31", "2027-07-02"),
        term("ok", "2027-04-17", "2027-04-17"),
        { ...term("late", "2027-04-17", "2027-04-17"), localTimeNote: "08:00–24:00" },
        { ...term("minute", "2027-04-17", "2027-04-17"), localTimeNote: "08:60–20:00" },
        { ...term("back", "2027-04-17", "2027-04-17"), localTimeNote: "20:00–08:00" },
        { ...term("time", "2027-04-17", "2027-04-17"), localTimeNote: "08:00–20:00" },
      ],
      WINDOW,
    );
    expect(out.terms.map((t) => t.id)).toEqual(["ok", "time"]);
    expect(out.findings.map((f) => [f.code, f.termId])).toEqual([
      ["INVALID_DATE", "feb"],
      ["INVALID_DATE", "jun"],
      ["INVALID_DATE", "late"],
      ["INVALID_DATE", "minute"],
      ["INVALID_DATE", "back"],
    ]);
  });

  it("skips the year check when the academic year is unknown", () => {
    expect(checkTerms([term("a", "1999-01-01", "1999-01-02")], null).findings).toEqual([]);
  });
});
