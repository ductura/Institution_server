import { expect, it } from "vitest";

import { reportCount, shapeReport } from "./index.ts";

// NF-A-IZVJESCE-DEKANAT-SRV: small groups are hidden, empty groups are left out.
const raw = (dimension: string, groupKey: string, extra: object = {}) => ({
  dimension,
  groupKey,
  groupStart: null,
  works: 0,
  submitted: 0,
  defended: 0,
  courses: 0,
  activeAssignments: 0,
  ...extra,
});

it.each([
  [0, "<5"],
  [1, "<5"],
  [4, "<5"],
  [5, 5],
  [6, 6],
  [1000, 1000],
])("a count of %i is shown as %s", (n, shown) => {
  expect(reportCount(n)).toBe(shown);
});

it("an empty database gives a valid, empty report", () => {
  const report = shapeReport([]);
  expect(report).toEqual({
    minimumGroup: 5,
    academicYears: [],
    workTypes: [],
    stages: [],
    examTerms: [],
  });
});

it("hides each count below five and keeps the others, newest year first", () => {
  const report = shapeReport([
    raw("academic_year", "2025/2026", { works: 4, courses: 5 }),
    raw("academic_year", "2026/2027", {
      works: 20,
      submitted: 1,
      defended: 0,
      activeAssignments: 8,
    }),
    raw("work_type", "bachelor_thesis", { works: 5, submitted: 4 }),
    raw("stage", "defended", { works: 0 }),
    raw("exam_term", "Zimski rok", { groupStart: "2027-02-01", works: 2, defended: 2 }),
  ]);
  expect(report.academicYears.map((y) => y.academicYear)).toEqual(["2026/2027", "2025/2026"]);
  expect(report.academicYears[0]).toMatchObject({
    works: 20,
    submitted: "<5",
    defended: "<5",
    courses: "<5",
    activeAssignments: 8,
  });
  expect(report.academicYears[1]).toMatchObject({ works: "<5", courses: 5 });
  expect(report.workTypes).toEqual([
    { workType: "bachelor_thesis", works: 5, submitted: "<5", defended: "<5" },
  ]);
  expect(report.stages).toEqual([]);
  expect(report.examTerms).toEqual([
    { name: "Zimski rok", startsOn: "2027-02-01", works: "<5", defended: "<5" },
  ]);
});
