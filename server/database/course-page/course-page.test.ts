// KOL-SRV-MODEL: the course page adapter reads the course, its metadata and rules and the caller's
// assignments of the course; only the relation 'student' reads; anything the database does not
// promise is an error, and a refusal of the database is an outcome. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCoursePagePort } from "./index.ts";

const ID = "00000000-0000-4000-8000-0000000c0001";

const EMPTY = {
  relation: "student",
  courseId: ID,
  name: "Izmišljeni kolegij A",
  academicYear: "2026/2027",
  ects: null,
  semester: null,
  courseStatus: null,
  holderName: null,
  hours: [],
  syllabusUrl: null,
  merlinUrl: null,
  studomatUrl: null,
  examTermsUrl: null,
  source: null,
  retrievedAt: null,
  hasAssessment: false,
  passThreshold: null,
  passThresholdUnit: null,
  signatureCondition: null,
  examCondition: null,
  partialValidity: null,
  enteredByRole: null,
  enteredAt: null,
  elements: null,
  gradeScale: null,
};

const FULL = {
  ...EMPTY,
  ects: 16.5,
  semester: "full_year",
  courseStatus: "mandatory",
  holderName: "Izmišljena Nositeljica",
  hours: [
    { form: "P", hours: 30 },
    { form: "terenska nastava", hours: null },
  ],
  syllabusUrl: "https://primjer.invalid/plan",
  source: "isvu_public",
  retrievedAt: new Date("2026-10-01T08:00:00.000Z"),
  hasAssessment: true,
  passThreshold: 50,
  passThresholdUnit: "percent",
  signatureCondition: "Prisutnost na 70 % nastave.",
  enteredByRole: "holder",
  enteredAt: new Date("2026-12-01T09:30:00.000Z"),
  elements: [
    {
      name: "Kolokvij 1",
      points: 30,
      sharePercent: null,
      threshold: 15,
      thresholdUnit: "points",
      week: 8,
      dueOn: "2026-11-20",
    },
  ],
  gradeScale: [
    { grade: "5", minPoints: 90 },
    { grade: "1", minPoints: null },
  ],
};

const ASSIGNMENT = {
  assignmentId: "00000000-0000-4000-8000-0000000c00a1",
  title: "Izmišljeni seminarski rad",
  courseId: ID,
  courseName: "Izmišljeni kolegij A",
  opensAt: new Date("2026-10-05T08:00:00.000Z"),
  dueAt: new Date("2026-12-20T22:59:00.000Z"),
  workState: "in_progress",
};

/** A withActor whose first query answers `page` and the second `mine`, or throws `error`. */
function over(page: unknown[], mine: unknown[] = [], error?: unknown) {
  const seen: unknown[][] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values: unknown[]) {
        seen.push([token, text, values]);
        if (error !== undefined) throw error;
        const rows = seen.length === 1 ? page : mine;
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createCoursePagePort(withActor), seen };
}

