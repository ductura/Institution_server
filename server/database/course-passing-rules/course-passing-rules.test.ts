// KOL-SRV-PRAVILA: the teacher's rules adapter asks the gate or the writer, then reads the rules
// back through the course page in the same transaction; only the relation 'teacher' reads; a
// refusal of the database is an outcome; anything the database does not promise is an error. All
// values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCoursePassingRulesPort, type PassingRulesInput } from "./index.ts";

const ID = "00000000-0000-4000-8000-0000000c0001";

const PAGE = {
  relation: "teacher",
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
  hasAssessment: true,
  passThreshold: 50,
  passThresholdUnit: "points",
  signatureCondition: null,
  examCondition: "Položen kolokvij.",
  partialValidity: null,
  enteredByRole: "teacher",
  enteredAt: new Date("2026-12-06T10:00:00.000Z"),
  elements: [
    {
      name: "Kolokvij",
      points: 100,
      sharePercent: null,
      threshold: 40,
      thresholdUnit: "points",
      week: 8,
      dueOn: "2026-11-20",
    },
  ],
  gradeScale: [{ grade: "pass", minPoints: 50 }],
};

const RULES: PassingRulesInput = {
  elements: [
    {
      name: "Kolokvij",
      points: 100,
      sharePercent: null,
      threshold: 40,
      thresholdUnit: "points",
      week: 8,
      date: "2026-11-20",
    },
  ],
  passThreshold: 50,
  passThresholdUnit: "points",
  signatureCondition: null,
  examCondition: "Položen kolokvij.",
  partialValidity: null,
  gradeScale: [{ grade: "pass", minPoints: 50 }],
};

const READ = {
  status: "read",
  courseId: ID,
  passingRules: {
    elements: [
      {
        name: "Kolokvij",
        points: 100,
        sharePercent: null,
        threshold: { value: 40, unit: "points" },
        week: 8,
        date: "2026-11-20",
      },
    ],
    passThreshold: { value: 50, unit: "points" },
    signatureCondition: null,
    examCondition: "Položen kolokvij.",
    partialValidity: null,
    gradeScale: [{ grade: "pass", minPoints: 50 }],
    enteredByRole: "teacher",
    enteredAt: "2026-12-06T10:00:00.000Z",
  },
};

/** A withActor whose first query answers `first`, the second `page`, or the first throws `error`. */
function over(first: unknown[], page: unknown[] = [PAGE], error?: unknown) {
  const seen: [string | null | undefined, string, readonly unknown[] | undefined][] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values?: readonly unknown[]) {
        seen.push([token, text, values]);
        if (seen.length === 1 && error !== undefined) throw error;
        const rows = seen.length === 1 ? first : page;
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createCoursePassingRulesPort(withActor), seen };
}

describe("createCoursePassingRulesPort", () => {
  it("a read asks the gate, then the page, and maps the rules", async () => {
    const { port, seen } = over([{ role: "holder" }]);
    expect(await port.read("t", ID)).toEqual(READ);
    expect(seen.map(([token, , values]) => [token, values])).toEqual([
      ["t", [ID]],
      ["t", [ID]],
    ]);
    expect(seen[0]?.[1]).toContain("institution.course_rules_editor($1::uuid)");
    expect(seen[1]?.[1]).toContain("institution.course_page($1::uuid)");
  });

  it("a write sends the rules as JSON, then reads them back", async () => {
    const { port, seen } = over([{ changed: true }]);
    expect(await port.write("t", ID, RULES)).toEqual(READ);
    expect(seen[0]?.[1]).toContain("institution.set_course_passing_rules($1::uuid, $2::jsonb)");
    expect(seen[0]?.[2]).toEqual([ID, JSON.stringify(RULES)]);
    expect(seen[1]?.[1]).toContain("institution.course_page($1::uuid)");
  });

  it("a course without rules reads null", async () => {
    const { port } = over(
      [{ changed: false }],
      [{ ...PAGE, hasAssessment: false, elements: null, gradeScale: null }],
    );
    expect(await port.write("t", ID, RULES)).toEqual({
      status: "read",
      courseId: ID,
      passingRules: null,
    });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
  ])("%s of the database is %s", async (code, status) => {
    const { port } = over([], [], Object.assign(new Error("odbijeno"), { code }));
    expect(await port.read("t", ID)).toEqual({ status });
    const again = over([], [], Object.assign(new Error("odbijeno"), { code }));
    expect(await again.port.write("t", ID, RULES)).toEqual({ status });
  });

  it("any other error of the database is thrown", async () => {
    const { port } = over([], [], Object.assign(new Error("kvar"), { code: "57014" }));
    await expect(port.read("t", ID)).rejects.toThrow("kvar");
  });

  it("an id that is not a lowercase uuid is not_found without asking", async () => {
    const { port, seen } = over([{ role: "teacher" }]);
    expect(await port.read("t", ID.toUpperCase())).toEqual({ status: "not_found" });
    expect(await port.write("t", "nije-uuid", RULES)).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });

  it.each([
    ["an unknown role from the gate", [{ role: "student" }], [PAGE]],
    ["no row from the gate", [], [PAGE]],
    ["a page read as a student", [{ role: "teacher" }], [{ ...PAGE, relation: "student" }]],
    [
      "a page of another course",
      [{ role: "teacher" }],
      [{ ...PAGE, courseId: "00000000-0000-4000-8000-0000000c0002" }],
    ],
    ["no page", [{ role: "teacher" }], []],
    ["a broken threshold", [{ role: "teacher" }], [{ ...PAGE, passThresholdUnit: null }]],
  ])("%s is an error", async (_name, first, page) => {
    const { port } = over(first, page);
    await expect(port.read("t", ID)).rejects.toThrow();
  });

  it("a writer that answers no boolean is an error", async () => {
    const { port } = over([{ changed: "da" }]);
    await expect(port.write("t", ID, RULES)).rejects.toThrow();
  });
});
