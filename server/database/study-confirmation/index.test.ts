// IDN-1-SRV: a row of app.institution_study_status is read as a status, as no status, or not at all.
import { describe, expect, it } from "vitest";

import { studyStatusOf } from "./index.ts";

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const row = {
  source: "institution",
  studyLevel: "undergraduate",
  yearOfStudy: 3,
  programYears: 3,
  recordedAt: new Date("2026-12-01T08:00:00.000Z"),
  confirmedBy: ADMIN,
  givenName: "Iva",
  familyName: "Testić",
};
const none = Object.fromEntries(Object.keys(row).map((key) => [key, null]));

describe("studyStatusOf", () => {
  it("names who confirmed it, with the name or without one", () => {
    expect(studyStatusOf(row)).toEqual({
      source: "institution",
      studyLevel: "undergraduate",
      yearOfStudy: 3,
      programYears: 3,
      recordedAt: "2026-12-01T08:00:00.000Z",
      confirmedBy: { personId: ADMIN, name: { givenName: "Iva", familyName: "Testić" } },
    });
    expect(studyStatusOf({ ...row, givenName: null, familyName: null })?.confirmedBy).toEqual({
      personId: ADMIN,
      name: null,
    });
  });

  it("reads a status from AAI or ISVU without a person, and a row of nulls as none", () => {
    const aai = { ...row, source: "aai", confirmedBy: null, givenName: null, familyName: null };
    expect(studyStatusOf(aai)?.confirmedBy).toBeNull();
    expect(studyStatusOf(none)).toBeNull();
  });

  it.each([
    ["a confirmation without its person", { ...row, confirmedBy: null }],
    ["a status from AAI with a person", { ...row, source: "aai" }],
    ["half a name", { ...row, familyName: null }],
    ["a year that is no number", { ...row, yearOfStudy: "3" }],
    ["no time", { ...row, recordedAt: "nikad" }],
    ["values without a source", { ...none, yearOfStudy: 3 }],
  ])("refuses %s", (_name, value) => {
    expect(() => studyStatusOf(value)).toThrow("invalid study status row");
  });
});
