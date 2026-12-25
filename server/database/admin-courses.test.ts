// The administrator's course port (SRV-12) over a fake withActor: the
// statement and parameters, every refusal by SQLSTATE and a row of the wrong
// form as unavailable. The port never throws. All values are invented.
import { describe, expect, it } from "vitest";

import { createAdminCourses } from "./admin-courses.ts";
import type { WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-admina-0000000000000000001";
const ID = "7e1a2b3c-4d5e-4f60-8a71-b2c3d4e5f601";
const HOLDER = "8f2b3c4d-5e6f-4a71-9b82-c3d4e5f60702";
const COURSE = {
  name: "Izmišljeni seminar",
  academicYear: "2026/2027",
  aiPolicy: "encouraged",
  holderId: HOLDER,
  groups: [] as string[],
};

const seen: { text: string; values: readonly unknown[] }[] = [];
const answering =
  (rows: unknown[]): WithActor =>
  async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        seen.push({ text, values });
        return { rows: rows as never[], rowCount: rows.length };
      },
    });
const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("refused"), { code });
  };

describe("createAdminCourses", () => {
  it("calls admin_create_course(name, year, policy, holder, level); the id in lower case", async () => {
    seen.length = 0;
    const port = createAdminCourses(answering([{ id: ID.toUpperCase() }]));
    expect(await port.createCourse(TOKEN, COURSE)).toEqual({
      status: "created",
      id: ID,
      groups: [],
    });
    expect(seen).toEqual([
      {
        text: expect.stringContaining("institution.admin_create_course("),
        values: ["Izmišljeni seminar", "2026/2027", "encouraged", HOLDER, null],
      },
    ]);
  });

  it("AI-RAZINE-KOLEGIJ-SRV: passes the level the administrator chose", async () => {
    seen.length = 0;
    const port = createAdminCourses(answering([{ id: ID }]));
    await port.createCourse(TOKEN, { ...COURSE, aiLevelKey: "jezik-uz-izjavu" });
    expect(seen.map((s) => s.values)).toEqual([
      ["Izmišljeni seminar", "2026/2027", "encouraged", HOLDER, "jezik-uz-izjavu"],
    ]);
  });

  it.each([
    ["ZD401", { status: "unauthenticated" }],
    ["ZD403", { status: "forbidden" }],
    ["ZD409", { status: "conflict" }],
    ["ZD422", { status: "invalid" }],
    ["08006", { status: "unavailable", reason: "database_error" }],
  ])("%s", async (code, outcome) => {
    expect(await createAdminCourses(failing(code)).createCourse(TOKEN, COURSE)).toEqual(outcome);
  });

  it("a row of another form is unavailable", async () => {
    expect(await createAdminCourses(answering([{ id: 7 }])).createCourse(TOKEN, COURSE)).toEqual({
      status: "unavailable",
      reason: "admin_course_malformed",
    });
  });
});

