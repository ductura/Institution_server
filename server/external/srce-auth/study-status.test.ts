import { describe, expect, test } from "vitest";

import { identityFromClaims } from "./claims.ts";
import {
  PROGRAM_YEARS_CLAIM,
  STUDY_LEVEL_CLAIM,
  foldDiacritics,
  STUDY_LEVEL_VALUES,
  studyStatusFromClaims,
  YEAR_OF_STUDY_CLAIM,
} from "./study-status.ts";

// SRV-MENTOR-PRAVO: the study status a login releases. Invented values only.
const claims = (level: unknown, year: unknown, years: unknown) => ({
  [STUDY_LEVEL_CLAIM]: level,
  [YEAR_OF_STUDY_CLAIM]: year,
  [PROGRAM_YEARS_CLAIM]: years,
});

// The whole code list of hrEduPersonStudentCategory in the hrEdu schema
// register (www.aaiedu.hr/sheme, read 12 Dec 2026) and the level each gives.
const REGISTER: ReadonlyArray<readonly [string, string | undefined]> = [
  ["izvanredni student:diplomski sveučilišni studij", "graduate"],
  ["izvanredni student:doktorski studij", undefined],
  ["izvanredni student:integrirani studij", "integrated"],
  ["izvanredni student:pred-bolonjski studij", undefined],
  ["izvanredni student:preddiplomski stručni studij", "undergraduate"],
  ["izvanredni student:preddiplomski sveučilišni studij", "undergraduate"],
  ["izvanredni student:specijalistički diplomski stručni studij", "graduate"],
  ["izvanredni student:specijalistički poslijediplomski studij", undefined],
  ["mirovanje statusa studenta", undefined],
  ["osnovnoškolac", undefined],
  ["redoviti student:diplomski sveučilišni studij", "graduate"],
  ["redoviti student:doktorski studij", undefined],
  ["redoviti student:integrirani studij", "integrated"],
  ["redoviti student:pred-bolonjski studij", undefined],
  ["redoviti student:preddiplomski stručni studij", "undergraduate"],
  ["redoviti student:preddiplomski sveučilišni studij", "undergraduate"],
  ["redoviti student:specijalistički diplomski stručni studij", "graduate"],
  ["redoviti student:specijalistički poslijediplomski studij", undefined],
  ["srednjoškolac", undefined],
];

const UNDERGRADUATE = "redoviti student:preddiplomski sveučilišni studij";
const GRADUATE = "redoviti student:diplomski sveučilišni studij";

describe("studyStatusFromClaims", () => {
  test.each(REGISTER)("reads the register value %j as %j", (value, level) => {
    expect(studyStatusFromClaims(claims([value], ["1"], ["5"]))?.level).toBe(level);
  });

  test("maps no value outside the register", () => {
    const mapped = REGISTER.filter(([, level]) => level !== undefined).map(([value]) => value);
    expect(Object.keys(STUDY_LEVEL_VALUES).sort()).toStrictEqual(mapped.map(foldDiacritics).sort());
  });

  test.each([
    ["the composed form", GRADUATE.normalize("NFC")],
    ["the decomposed form", GRADUATE.normalize("NFD")],
    ["the form without diacritics", "redoviti student:diplomski sveucilisni studij"],
  ])("reads %s of a register value alike", (_name, value) => {
    expect(studyStatusFromClaims(claims([value], ["1"], ["2"]))?.level).toBe("graduate");
  });

  test("drops combining marks only, never a compatibility form", () => {
    expect(foldDiacritics("sveučilišni")).toBe("sveucilisni");
    expect(foldDiacritics("ｄiplomski")).toBe("ｄiplomski");
    expect(
      studyStatusFromClaims(
        claims(["redoviti student:ｄiplomski sveučilišni studij"], ["1"], ["2"]),
      ),
    ).toBeUndefined();
  });

  test.each([
    [[UNDERGRADUATE], ["3"], ["3"], { level: "undergraduate", yearOfStudy: 3, programYears: 3 }],
    [
      "izvanredni student:preddiplomski stručni studij",
      "2",
      "4",
      { level: "undergraduate", yearOfStudy: 2, programYears: 4 },
    ],
    [[GRADUATE], ["1"], ["2"], { level: "graduate", yearOfStudy: 1, programYears: 2 }],
    [
      ["redoviti student:integrirani studij"],
      ["5"],
      ["5"],
      { level: "integrated", yearOfStudy: 5, programYears: 5 },
    ],
  ])("reads %j year %j of %j", (level, year, years, expected) => {
    expect(studyStatusFromClaims(claims(level, year, years))).toStrictEqual(expected);
  });

  test.each([
    ["no attribute at all", {}],
    ["a doctoral student", claims(["redoviti student:doktorski studij"], ["1"], ["3"])],
    ["the bare programme without the kind of student", claims(["diplomski"], ["1"], ["2"])],
    ["an unknown kind of student", claims(["student:diplomski sveučilišni studij"], ["1"], ["2"])],
    ["a level in another case", claims([GRADUATE.toUpperCase()], ["1"], ["2"])],
    ["a level with a blank", claims([` ${GRADUATE}`], ["1"], ["2"])],
    ["a level with a dotless i", claims([GRADUATE.replace("i", "ı")], ["1"], ["2"])],
    ["an inherited key as the level", claims(["toString"], ["1"], ["2"])],
    ["two values of the level", claims([GRADUATE, UNDERGRADUATE], ["1"], ["2"])],
    ["an empty array", claims([], ["1"], ["2"])],
    ["a hole in the array", claims(new Array(1), ["1"], ["2"])],
    ["a number as the year", claims([GRADUATE], [1], ["2"])],
    ["year zero", claims([GRADUATE], ["0"], ["2"])],
    ["year nine", claims([UNDERGRADUATE], ["9"], ["9"])],
    ["a year with a sign", claims([GRADUATE], ["+1"], ["2"])],
    ["a year with a blank", claims([GRADUATE], ["1 "], ["2"])],
    ["a year past the programme", claims([UNDERGRADUATE], ["4"], ["3"])],
    ["no length of the programme", claims([GRADUATE], ["1"], undefined)],
    ["no year", claims([GRADUATE], undefined, ["2"])],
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
      ...claims([UNDERGRADUATE], ["3"], ["3"]),
    });
    expect(result.ok && result.identity.studyStatus).toStrictEqual({
      level: "undergraduate",
      yearOfStudy: 3,
      programYears: 3,
    });
  });

  test("a status in userinfo takes precedence, as every attribute there", () => {
    const result = identityFromClaims(
      { ...base, hrEduPersonAffiliation: ["student"], ...claims([UNDERGRADUATE], ["2"], ["3"]) },
      { sub: base.sub, ...claims([GRADUATE], ["1"], ["2"]) },
    );
    expect(result.ok && result.identity.studyStatus?.level).toBe("graduate");
  });

  test("without the student affiliation the status is not read", () => {
    const result = identityFromClaims({
      ...base,
      hrEduPersonAffiliation: ["djelatnik"],
      ...claims([GRADUATE], ["1"], ["2"]),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && "studyStatus" in result.identity).toBe(false);
  });

  test("an invalid status costs the status, never the login", () => {
    const result = identityFromClaims({
      ...base,
      hrEduPersonAffiliation: ["student"],
      ...claims([GRADUATE], ["7"], ["2"]),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.identity.studentEligible).toBe(true);
    expect(result.ok && "studyStatus" in result.identity).toBe(false);
  });
});
