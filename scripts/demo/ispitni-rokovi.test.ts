import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { missingTerms, nearestTerm, parseArgs, parsePlan, zagrebToday } from "./ispitni-rokovi.ts";

const fixture = () =>
  JSON.parse(readFileSync(new URL("./ispitni-rokovi.json", import.meta.url), "utf8")) as {
    demoOnly: boolean;
    institutions: { localFixtureKey: string; posts: Record<string, unknown>[] }[];
  };

const term = (startsOn: string, name = `Rok ${startsOn}`) => ({
  name,
  startsOn,
  sourceUrl: "https://fakultet.example/rokovi",
});

describe("parsePlan", () => {
  it("reads the committed fixture: five https terms for each institution", () => {
    const plan = parsePlan(fixture());
    expect(plan.erf).toHaveLength(5);
    expect(plan.fpz).toHaveLength(5);
    for (const post of [...plan.erf, ...plan.fpz]) {
      expect(post.sourceUrl.startsWith("https://")).toBe(true);
      expect(post.name.length).toBeLessThanOrEqual(120);
    }
  });

  it("refuses a fixture that is not marked demoOnly", () => {
    expect(() => parsePlan({ ...fixture(), demoOnly: false })).toThrow(/demoOnly/u);
  });

  it("refuses an unknown key, an extra field and a plain http source", () => {
    const unknown = fixture();
    unknown.institutions[0]!.localFixtureKey = "x";
    expect(() => parsePlan(unknown)).toThrow(/unknown key/u);
    const extra = fixture();
    extra.institutions[0]!.posts[0]!.termId = "1";
    expect(() => parsePlan(extra)).toThrow(/erf\[0\]/u);
    const http = fixture();
    http.institutions[1]!.posts[0]!.sourceUrl = "http://fakultet.example/";
    expect(() => parsePlan(http)).toThrow(/fpz\[0\]/u);
  });
});

describe("missingTerms", () => {
  it("names the posted terms absent from the list, matching day, name and source", () => {
    const posted = [term("2027-01-18"), term("2027-01-25")];
    const listed = [
      term("2027-01-18"),
      { ...term("2027-01-25"), sourceUrl: "https://drugo.example/" },
    ];
    expect(missingTerms(posted, listed)).toEqual([term("2027-01-25")]);
    expect(missingTerms(posted, [...posted, term("2027-06-07")])).toEqual([]);
  });
});

describe("nearestTerm", () => {
  it("takes the earliest term on or after today; today's term still counts", () => {
    const listed = [term("2027-01-25"), term("2026-11-07"), term("2027-01-18")];
    expect(nearestTerm(listed, "2026-12-04")).toEqual(term("2027-01-18"));
    expect(nearestTerm(listed, "2027-01-18")).toEqual(term("2027-01-18"));
    expect(nearestTerm(listed, "2027-01-26")).toBeNull();
  });
});

describe("parseArgs", () => {
  it("takes the pnpm lokalno flags and a student, defaulting to the seeded one", () => {
    expect(parseArgs([])).toEqual({ direct: false, student: "demo-student" });
    expect(parseArgs(["--izravno", "--student=demo-student-2"])).toEqual({
      direct: true,
      student: "demo-student-2",
    });
    expect(parseArgs(["--izvor=http://localhost:3000"]).origin).toBe("http://localhost:3000");
  });

  it("refuses an unknown flag, such as the English --direct, and a doubled student", () => {
    expect(() => parseArgs(["--direct"])).toThrow(/--izravno/u);
    expect(() => parseArgs(["--student=a", "--student=b"])).toThrow(/twice/u);
  });
});

describe("zagrebToday", () => {
  it("dates by Zagreb time, not UTC", () => {
    expect(zagrebToday(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-05");
    expect(zagrebToday(new Date("2026-07-01T21:59:00Z"))).toBe("2026-07-01");
  });
});