// F4 wave 2 #9 (1.9): the course's first groups in the course's transaction.
describe("createAdminCourses with groups", () => {
  const G1 = "9a3c4d5e-6f70-4b82-8c93-d4e5f6071803";
  const G2 = "9a3c4d5e-6f70-4b82-8c93-d4e5f6071804";
  const WITH_GROUPS = { ...COURSE, groups: ["Grupa A", "Grupa B"] };
  /** One answer per statement, in order; a thrown answer is a refusal of that statement. */
  const scripted = (answers: (unknown[] | Error)[]) => {
    const texts: { text: string; values: readonly unknown[] }[] = [];
    let rolledBack = false;
    const withActor: WithActor = async (_token, fn) => {
      try {
        return await fn({
          query: async (text: string, values: readonly unknown[] = []) => {
            texts.push({ text, values });
            const answer = answers[texts.length - 1] ?? [];
            if (answer instanceof Error) throw answer;
            return { rows: answer as never[], rowCount: answer.length };
          },
        });
      } catch (thrown) {
        rolledBack = true;
        throw thrown;
      }
    };
    return { withActor, texts, rolledBack: () => rolledBack };
  };

  it("creates the course, reads its groups and makes each, in the request's order", async () => {
    const db = scripted([[{ id: ID }], [], [{ id: G1.toUpperCase() }], [{ id: G2 }]]);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, WITH_GROUPS)).toEqual({
      status: "created",
      id: ID,
      groups: [
        { id: G1, name: "Grupa A" },
        { id: G2, name: "Grupa B" },
      ],
    });
    expect(db.texts).toEqual([
      {
        text: expect.stringContaining("institution.admin_create_course("),
        values: expect.any(Array),
      },
      { text: "SELECT group_id, name FROM institution.course_groups($1::uuid)", values: [ID] },
      {
        text: "SELECT institution.create_seminar_group($1::uuid, $2::text) AS id",
        values: [ID, "Grupa A"],
      },
      {
        text: "SELECT institution.create_seminar_group($1::uuid, $2::text) AS id",
        values: [ID, "Grupa B"],
      },
    ]);
    expect(db.rolledBack()).toBe(false);
  });

  it("a replay with the same groups answers their ids", async () => {
    const existing = [
      { group_id: G2, name: "Grupa B" },
      { group_id: G1, name: "Grupa A" },
    ];
    const db = scripted([[{ id: ID }], existing, [{ id: G1 }], [{ id: G2 }]]);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, WITH_GROUPS)).toMatchObject({
      status: "created",
      groups: [{ id: G1 }, { id: G2 }],
    });
  });

  it.each([
    ["fewer groups", [{ group_id: G1, name: "Grupa A" }]],
    [
      "other groups",
      [
        { group_id: G1, name: "Grupa A" },
        { group_id: G2, name: "Grupa C" },
      ],
    ],
  ])("a course that already has %s is conflict and rolls back", async (_name, existing) => {
    const db = scripted([[{ id: ID }], existing]);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, WITH_GROUPS)).toEqual({
      status: "conflict",
    });
    expect(db.texts).toHaveLength(2);
    expect(db.rolledBack()).toBe(true);
  });

  it("a name the database refuses (ZD422) is invalid and rolls the course back", async () => {
    const db = scripted([[{ id: ID }], [], Object.assign(new Error("refused"), { code: "ZD422" })]);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, WITH_GROUPS)).toEqual({
      status: "invalid",
    });
    expect(db.rolledBack()).toBe(true);
  });

  it.each([
    ["a group id of another form", [[{ id: ID }], [], [{ id: "x" }]]],
    ["an existing group without a name", [[{ id: ID }], [{ group_id: G1 }]]],
  ])("%s is unavailable and rolls back", async (_name, answers) => {
    const db = scripted(answers);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, WITH_GROUPS)).toEqual({
      status: "unavailable",
      reason: "admin_course_malformed",
    });
    expect(db.rolledBack()).toBe(true);
  });

  it("no groups is the one statement of before", async () => {
    const db = scripted([[{ id: ID }]]);
    expect(await createAdminCourses(db.withActor).createCourse(TOKEN, COURSE)).toEqual({
      status: "created",
      id: ID,
      groups: [],
    });
    expect(db.texts).toHaveLength(1);
  });
});

