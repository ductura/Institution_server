// NF-KOL-TJEDNI-SRV: the weekly plan adapter asks the gate or the writer, then reads the plan back
// in the same transaction; each side reads only its own relation; a refusal of the database is an
// outcome; a file is stored only after the database accepted its row; anything the database does
// not promise is an error. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { type CourseWeekMaterialInput, createCourseWeeklyPlanPort } from "./index.ts";

const COURSE = "00000000-0000-4000-8000-0000000c0001";
const MATERIAL = "00000000-0000-4000-8000-00000000f001";
const WEEKS = [
  {
    weekNumber: 1,
    title: "Uvod",
    startsOn: "2026-10-05",
    note: null,
    materials: [],
    assignments: [],
  },
];

type Answers = {
  plan?: unknown[];
  editor?: unknown[];
  write?: unknown[];
  add?: unknown[];
  file?: unknown[];
  fail?: { on: "editor" | "write" | "add" | "remove" | "plan" | "file"; error: unknown };
};

const kindOf = (text: string): NonNullable<Answers["fail"]>["on"] =>
  text.includes("course_weekly_plan(")
    ? "plan"
    : text.includes("course_rules_editor")
      ? "editor"
      : text.includes("set_course_week(")
        ? "write"
        : text.includes("add_course_week_material")
          ? "add"
          : text.includes("remove_course_week_material")
            ? "remove"
            : "file";

/** A withActor whose transaction records each query and answers by the kind of statement. */
function over(answers: Answers = {}) {
  const seen: {
    token: string;
    kind: string;
    text: string;
    values: readonly unknown[] | undefined;
  }[] = [];
  const withActor = (async (token: string, run: (tx: unknown) => unknown) =>
    run({
      async query(text: string, values?: readonly unknown[]) {
        const kind = kindOf(text);
        seen.push({ token, kind, text, values });
        if (answers.fail?.on === kind) throw answers.fail.error;
        const rows =
          (kind === "plan"
            ? (answers.plan ?? [{ relation: "teacher", weeks: WEEKS }])
            : kind === "editor"
              ? (answers.editor ?? [{ role: "holder" }])
              : kind === "write"
                ? (answers.write ?? [{ changed: true }])
                : kind === "add"
                  ? (answers.add ?? [{ id: MATERIAL }])
                  : kind === "file"
                    ? answers.file
                    : []) ?? [];
        return { rows, rowCount: rows.length };
      },
    })) as unknown as WithActor;
  return { port: createCourseWeeklyPlanPort(withActor), seen };
}

const refusal = (code: string) => Object.assign(new Error("odbijeno"), { code });
const READ = { status: "read", plan: { courseId: COURSE, weeks: WEEKS } };
const WEEK = { title: "Uvod", startsOn: "2026-10-05", note: null, assignmentIds: [] };
const FILE: CourseWeekMaterialInput = {
  kind: "presentation",
  title: "Predavanje 1",
  file: {
    fileName: "predavanje-1.pdf",
    mediaType: "application/pdf",
    byteSize: 38,
    sha256: "a".repeat(64),
    storageRef: "00000000-0000-4000-8000-00000000aa01",
  },
};
const LINK: CourseWeekMaterialInput = {
  kind: "literature",
  title: "Izmišljeni članak",
  url: "https://izmisljeno.example.invalid/clanak",
};

describe("createCourseWeeklyPlanPort reads", () => {
  it("the teacher side reads the plan without the writers' gate, so the whole team reads", async () => {
    const { port, seen } = over();
    expect(await port.readAsTeacher("t", COURSE)).toEqual(READ);
    expect(seen.map((s) => [s.token, s.kind, s.values])).toEqual([["t", "plan", [COURSE]]]);
  });

  it("a student on the teacher side is not_found", async () => {
    const { port } = over({ plan: [{ relation: "student", weeks: WEEKS }] });
    expect(await port.readAsTeacher("t", COURSE)).toEqual({ status: "not_found" });
  });

  it("the student side reads the plan without a gate", async () => {
    const { port, seen } = over({ plan: [{ relation: "student", weeks: WEEKS }] });
    expect(await port.readAsStudent("t", COURSE)).toEqual(READ);
    expect(seen.map((s) => s.kind)).toEqual(["plan"]);
  });

  it("a teacher on the student side is not_found", async () => {
    const { port } = over({ plan: [{ relation: "teacher", weeks: WEEKS }] });
    expect(await port.readAsStudent("t", COURSE)).toEqual({ status: "not_found" });
  });

  it("a student on the teacher side is not_found", async () => {
    const { port } = over({ plan: [{ relation: "student", weeks: WEEKS }] });
    expect(await port.readAsTeacher("t", COURSE)).toEqual({ status: "not_found" });
  });
});