describe("createCoursePagePort", () => {
  it("a course the source says nothing about reads null fields and no rules", async () => {
    const { port, seen } = over([EMPTY]);
    expect(await port.readAsStudent("t", ID)).toEqual({
      status: "read",
      course: {
        courseId: ID,
        name: "Izmišljeni kolegij A",
        academicYear: "2026/2027",
        ects: null,
        semester: null,
        status: null,
        holder: null,
        hours: [],
        links: { syllabus: null, merlin: null, studomat: null, examTerms: null },
        source: null,
        retrievedAt: null,
      },
      assignments: [],
      passingRules: null,
    });
    expect(seen.map(([token, , values]) => [token, values])).toEqual([
      ["t", [ID]],
      ["t", [ID]],
    ]);
    expect(String(seen[0]?.[1])).toContain("institution.course_page($1::uuid)");
    expect(String(seen[1]?.[1])).toContain("institution.student_assignments()");
  });

  it("a filled page maps every field, instants as ISO text", async () => {
    const { port } = over([FULL], [ASSIGNMENT]);
    const read = await port.readAsStudent("t", ID);
    expect(read).toMatchObject({
      status: "read",
      course: {
        ects: 16.5,
        semester: "full_year",
        status: "mandatory",
        holder: "Izmišljena Nositeljica",
        hours: [
          { form: "P", hours: 30 },
          { form: "terenska nastava", hours: null },
        ],
        links: { syllabus: "https://primjer.invalid/plan", merlin: null },
        source: "isvu_public",
        retrievedAt: "2026-10-01T08:00:00.000Z",
      },
      assignments: [
        { ...ASSIGNMENT, opensAt: "2026-10-05T08:00:00.000Z", dueAt: "2026-12-20T22:59:00.000Z" },
      ],
      passingRules: {
        elements: [
          {
            name: "Kolokvij 1",
            points: 30,
            sharePercent: null,
            threshold: { value: 15, unit: "points" },
            week: 8,
            date: "2026-11-20",
          },
        ],
        passThreshold: { value: 50, unit: "percent" },
        signatureCondition: "Prisutnost na 70 % nastave.",
        examCondition: null,
        partialValidity: null,
        gradeScale: [
          { grade: "5", minPoints: 90 },
          { grade: "1", minPoints: null },
        ],
        enteredByRole: "holder",
        enteredAt: "2026-12-01T09:30:00.000Z",
      },
    });
  });

  it("a teacher of the course reads the student page as not_found, without the assignments", async () => {
    const { port, seen } = over([{ ...EMPTY, relation: "teacher" }]);
    expect(await port.readAsStudent("t", ID)).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it("a malformed id is not_found without the database", async () => {
    const { port, seen } = over([EMPTY]);
    expect(await port.readAsStudent("t", "nije-uuid")).toEqual({ status: "not_found" });
    expect(await port.readAsStudent("t", ID.toUpperCase())).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
  ])("the database's %s is %s", async (code, status) => {
    const { port } = over([], [], Object.assign(new Error("odbijeno"), { code }));
    expect(await port.readAsStudent("t", ID)).toEqual({ status });
  });

  it("another database error is thrown", async () => {
    const { port } = over([], [], Object.assign(new Error("kvar"), { code: "57014" }));
    await expect(port.readAsStudent("t", ID)).rejects.toThrow("kvar");
  });

  it.each([
    ["no row", []],
    ["two rows", [EMPTY, EMPTY]],
    ["an unknown relation", [{ ...EMPTY, relation: "admin" }]],
    ["another course", [{ ...EMPTY, courseId: "00000000-0000-4000-8000-0000000c0002" }]],
    ["an unknown semester", [{ ...EMPTY, semester: "spring" }]],
    ["ECTS of zero", [{ ...EMPTY, ects: 0 }]],
    ["ECTS as text", [{ ...EMPTY, ects: "16.5" }]],
    ["an empty holder", [{ ...EMPTY, holderName: "" }]],
    ["hours that are not a list", [{ ...EMPTY, hours: null }]],
    ["an instant as text", [{ ...EMPTY, retrievedAt: "2026-10-01" }]],
    ["rules without elements", [{ ...FULL, elements: null }]],
    ["a threshold without its unit", [{ ...FULL, passThresholdUnit: null }]],
    ["a percent above 100", [{ ...FULL, passThreshold: 101 }]],
    ["an unknown grade", [{ ...FULL, gradeScale: [{ grade: "6", minPoints: null }] }]],
    [
      "a grade twice",
      [
        {
          ...FULL,
          gradeScale: [
            { grade: "5", minPoints: 1 },
            { grade: "5", minPoints: 2 },
          ],
        },
      ],
    ],
    ["a week that is not whole", [{ ...FULL, elements: [{ ...FULL.elements[0], week: 1.5 }] }]],
    [
      "a date that is not a date",
      [{ ...FULL, elements: [{ ...FULL.elements[0], dueOn: "sutra" }] }],
    ],
  ])("an answer with %s is an error", async (_name, rows) => {
    const { port } = over(rows, []);
    await expect(port.readAsStudent("t", ID)).rejects.toThrow("Invalid course page response");
  });

  it.each([
    [
      "an assignment of another course",
      [{ ...ASSIGNMENT, courseId: "00000000-0000-4000-8000-0000000c0002" }],
    ],
    ["the same assignment twice", [ASSIGNMENT, ASSIGNMENT]],
    ["a malformed assignment", [{ ...ASSIGNMENT, workState: "lost" }]],
  ])("assignments with %s are an error", async (_name, mine) => {
    const { port } = over([EMPTY], mine);
    await expect(port.readAsStudent("t", ID)).rejects.toThrow("Invalid course page response");
  });
});
