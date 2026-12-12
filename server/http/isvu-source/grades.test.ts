// NF-N-ISVU-OCJ-SRV: the request bodies of the teacher's grade export and the
// in-memory store that is the only place a grade is held. All values invented.
import { describe, expect, it } from "vitest";

import {
  createIsvuGradeExports,
  IsvuGradeRollback,
  isvuGradeConfirmationOf,
  isvuGradePreviewOf,
  type WithActor,
} from "../../database/index.ts";

import { createGradePreviews, parseGradeConfirmBody, parseGradePreviewBody } from "./grades.ts";

const A = "3a5b7c9d-1e2f-4a3b-8c4d-5e6f7a8b9ca1";
const B = "3a5b7c9d-1e2f-4a3b-8c4d-5e6f7a8b9ca2";
const ok = { sourceCourseKey: "SYN-101", grades: [{ studentId: A, grade: 4 }] };

describe("parseGradePreviewBody", () => {
  it("takes a key, optional assignment and 1 to 1000 typed grades, ids in lower case", () => {
    expect(parseGradePreviewBody(ok)).toEqual({ ...ok, assignmentId: null });
    expect(
      parseGradePreviewBody({
        sourceCourseKey: "SYN-101",
        assignmentId: B.toUpperCase(),
        grades: [
          { studentId: A.toUpperCase(), grade: 1 },
          { studentId: B, grade: 5 },
        ],
      }),
    ).toEqual({
      sourceCourseKey: "SYN-101",
      assignmentId: B,
      grades: [
        { studentId: A, grade: 1 },
        { studentId: B, grade: 5 },
      ],
    });
    expect(parseGradePreviewBody({ ...ok, assignmentId: null })?.assignmentId).toBeNull();
  });

  it("keeps the teacher's order: nothing is sorted by grade", () => {
    const grades = [
      { studentId: B, grade: 2 },
      { studentId: A, grade: 5 },
    ];
    expect(parseGradePreviewBody({ sourceCourseKey: "K", grades })?.grades).toEqual(grades);
  });

  it.each([
    ["no grades", { sourceCourseKey: "SYN-101", grades: [] }],
    ["grade 0", { ...ok, grades: [{ studentId: A, grade: 0 }] }],
    ["grade 6", { ...ok, grades: [{ studentId: A, grade: 6 }] }],
    ["grade 2.5", { ...ok, grades: [{ studentId: A, grade: 2.5 }] }],
    ["grade as text", { ...ok, grades: [{ studentId: A, grade: "4" }] }],
    [
      "a student twice",
      {
        ...ok,
        grades: [
          { studentId: A, grade: 4 },
          { studentId: A.toUpperCase(), grade: 3 },
        ],
      },
    ],
    ["a bad student id", { ...ok, grades: [{ studentId: "nije-uuid", grade: 4 }] }],
    ["an extra row field", { ...ok, grades: [{ studentId: A, grade: 4, average: 4 }] }],
    ["an extra field", { ...ok, proposal: true }],
    ["a bad key", { ...ok, sourceCourseKey: "ima razmak" }],
    ["no key", { grades: ok.grades }],
    ["a bad assignment", { ...ok, assignmentId: "nije-uuid" }],
    [
      "1001 rows",
      {
        ...ok,
        grades: Array.from({ length: 1001 }, (_, i) => ({
          studentId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          grade: 3,
        })),
      },
    ],
    ["an array", [ok]],
    ["null", null],
  ])("refuses %s", (_name, value) => {
    expect(parseGradePreviewBody(value)).toBeNull();
  });

  it("takes exactly 1000 rows", () => {
    const grades = Array.from({ length: 1000 }, (_, i) => ({
      studentId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      grade: 3,
    }));
    expect(parseGradePreviewBody({ sourceCourseKey: "K", grades })?.grades).toHaveLength(1000);
  });
});

describe("parseGradeConfirmBody", () => {
  it("takes exactly a request key", () => {
    expect(parseGradeConfirmBody({ requestKey: A.toUpperCase() })).toEqual({ requestKey: A });
    expect(parseGradeConfirmBody({ requestKey: "x" })).toBeNull();
    expect(parseGradeConfirmBody({ requestKey: A, grades: [] })).toBeNull();
    expect(parseGradeConfirmBody({})).toBeNull();
  });
});

