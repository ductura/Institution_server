import { describe, expect, it } from "vitest";

import {
  impossibleDatesAndTimes,
  isoDate,
  isoTime,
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

describe("impossibleDatesAndTimes: the one check of every date and time", () => {
  it("accepts every date and time of the saved snapshots' shapes", () => {
    for (const text of [
      "od 1. do 5. veljače 2027. u 23.59 sati",
      "1. 10. 2026.",
      "28.12.2026.–7.1.2027.",
      "18.–22.1.2027.",
      "1.–26.2.",
      "29.2.",
      "7.11. IZVANREDNI ISPITNI ROK (8:00 - 20:00 sati)",
      "do 12 sati",
      "2026./2027.",
    ]) {
      expect(impossibleDatesAndTimes(text), text).toEqual([]);
    }
  });

  it("reports a day that does not exist and a time out of 0-23:0-59", () => {
    expect(impossibleDatesAndTimes("od 31. veljače 2027. u 25.99 sati")).toEqual([
      "nemoguć datum „31. veljače 2027”",
      "nemoguće vrijeme „25.99 sati”",
    ]);
    expect(impossibleDatesAndTimes("29.2.2027. i 31.6. i 30.2.")).toEqual([
      "nemoguć datum „29.2.2027”",
      "nemoguć datum „31.6.”",
      "nemoguć datum „30.2.”",
    ]);
    expect(impossibleDatesAndTimes("(8:00 - 24:00 sati) 8:60 do 24 sati")).toEqual([
      "nemoguće vrijeme „24:00 sati”",
      "nemoguće vrijeme „8:60”",
      "nemoguće vrijeme „24 sati”",
    ]);
  });

  it("gives a time only for real hours and minutes", () => {
    expect(isoTime(0, 0)).toBe("00:00");
    expect(isoTime(23, 59)).toBe("23:59");
    expect(isoTime(24, 0)).toBeNull();
    expect(isoTime(8, 60)).toBeNull();
    expect(isoTime(-1, 0)).toBeNull();
  });
});