describe("createCourseWeeklyPlanPort writes", () => {
  it("writeWeek sends the week, then reads the plan back", async () => {
    const { port, seen } = over();
    expect(await port.writeWeek("t", COURSE, 1, { ...WEEK, assignmentIds: [MATERIAL] })).toEqual(
      READ,
    );
    expect(seen[0]?.kind).toBe("write");
    expect(seen[0]?.values).toEqual([COURSE, 1, "Uvod", "2026-10-05", null, [MATERIAL]]);
    expect(seen[1]?.kind).toBe("plan");
  });

  it("removeMaterial removes, then reads the plan back", async () => {
    const { port, seen } = over();
    expect(await port.removeMaterial("t", COURSE, MATERIAL)).toEqual(READ);
    expect(seen.map((s) => s.kind)).toEqual(["remove", "plan"]);
    expect(seen[0]?.values).toEqual([COURSE, MATERIAL]);
  });

  it("a file is stored after the database accepted its row, and a link is not stored", async () => {
    const order: string[] = [];
    const { port, seen } = over();
    const store = async () => void order.push(`store after ${seen.map((s) => s.kind).join(",")}`);
    expect(await port.addMaterial("t", COURSE, 2, FILE, store)).toEqual(READ);
    expect(order).toEqual(["store after add"]);
    expect(seen[0]?.values).toEqual([
      COURSE,
      2,
      "presentation",
      "Predavanje 1",
      "predavanje-1.pdf",
      "application/pdf",
      38,
      "a".repeat(64),
      FILE.file?.storageRef,
      null,
    ]);

    let stored = 0;
    const link = over();
    expect(await link.port.addMaterial("t", COURSE, 2, LINK, async () => void stored++)).toEqual(
      READ,
    );
    expect(stored).toBe(0);
    expect(link.seen[0]?.values).toEqual([
      COURSE,
      2,
      "literature",
      "Izmišljeni članak",
      null,
      null,
      null,
      null,
      null,
      "https://izmisljeno.example.invalid/clanak",
    ]);
  });

  it("a refused row is not stored", async () => {
    let stored = 0;
    const { port } = over({ fail: { on: "add", error: refusal("ZD422") } });
    expect(await port.addMaterial("t", COURSE, 2, FILE, async () => void stored++)).toEqual({
      status: "invalid_input",
    });
    expect(stored).toBe(0);
  });

  it("an error of the store is thrown, so the transaction rolls back", async () => {
    const { port } = over();
    await expect(
      port.addMaterial("t", COURSE, 2, FILE, async () => {
        throw new Error("pohrana nedostupna");
      }),
    ).rejects.toThrow("pohrana nedostupna");
  });
});

describe("createCourseWeeklyPlanPort refusals", () => {
  const writes = {
    writeWeek: (p: ReturnType<typeof over>["port"]) => p.writeWeek("t", COURSE, 1, WEEK),
    addMaterial: (p: ReturnType<typeof over>["port"]) =>
      p.addMaterial("t", COURSE, 1, LINK, async () => {}),
    removeMaterial: (p: ReturnType<typeof over>["port"]) => p.removeMaterial("t", COURSE, MATERIAL),
  };

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
  ])("%s of the database is %s on every read and write", async (code, status) => {
    const on = (k: "plan") => over({ fail: { on: k, error: refusal(code) } }).port;
    expect(await on("plan").readAsTeacher("t", COURSE)).toEqual({ status });
    expect(await on("plan").readAsStudent("t", COURSE)).toEqual({ status });
    for (const [name, write] of Object.entries(writes)) {
      const kind = name === "writeWeek" ? "write" : name === "addMaterial" ? "add" : "remove";
      expect(await write(over({ fail: { on: kind, error: refusal(code) } }).port)).toEqual({
        status,
      });
    }
  });

  it.each(["22P05", "22008", "22P02", "22007"])(
    "%s on a write is invalid_input, on a read it is thrown",
    async (code) => {
      for (const [name, write] of Object.entries(writes)) {
        const kind = name === "writeWeek" ? "write" : name === "addMaterial" ? "add" : "remove";
        expect(await write(over({ fail: { on: kind, error: refusal(code) } }).port)).toEqual({
          status: "invalid_input",
        });
      }
      const read = over({ fail: { on: "plan", error: refusal(code) } }).port;
      await expect(read.readAsStudent("t", COURSE)).rejects.toThrow("odbijeno");
    },
  );

  it("any other error of the database is thrown", async () => {
    const { port } = over({ fail: { on: "plan", error: refusal("57014") } });
    await expect(port.readAsTeacher("t", COURSE)).rejects.toThrow("odbijeno");
  });

  it("an id that is not a lowercase uuid is not_found without asking", async () => {
    const { port, seen } = over();
    const bad = COURSE.toUpperCase();
    expect(await port.readAsTeacher("t", bad)).toEqual({ status: "not_found" });
    expect(await port.readAsStudent("t", "nije-uuid")).toEqual({ status: "not_found" });
    expect(await port.writeWeek("t", bad, 1, WEEK)).toEqual({ status: "not_found" });
    expect(await port.addMaterial("t", bad, 1, FILE, async () => {})).toEqual({
      status: "not_found",
    });
    expect(await port.removeMaterial("t", COURSE, "nije-uuid")).toEqual({ status: "not_found" });
    expect(await port.removeMaterial("t", bad, MATERIAL)).toEqual({ status: "not_found" });
    expect(await port.readMaterialFile("t", COURSE, "nije-uuid")).toEqual({ status: "not_found" });
    expect(await port.readMaterialFile("t", bad, MATERIAL)).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
  });
});

