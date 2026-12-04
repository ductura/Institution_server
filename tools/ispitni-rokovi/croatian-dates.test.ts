import { describe, expect, it } from "vitest";

import {
  isoDate,
  monthFromName,
  normalizeText,
  parseNamedRange,
  parseNumericRange,
} from "./croatian-dates.ts";

describe("croatian dates", () => {
  it("parses numeric ranges with year, shared month and own start month", () => {
    expect(parseNumericRange("18. – 22.1.2027.")).toEqual({
      startsOn: "2027-01-18",
      endsOn: "2027-01-22",
    });
    expect(parseNumericRange("25.1. – 19.2.2027.")).toEqual({
      startsOn: "2027-01-25",
      endsOn: "2027-02-19",
    });
    expect(parseNumericRange("1. – 26.2.", 2027)).toEqual({
      startsOn: "2027-02-01",
      endsOn: "2027-02-26",
    });
    expect(parseNumericRange("1.–26.2.", 2027)).toEqual({
      startsOn: "2027-02-01",
      endsOn: "2027-02-26",
    });
  });

  it("rejects a range without a year, nonexistent days and plain text", () => {
    expect(parseNumericRange("1. – 26.2.")).toBeNull();
    expect(parseNumericRange("1. – 31.6.2027.")).toBeNull();
    expect(parseNumericRange("sutra")).toBeNull();
  });

  it("parses named-month ranges, also with the odd spacing of the FPZ page", () => {
    expect(parseNamedRange("od 1 . do 5. veljače 2027.")).toEqual({
      startsOn: "2027-02-01",
      endsOn: "2027-02-05",
    });
    expect(parseNamedRange("od 30. siječnja do 3. veljače 2027.")).toEqual({
      startsOn: "2027-01-30",
      endsOn: "2027-02-03",
    });
    expect(parseNamedRange("od 30. veljače do 3. ožujka 2027.")).toBeNull();
  });

  it("knows month names in both cases and rejects unknown words", () => {
    expect(monthFromName("Siječnja")).toBe(1);
    expect(monthFromName("studenoga")).toBe(11);
    expect(monthFromName("januar")).toBeNull();
  });

  it("validates real calendar days and normalises text", () => {
    expect(isoDate(2028, 2, 29)).toBe("2028-02-29");
    expect(isoDate(2027, 2, 29)).toBeNull();
    expect(normalizeText("24.-\n28.8. prvi  termin 25 . siječnja")).toBe(
      "24.–28.8. prvi termin 25. siječnja",
    );
  });
});
