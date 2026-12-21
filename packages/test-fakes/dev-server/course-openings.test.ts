// NAS-KOLEGIJ-SRV on the dev fake server: a teacher opens a course or is offered the one of the
// same name and year; the administrator lists the openings and keeps or merges each. Every
// course, person and text is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { courseTeachers } from "./state.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const OPEN = "/api/v1/teacher/course-openings";
const LIST = "/api/v1/institution/admin/course-openings";
const resolve = (id: string) => `${LIST}/${id}/resolution`;
const COURSE = { name: "Otvoreni kolegij", academicYear: "2026/2027" };

type Opened = { outcome: "created"; courseId: string; enrollmentCode: string };

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const open = (body: Record<string, unknown> = {}, headers = teacher) =>
    send(state, OPEN, {
      method: "POST",
      headers,
      body: { ...COURSE, aiPolicy: "prohibited", ...body },
    });
  const resolveAs = (id: string, body: Record<string, unknown>) =>
    send(state, resolve(id), { method: "POST", headers: admin, body });
  return { state, teacher, admin, open, resolveAs };
}

describe("course openings", () => {
  it("creates a course the caller teaches, with a code, and answers the same course afterwards", async () => {
    const { state, open } = await setUp();
    const made = await open();
    expect(made.status).toBe(201);
    expect(contractProblems("teacher.course-openings.post", made)).toEqual([]);
    const { courseId, enrollmentCode } = made.json as Opened;
    expect(enrollmentCode).toMatch(/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/u);
    const course = state.courses.find((c) => c.id === courseId)!;
    expect(course.holderId).toBe(IDS.teacher);

    const again = await open({ name: "  otvoreni   KOLEGIJ".trim() });
    expect(again.status).toBe(200);
    expect(contractProblems("teacher.course-openings.post", again)).toEqual([]);
    expect(again.json).toMatchObject({ outcome: "existing", courseId, isMember: true });
    expect(state.courses.filter((c) => c.id === courseId)).toHaveLength(1);
  });

  it("offers an existing course of the same year and name, case and spaces ignored", async () => {
    const { state, open } = await setUp();
    const known = state.courses.find((c) => c.id === IDS.course)!;
    const res = await open({
      name: known.name.toUpperCase().replace(" ", "  "),
      academicYear: known.academicYear,
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ outcome: "existing", courseId: known.id });
  });

  it("refuses a caller who is not a teacher with 403", async () => {
    const { state, open } = await setUp();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const res = await open({}, student);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ error: "forbidden" });
  });

  it("lists the openings for the administrator only, newest first", async () => {
    const { teacher, admin, state, open } = await setUp();
    await open();
    await open({ name: "Drugi kolegij" });
    const listed = await send(state, LIST, { headers: admin });
    expect(listed.status).toBe(200);
    expect(contractProblems("institution.admin-course-openings.get", listed)).toEqual([]);
    const { courses, truncated } = listed.json as {
      courses: { name: string; state: string; openedBy: string }[];
      truncated: boolean;
    };
    expect(truncated).toBe(false);
    expect(courses.map((c) => c.name)).toEqual(["Drugi kolegij", "Otvoreni kolegij"]);
    expect(courses[0]).toMatchObject({ state: "pending", openedBy: IDS.teacher });
    expect((await send(state, LIST, { headers: teacher })).status).toBe(403);
  });

  it("keeps an opening, answers the same again and refuses another resolution with 409", async () => {
    const { state, admin, open, resolveAs } = await setUp();
    const { courseId } = (await open()).json as Opened;
    const kept = await resolveAs(courseId, { resolution: "kept", targetCourseId: null });
    expect(kept.status).toBe(200);
    expect(contractProblems("institution.admin-course-opening-resolution.post", kept)).toEqual([]);
    expect(kept.json).toEqual({ courseId, resolution: "kept" });
    expect((await resolveAs(courseId, { resolution: "kept", targetCourseId: null })).json).toEqual(
      kept.json,
    );
    const other = await resolveAs(courseId, { resolution: "merged", targetCourseId: IDS.course });
    expect(other.status).toBe(409);
    const listed = await send(state, LIST, { headers: admin });
    expect((listed.json as { courses: { state: string }[] }).courses[0]?.state).toBe("kept");
  });

  it("merges an opening into a course of the same year and no longer offers it", async () => {
    const { state, admin, open, resolveAs } = await setUp();
    const { courseId } = (await open({ name: "Kolegij za spajanje" })).json as Opened;
    const target = state.courses.find((c) => c.id === IDS.course)!;
    const sameYear = state.courses.find((c) => c.id === courseId)!;
    expect(sameYear.academicYear).toBe(target.academicYear);
    const merged = await resolveAs(courseId, { resolution: "merged", targetCourseId: IDS.course });
    expect(merged.status).toBe(200);
    expect(merged.json).toEqual({ courseId, resolution: "merged" });
    const listed = await send(state, LIST, { headers: admin });
    expect((listed.json as { courses: object[] }).courses[0]).toMatchObject({
      state: "merged",
      mergedInto: IDS.course,
    });
    // A course merged away stands for its target: the same name is offered the target.
    const reopened = await open({ name: "Kolegij za spajanje" });
    expect(reopened.status).toBe(200);
    expect(reopened.json).toMatchObject({ outcome: "existing", courseId: IDS.course });
  });

  it("moves the opener's teaching into the target and closes the merged course", async () => {
    const { state, resolveAs } = await setUp();
    const teacher2 = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    const target = { ...state.courses.find((c) => c.id === IDS.course)! };
    const targetId = "00000000-0000-4000-8000-0000002810c1";
    state.courses.push({
      ...target,
      id: targetId,
      name: "Ciljni kolegij",
      groups: [],
      studentIds: [],
      teacherIds: [],
    });
    const made = await send(state, OPEN, {
      method: "POST",
      headers: teacher2,
      body: { ...COURSE, name: "Kolegij Maje", aiPolicy: "prohibited" },
    });
    const { courseId } = made.json as Opened;
    expect(courseTeachers(state.courses.find((c) => c.id === targetId)!)).not.toContain(
      IDS.teacher2,
    );
    expect(
      (await resolveAs(courseId, { resolution: "merged", targetCourseId: targetId })).status,
    ).toBe(200);
    expect(courseTeachers(state.courses.find((c) => c.id === targetId)!)).toContain(IDS.teacher2);
    const source = state.courses.find((c) => c.id === courseId)!;
    expect(courseTeachers(source)).not.toContain(IDS.teacher2);
    expect(source.codes.some((c) => c.active)).toBe(false);
  });

  it("answers 404 for an unknown or not opened course and 422 for a bad pairing", async () => {
    const { open, resolveAs } = await setUp();
    const { courseId } = (await open()).json as Opened;
    const unknown = "00000000-0000-4000-8000-0000000fffff";
    expect((await resolveAs(unknown, { resolution: "kept", targetCourseId: null })).status).toBe(
      404,
    );
    expect((await resolveAs(IDS.course, { resolution: "kept", targetCourseId: null })).status).toBe(
      404,
    );
    expect(
      (await resolveAs(courseId, { resolution: "kept", targetCourseId: IDS.course })).status,
    ).toBe(422);
    expect((await resolveAs(courseId, { resolution: "merged", targetCourseId: null })).status).toBe(
      422,
    );
    expect(
      (await resolveAs(courseId, { resolution: "merged", targetCourseId: unknown })).status,
    ).toBe(422);
    expect(
      (await resolveAs(courseId, { resolution: "merged", targetCourseId: courseId })).status,
    ).toBe(422);
  });
});

