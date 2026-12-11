// SRV-STU-GRADIVO-SVE: the student materials read keeps the database's order, gives a file its
// download path and a link its address, reads with the caller's token only, and makes anything
// the database does not promise unavailable, never a shorter list. All values are invented.
import { describe, expect, it } from "vitest";

import { readStudentMaterials, STUDENT_MATERIALS_SQL } from "./student-materials.ts";
import type { WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token";
const COURSE = "0b9f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e01";
const OTHER_COURSE = "0b9f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e02";
const FILE = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const LINK = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const AT = "2026-10-05T08:00:00.000Z";

const file = (extra: Record<string, unknown> = {}) => ({
  materialId: FILE,
  kind: "presentation",
  title: "Izmišljena predavanja",
  fileName: "uvod.pdf",
  mediaType: "application/pdf",
  byteSize: 20,
  url: null,
  addedAt: AT,
  ...extra,
});
const link = (extra: Record<string, unknown> = {}) => ({
  materialId: LINK,
  kind: "literature",
  title: "Izmišljeni članak",
  fileName: null,
  mediaType: null,
  byteSize: null,
  url: "https://izvori.example.invalid/clanak",
  addedAt: AT,
  ...extra,
});
const week = (weekNumber: number, materials: unknown[]) => ({
  weekNumber,
  title: null,
  startsOn: null,
  note: null,
  materials,
  assignments: [],
});
const row = (extra: Record<string, unknown> = {}) => ({
  courseId: COURSE,
  relation: "student",
  weeks: [week(1, [file()]), week(4, [link()])],
  ...extra,
});

const rowsOf =
  (rows: readonly Record<string, unknown>[], seen: unknown[] = []): WithActor =>
  async (token, run) =>
    run({
      query: async (text: string) => {
        seen.push([token, text]);
        return { rows: rows as never[], rowCount: rows.length };
      },
    } as never);

const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("izmišljena greška"), { code });
  };

describe("readStudentMaterials", () => {
  it("flattens the weeks in order, a file to its download path and a link to its address", async () => {
    const seen: unknown[] = [];
    const read = await readStudentMaterials(
      rowsOf([row(), row({ courseId: OTHER_COURSE, weeks: [] })], seen),
      TOKEN,
    );
    expect(seen).toEqual([[TOKEN, STUDENT_MATERIALS_SQL]]);
    expect(read).toEqual({
      kind: "ok",
      courses: [
        {
          courseId: COURSE,
          materials: [
            {
              materialId: FILE,
              kind: "presentation",
              title: "Izmišljena predavanja",
              url: `/api/v1/courses/${COURSE}/weekly-plan/materials/${FILE}`,
            },
            {
              materialId: LINK,
              kind: "literature",
              title: "Izmišljeni članak",
              url: "https://izvori.example.invalid/clanak",
            },
          ],
        },
        { courseId: OTHER_COURSE, materials: [] },
      ],
    });
  });

  it("reads the plans only through the enrolments and the existing relation-checked function", () => {
    expect(STUDENT_MATERIALS_SQL).toContain("institution.student_enrollments()");
    expect(STUDENT_MATERIALS_SQL).toContain("institution.course_weekly_plan(e.course_id)");
    expect(STUDENT_MATERIALS_SQL).not.toMatch(/course_week_material|course_member/u);
  });

  it("is an empty list when the caller is enrolled in no course", async () => {
    expect(await readStudentMaterials(rowsOf([]), TOKEN)).toEqual({ kind: "ok", courses: [] });
  });

  it.each([
    ["a teacher's relation", row({ relation: "teacher" })],
    ["no relation", row({ relation: null })],
    ["a malformed course id", row({ courseId: "K1" })],
    ["weeks that are not a list", row({ weeks: null })],
    ["weeks out of order", row({ weeks: [week(4, []), week(1, [])] })],
    ["a week without materials", row({ weeks: [{ weekNumber: 1 }] })],
    ["a malformed material id", row({ weeks: [week(1, [file({ materialId: "x" })])] })],
    ["an unknown kind", row({ weeks: [week(1, [file({ kind: "video" })])] })],
    ["an empty title", row({ weeks: [week(1, [file({ title: "" })])] })],
    ["a link that is not https", row({ weeks: [week(1, [link({ url: "http://a.invalid/" })])] })],
    ["a file with a url", row({ weeks: [week(1, [file({ url: "https://a.invalid/" })])] })],
    ["neither file nor link", row({ weeks: [week(1, [file({ fileName: null })])] })],
    ["a material twice", row({ weeks: [week(1, [file()]), week(2, [file()])] })],
  ])("makes %s unavailable", async (_name, bad) => {
    expect(await readStudentMaterials(rowsOf([bad]), TOKEN)).toEqual({ kind: "unavailable" });
  });

  it("makes a course twice unavailable", async () => {
    expect(
      await readStudentMaterials(rowsOf([row({ weeks: [] }), row({ weeks: [] })]), TOKEN),
    ).toEqual({ kind: "unavailable" });
  });

  it("maps ZD401 to unauthorized and any other failure to unavailable", async () => {
    expect(await readStudentMaterials(failing("ZD401"), TOKEN)).toEqual({ kind: "unauthorized" });
    expect(await readStudentMaterials(failing("ZD404"), TOKEN)).toEqual({ kind: "unavailable" });
    expect(await readStudentMaterials(failing("57014"), TOKEN)).toEqual({ kind: "unavailable" });
  });
});