// NF-A-NOVA-GODINA-SRV: the preview and the confirmation of opening an academic year.
describe("createAdminCourses: the opening of an academic year", () => {
  const YEAR = "2027/2028";
  const A = "00000000-0000-4000-8000-000000510101";
  const B = "00000000-0000-4000-8000-000000510103";
  const C = "00000000-0000-4000-8000-000000510104";
  const NEW_A = "00000000-0000-4000-8000-000000510111";
  const NEW_B = "00000000-0000-4000-8000-000000510113";
  const GROUP = "00000000-0000-4000-8000-000000510121";
  const row = (id: string, action: string, extra: Record<string, unknown> = {}) => ({
    sourceCourseId: id,
    name: `Izmišljeni kolegij ${id.slice(-1)}`,
    aiPolicy: "encouraged",
    holderId: HOLDER,
    groups: [],
    action,
    courseId: action === "exists" ? NEW_B : null,
    ...extra,
  });
  const PREVIEW = {
    academicYear: YEAR,
    sourceYear: "2026/2027",
    courses: [row(A, "create", { groups: ["Grupa 1"] }), row(B, "exists"), row(C, "no_holder")],
    settings: { facultyRules: [], milestoneTemplate: null, workTemplates: [] },
  };
  /** A transaction that answers each statement by its first words. */
  const byStatement =
    (answers: ReadonlyMap<string, unknown[]>): WithActor =>
    async (_token, fn) =>
      fn({
        query: async (text: string, values: readonly unknown[] = []) => {
          seen.push({ text, values });
          const key = [...answers.keys()].find((k) => text.includes(k));
          const rows = key === undefined ? [] : answers.get(key)!;
          return { rows: rows as never[], rowCount: rows.length };
        },
      });
  const CONFIRMING: ReadonlyMap<string, unknown[]> = new Map([
    ["admin_year_opening_preview", [{ preview: PREVIEW }]],
    ["admin_create_course", [{ id: NEW_A.toUpperCase() }]],
    ["course_groups", []],
    ["create_seminar_group", [{ id: GROUP }]],
  ]);

  it("previews through admin_year_opening_preview(year) and writes nothing", async () => {
    seen.length = 0;
    const port = createAdminCourses(answering([{ preview: PREVIEW }]));
    expect(await port.previewYearOpening(TOKEN, YEAR)).toEqual({ status: "ok", preview: PREVIEW });
    expect(seen).toEqual([
      {
        text: "SELECT institution.admin_year_opening_preview($1::text) AS preview",
        values: [YEAR],
      },
    ]);
  });

  it("confirms: the preview again, then admin_create_course and its groups for a row to create", async () => {
    seen.length = 0;
    const port = createAdminCourses(byStatement(CONFIRMING));
    expect(await port.openYear(TOKEN, YEAR, [B, A])).toEqual({
      status: "opened",
      courses: [
        { sourceCourseId: A, courseId: NEW_A },
        { sourceCourseId: B, courseId: NEW_B },
      ],
    });
    expect(seen.map((s) => [s.text.split("(")[0], s.values])).toEqual([
      ["SELECT institution.admin_year_opening_preview", [YEAR]],
      [
        "SELECT institution.admin_create_course",
        ["Izmišljeni kolegij 1", YEAR, "encouraged", HOLDER, null],
      ],
      ["SELECT institution.admin_carry_course_unit", [A, NEW_A.toUpperCase()]],
      ["SELECT group_id, name FROM institution.course_groups", [NEW_A.toUpperCase()]],
      ["SELECT institution.create_seminar_group", [NEW_A.toUpperCase(), "Grupa 1"]],
    ]);
  });

  it("an existing course alone creates nothing", async () => {
    seen.length = 0;
    const port = createAdminCourses(byStatement(CONFIRMING));
    expect(await port.openYear(TOKEN, YEAR, [B])).toEqual({
      status: "opened",
      courses: [{ sourceCourseId: B, courseId: NEW_B }],
    });
    expect(seen).toHaveLength(1);
  });

  it("an id not in the preview is not_found and a row of another action conflict, before any write", async () => {
    for (const [ids, status] of [
      [["00000000-0000-4000-8000-00000051dead"], "not_found"],
      [[A, "00000000-0000-4000-8000-00000051dead"], "not_found"],
      [[C], "conflict"],
      [[A, C], "conflict"],
    ] as const) {
      seen.length = 0;
      const port = createAdminCourses(byStatement(CONFIRMING));
      expect(await port.openYear(TOKEN, YEAR, ids)).toEqual({ status });
      expect(seen.some((s) => s.text.includes("admin_create_course"))).toBe(false);
    }
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid"],
  ])("maps %s to %s on both steps", async (code, status) => {
    const port = createAdminCourses(failing(code));
    expect(await port.previewYearOpening(TOKEN, YEAR)).toEqual({ status });
    expect(await port.openYear(TOKEN, YEAR, [A])).toEqual({ status });
  });

  it("ZD404 and ZD409 are the confirmation's; from the preview they are faults", async () => {
    for (const [code, status] of [
      ["ZD404", "not_found"],
      ["ZD409", "conflict"],
    ] as const) {
      const port = createAdminCourses(failing(code));
      expect(await port.openYear(TOKEN, YEAR, [A])).toEqual({ status });
      expect(await port.previewYearOpening(TOKEN, YEAR)).toEqual({
        status: "unavailable",
        reason: "database_error",
      });
    }
  });

  it("any other error is unavailable, never a throw", async () => {
    const port = createAdminCourses(failing("23505"));
    expect(await port.openYear(TOKEN, YEAR, [A])).toEqual({
      status: "unavailable",
      reason: "database_error",
    });
  });

  it.each([
    [[]],
    [[{ preview: null }]],
    [[{ preview: [] }]],
    [[{ preview: { courses: "x" } }]],
    [[{ preview: { courses: [{ ...row(A, "create"), action: "copy" }] } }]],
    [[{ preview: { courses: [{ ...row(A, "exists"), courseId: null }] } }]],
    [[{ preview: { courses: [{ ...row(A, "create"), holderId: null }] } }]],
    [[{ preview: { courses: [{ ...row(A, "create"), groups: [1] }] } }]],
    [[{}, {}]],
  ])("a preview of another form (%j) is unavailable on both steps", async (rows) => {
    const port = createAdminCourses(answering(rows));
    const malformed = { status: "unavailable", reason: "year_opening_malformed" };
    expect(await port.previewYearOpening(TOKEN, YEAR)).toEqual(malformed);
    expect(await port.openYear(TOKEN, YEAR, [A])).toEqual(malformed);
  });

  it("a created id of another form is unavailable", async () => {
    const port = createAdminCourses(
      byStatement(new Map([...CONFIRMING, ["admin_create_course", [{ id: "x" }]]])),
    );
    expect(await port.openYear(TOKEN, YEAR, [A])).toEqual({
      status: "unavailable",
      reason: "year_opening_malformed",
    });
  });
});