// ARH-D4: the answers of institution.hand_over_course behind the route, in its order.
describe("course handover", () => {
  const COURSES = "/api/v1/institution/admin/courses";
  const NOBODY = "00000000-0000-4000-8000-00000000dead";
  async function handing() {
    const { state, teacher, admin, open, resolveAs } = await setUp();
    const hand = (
      holderId: string,
      expectedHolderId: string | null,
      courseId: string = IDS.course,
      headers = admin,
    ) =>
      send(state, `${COURSES}/${courseId}/handover`, {
        method: "POST",
        headers,
        body: { holderId, expectedHolderId },
      });
    const course = () => state.courses.find((c) => c.id === IDS.course)!;
    return { state, teacher, open, resolveAs, hand, course };
  }

  it("names a teacher who is not on the team, and hands the course back", async () => {
    const { hand, course } = await handing();
    // In the seed she teaches a group of the course; here she has no part in it.
    for (const group of course().groups) group.teacherIds = [];
    expect(courseTeachers(course())).toEqual([IDS.teacher]);
    const there = await hand(IDS.teacher2.toUpperCase(), IDS.teacher.toUpperCase());
    expect(contractProblems("institution.admin-course-handover.post", there)).toEqual([]);
    expect(there.json).toEqual({
      courseId: IDS.course,
      holderId: IDS.teacher2,
      handedOver: true,
    });
    expect(courseTeachers(course())).toEqual([IDS.teacher2]);
    expect((await hand(IDS.teacher, IDS.teacher2)).json).toMatchObject({ handedOver: true });
    expect(courseTeachers(course())).toEqual([IDS.teacher]);
  });

  it("names the teacher of a group of the course, who keeps the group", async () => {
    const { hand, course } = await handing();
    expect((await hand(IDS.teacher2, IDS.teacher)).status).toBe(200);
    expect(courseTeachers(course())).toEqual([IDS.teacher2]);
    expect(course().groups.flatMap((g) => g.teacherIds)).toEqual([IDS.teacher2]);
  });

  it("answers handedOver false for the present holder shown as such", async () => {
    const { hand, course } = await handing();
    const before = structuredClone(course());
    const res = await hand(IDS.teacher, IDS.teacher);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ handedOver: false });
    expect(course()).toEqual(before);
  });

  it("refuses a stale page with 409, whoever it names", async () => {
    const { hand, course } = await handing();
    await hand(IDS.teacher2, IDS.teacher);
    for (const [holder, shown] of [
      [IDS.teacher, IDS.teacher],
      [IDS.teacher2, IDS.teacher],
      [IDS.teacher, null],
      [NOBODY, IDS.teacher],
    ] as const)
      expect((await hand(holder, shown)).status).toBe(409);
    expect(course().holderId).toBe(IDS.teacher2);
  });

  it("takes null for a course without a holder, and only then", async () => {
    const { state, hand, course } = await handing();
    state.courses[state.courses.indexOf(course())] = { ...course(), holderId: "" };
    expect((await hand(IDS.teacher2, IDS.teacher)).status).toBe(409);
    expect((await hand(IDS.teacher2, null)).status).toBe(200);
    expect(course().holderId).toBe(IDS.teacher2);
  });

  it("gives the same 422 to a student, an unknown person and a teacher enrolled in the course", async () => {
    const { hand, course } = await handing();
    course().studentIds.push(IDS.teacher2);
    for (const holder of [IDS.student, NOBODY, IDS.teacher2]) {
      const res = await hand(holder, IDS.teacher);
      expect(res.status).toBe(422);
      expect(res.json).toMatchObject({ error: "invalid_input" });
    }
  });

  it("refuses the administrator as holder before it looks at the course", async () => {
    const { hand } = await handing();
    expect((await hand(IDS.admin, IDS.teacher)).status).toBe(422);
    expect((await hand(IDS.admin, null, NOBODY)).status).toBe(422);
  });

  it("answers 404 for an unknown and a merged course and 403 to a teacher", async () => {
    const { hand, open, resolveAs, teacher } = await handing();
    expect((await hand(IDS.teacher2, null, NOBODY)).status).toBe(404);
    const { courseId } = (await open()).json as Opened;
    await resolveAs(courseId, { resolution: "merged", targetCourseId: IDS.course });
    expect((await hand(IDS.teacher2, null, courseId)).status).toBe(404);
    expect((await hand(IDS.teacher2, IDS.teacher, courseId)).status).toBe(409);
    expect((await hand(NOBODY, null, courseId)).status).toBe(422);
    expect((await hand(IDS.teacher2, IDS.teacher, IDS.course, teacher)).status).toBe(403);
  });
});
