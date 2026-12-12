import { describe, expect, test } from "vitest";

import { identityFromClaims } from "./claims.ts";
import {
  PROGRAM_YEARS_CLAIM,
  STUDY_LEVEL_CLAIM,
  studyStatusFromClaims,
  YEAR_OF_STUDY_CLAIM,
} from "./study-status.ts";

// SRV-MENTOR-PRAVO: the study status a login releases. Invented values only.
const claims = (level: unknown, year: unknown, years: unknown) => ({
  [STUDY_LEVEL_CLAIM]: level,
  [YEAR_OF_STUDY_CLAIM]: year,
  [PROGRAM_YEARS_CLAIM]: years,
});

describe("studyStatusFromClaims", () => {
  test.each([
    [["prijediplomski"], ["3"], ["3"], { level: "undergraduate", yearOfStudy: 3, programYears: 3 }],
    ["preddiplomski", "2", "4", { level: "undergraduate", yearOfStudy: 2, programYears: 4 }],
    [["diplomski"], ["1"], ["2"], { level: "graduate", yearOfStudy: 1, programYears: 2 }],
    [["integrirani"], ["5"], ["5"], { level: "integrated", yearOfStudy: 5, programYears: 5 }],
  ])("reads %j year %j of %j", (level, year, years, expected) => {
    expect(studyStatusFromClaims(claims(level, year, years))).toStrictEqual(expected);
  });

  test.each([
    ["no attribute at all", {}],
    ["an unknown level", claims(["doktorski"], ["1"], ["3"])],
    ["a level in another case", claims(["Diplomski"], ["1"], ["2"])],
    ["a level with a blank", claims([" diplomski"], ["1"], ["2"])],
    ["an inherited key as the level", claims(["toString"], ["1"], ["2"])],
    ["two values of the level", claims(["diplomski", "prijediplomski"], ["1"], ["2"])],
    ["an empty array", claims([], ["1"], ["2"])],
    ["a hole in the array", claims(new Array(1), ["1"], ["2"])],
    ["a number as the year", claims(["diplomski"], [1], ["2"])],
    ["year zero", claims(["diplomski"], ["0"], ["2"])],
    ["year nine", claims(["prijediplomski"], ["9"], ["9"])],
    ["a year with a sign", claims(["diplomski"], ["+1"], ["2"])],
    ["a year with a blank", claims(["diplomski"], ["1 "], ["2"])],
    ["a year past the programme", claims(["prijediplomski"], ["4"], ["3"])],
    ["no length of the programme", claims(["diplomski"], ["1"], undefined)],
    ["no year", claims(["diplomski"], undefined, ["2"])],
  ])("gives nothing for %s", (_name, input) => {
    expect(studyStatusFromClaims(input)).toBeUndefined();
  });
});

describe("identityFromClaims and the study status", () => {
  const base = {
    sub: "sub-izmisljeni",
    hrEduPersonUniqueID: ["izmisljeni@primjer.invalid"],
    hrEduPersonHomeOrg: ["primjer.invalid"],
  };

  test("a student's login carries the status", () => {
    const result = identityFromClaims({
      ...base,
      hrEduPersonAffiliation: ["student"],
      ...claims(["prijediplomski"], ["3"], ["3"]),
    });
    expect(result.ok && result.identity.studyStatus).toStrictEqual({
      level: "undergraduate",
      yearOfStudy: 3,
      programYears: 3,
    });
  });

  test("a status in userinfo takes precedence, as every attribute there", () => {
    const result = identityFromClaims(
      { ...base, hrEduPersonAffiliation: ["student"], ...claims(["prijediplomski"], ["2"], ["3"]) },
      { sub: base.sub, ...claims(["diplomski"], ["1"], ["2"]) },
    );
    expect(result.ok && result.identity.studyStatus?.level).toBe("graduate");
  });

  test("without the student affiliation the status is not read", () => {
    const result = identityFromClaims({
      ...base,
      hrEduPersonAffiliation: ["djelatnik"],
      ...claims(["diplomski"], ["1"], ["2"]),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && "studyStatus" in result.identity).toBe(false);
  });

  test("an invalid status costs the status, never the login", () => {
    const result = identityFromClaims({
      ...base,
      hrEduPersonAffiliation: ["student"],
      ...claims(["diplomski"], ["7"], ["2"]),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.identity.studentEligible).toBe(true);
    expect(result.ok && "studyStatus" in result.identity).toBe(false);
  });
});