describe("createCourseWeeklyPlanPort readMaterialFile", () => {
  const ROW = {
    materialId: MATERIAL,
    fileName: "predavanje-1.pdf",
    mediaType: "application/pdf",
    byteSize: 38,
    sha256: "a".repeat(64),
    storageRef: "00000000-0000-4000-8000-00000000aa01",
  };

  it("reads the record of the file", async () => {
    const { port, seen } = over({ file: [ROW] });
    expect(await port.readMaterialFile("t", COURSE, MATERIAL)).toEqual({
      status: "read",
      file: ROW,
    });
    expect(seen[0]?.values).toEqual([COURSE, MATERIAL]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD404", "not_found"],
    ["ZD422", "not_found"],
  ])("%s of the database is %s", async (code, status) => {
    const { port } = over({ fail: { on: "file", error: refusal(code) } });
    expect(await port.readMaterialFile("t", COURSE, MATERIAL)).toEqual({ status });
  });

  it("any other error is thrown", async () => {
    const { port } = over({ fail: { on: "file", error: refusal("57014") } });
    await expect(port.readMaterialFile("t", COURSE, MATERIAL)).rejects.toThrow("odbijeno");
  });

  it.each([
    ["no row", []],
    ["a row of another material", [{ ...ROW, materialId: COURSE }]],
    ["a size that is no number", [{ ...ROW, byteSize: "38" }]],
    ["no storage reference", [{ ...ROW, storageRef: null }]],
  ])("%s is an error", async (_name, rows) => {
    const { port } = over({ file: rows });
    await expect(port.readMaterialFile("t", COURSE, MATERIAL)).rejects.toThrow();
  });
});

describe("createCourseWeeklyPlanPort invalid answers", () => {
  it.each([
    ["no plan row", { plan: [] }],
    ["weeks that are no array", { plan: [{ relation: "teacher", weeks: null }] }],
    ["an unknown relation", { plan: [{ relation: "admin", weeks: WEEKS }] }],
    [
      "two plan rows",
      {
        plan: [
          { relation: "teacher", weeks: [] },
          { relation: "teacher", weeks: [] },
        ],
      },
    ],
    ["no plan row", { plan: [] }],
  ])("%s is an error", async (_name, answers) => {
    const { port } = over(answers);
    await expect(port.readAsTeacher("t", COURSE)).rejects.toThrow();
  });

  it("a writer that answers no boolean is an error", async () => {
    const { port } = over({ write: [{ changed: "da" }] });
    await expect(port.writeWeek("t", COURSE, 1, WEEK)).rejects.toThrow();
  });

  it.each([[[]], [[{ id: "nije-uuid" }]]])(
    "an add that answers no id (%j) is an error and stores nothing",
    async (add) => {
      let stored = 0;
      const { port } = over({ add });
      await expect(
        port.addMaterial("t", COURSE, 1, FILE, async () => void stored++),
      ).rejects.toThrow();
      expect(stored).toBe(0);
    },
  );
});

describe("addMaterial with a request key (ARH-S9b)", () => {
  const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
  const keyed = { ...FILE, requestKey: KEY };

  it("sends the key after the course and stores the bytes of the first request", async () => {
    let stored = 0;
    const { port, seen } = over({ add: [{ id: MATERIAL, replayed: false }] });
    expect(await port.addMaterial("t", COURSE, 2, keyed, async () => void stored++)).toEqual(READ);
    expect(stored).toBe(1);
    expect(seen[0]?.text).toContain("institution.add_course_week_material_with_key($1::uuid");
    expect(seen[0]?.values).toEqual([
      COURSE,
      KEY,
      2,
      "presentation",
      "Predavanje 1",
      "predavanje-1.pdf",
      "application/pdf",
      38,
      "a".repeat(64),
      FILE.file?.storageRef,
      null,
    ]);
  });

  it("a repeated request stores no bytes and answers the plan", async () => {
    let stored = 0;
    const { port } = over({ add: [{ id: MATERIAL, replayed: true }] });
    expect(await port.addMaterial("t", COURSE, 2, keyed, async () => void stored++)).toEqual(READ);
    expect(stored).toBe(0);
  });

  it("a row that does not say whether it is a repeat is an error, and stores nothing", async () => {
    let stored = 0;
    const { port } = over({ add: [{ id: MATERIAL }] });
    await expect(
      port.addMaterial("t", COURSE, 2, keyed, async () => void stored++),
    ).rejects.toThrow();
    expect(stored).toBe(0);
  });

  it("the key with other content is invalid input, as the route declares no 409", async () => {
    const { port } = over({ fail: { on: "add", error: refusal("ZD409") } });
    expect(await port.addMaterial("t", COURSE, 2, keyed, async () => {})).toEqual({
      status: "invalid_input",
    });
  });
});