describe("createGradePreviews", () => {
  const held = (expiresAtMs: number) => ({
    courseId: "c",
    sourceCourseKey: "K",
    expiresAtMs,
    ready: [{ identifier: "x@demo.ductus.test", grade: 4 }],
  });

  it("gives a preview back only for its course and until it expires", () => {
    let now = 1000;
    const previews = createGradePreviews(() => now);
    expect(previews.hold("e", held(2000))).toBe(true);
    expect(previews.take("e", "other")).toBeUndefined();
    expect(previews.take("e", "c")?.ready).toHaveLength(1);
    now = 2000;
    expect(previews.take("e", "c")).toBeUndefined();
    now = 1000;
    expect(previews.take("e", "c")).toBeUndefined();
  });

  it("drops an abandoned preview by its timer, without any request", async () => {
    let now = 0;
    const previews = createGradePreviews(() => now, 10, 5);
    try {
      previews.hold("e", held(100));
      now = 100;
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(previews.size()).toBe(0);
    } finally {
      previews.close();
    }
  });

  it("marks a delivered batch and keeps the rest of the preview", () => {
    const previews = createGradePreviews(() => 0);
    previews.hold("e", held(10));
    previews.delivered("e");
    expect(previews.take("e", "c")).toMatchObject({ delivered: true, ready: held(10).ready });
    previews.close();
  });

  it("forgets a confirmed preview", () => {
    const previews = createGradePreviews(() => 0);
    previews.hold("e", held(10));
    previews.forget("e");
    expect(previews.take("e", "c")).toBeUndefined();
  });

  it("holds at most its limit, making room only from expired previews", () => {
    let now = 0;
    const previews = createGradePreviews(() => now, 2);
    expect(previews.hold("a", held(10))).toBe(true);
    expect(previews.hold("b", held(100))).toBe(true);
    expect(previews.hold("c", held(100))).toBe(false);
    now = 10;
    expect(previews.hold("c", held(100))).toBe(true);
    expect(previews.take("a", "c")).toBeUndefined();
    expect(previews.take("b", "c")).toBeDefined();
  });
});

describe("createIsvuGradeExports", () => {
  const EXPORT = "5d1c2b3a-4f5e-4a6b-9c7d-8e9f0a1b2ca1";
  // The database's own (snake_case) answers, as JSON text.
  const row = (json: string) => JSON.parse(json) as Record<string, unknown>;
  const previewed = row(
    `{"outcome":"previewed","export_id":"${EXPORT}","expires_at":"2026-12-12T10:30:00.000Z",` +
      `"students":[{"student_id":"${A}","identifier":"demo-student-3@demo.ductus.test"}]}`,
  );
  /** A withActor that, like the real one, commits only when `run` resolves. */
  const fake = (answer: unknown, error?: { code: string }) => {
    const log: string[] = [];
    const withActor: WithActor = async (_token, run) => {
      log.push("begin");
      try {
        const value = await run({
          async query<Row>() {
            if (error) throw error;
            return { rows: [{ answer, slug: "demo-fakultet" }] as Row[], rowCount: 1 };
          },
        });
        log.push("commit");
        return value;
      } catch (thrown) {
        log.push("rollback");
        throw thrown;
      }
    };
    return { exports: createIsvuGradeExports(withActor), log };
  };
  const input = { courseId: A, assignmentId: null, studentIds: [A] };

  it("rolls the step back and answers the rollback's answer when `within` refuses", async () => {
    const { exports, log } = fake(previewed);
    const step = await exports.preview("t", input, async () => {
      throw new IsvuGradeRollback("disabled");
    });
    expect(step).toEqual({ status: "rolled_back", value: "disabled" });
    expect(log).toEqual(["begin", "rollback"]);
  });

  it("commits only after `within` resolved, and hands it the institution's slug", async () => {
    const { exports, log } = fake(previewed);
    const step = await exports.preview("t", input, async (p) => p.institutionSlug);
    expect(step).toEqual({ status: "done", value: "demo-fakultet" });
    expect(log).toEqual(["begin", "commit"]);
  });

  it("answers practice_assignment without calling `within`, and maps the refusal codes", async () => {
    let called = false;
    const practice = await fake({ outcome: "practice_assignment" }).exports.preview(
      "t",
      input,
      async () => {
        called = true;
      },
    );
    expect(practice).toEqual({ status: "practice_assignment" });
    expect(called).toBe(false);
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
      ["ZD404", "not_found"],
      ["ZD422", "invalid"],
    ] as const) {
      expect(await fake(null, { code }).exports.preview("t", input, async () => 1)).toEqual({
        status,
      });
    }
    await expect(
      fake(null, { code: "XX000" }).exports.preview("t", input, async () => 1),
    ).rejects.toThrow();
  });

  it("refuses a malformed answer of the database", () => {
    expect(() => isvuGradePreviewOf({ ...previewed, ...row('{"export_id":"x"}') })).toThrow();
    expect(() =>
      isvuGradePreviewOf({ ...previewed, students: [{ student_id: A, identifier: "bez-domene" }] }),
    ).toThrow();
    expect(() =>
      isvuGradeConfirmationOf(row('{"outcome":"confirmed","sent_count":-1,"confirmed_at":"x"}')),
    ).toThrow();
    expect(isvuGradeConfirmationOf({ outcome: "expired" }, "s")).toEqual({
      institutionSlug: "s",
      outcome: "expired",
    });
  });
});
