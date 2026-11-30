// FUN-KOPIJA-SRV on the dev fake server: a teacher of both courses copies the source course's
// assignments, each with its rubric and its milestones moved by shiftDays; a teacher of one of
// the courses, a student and an unknown course read the same 404; the same key answers the same
// ids, other arguments are 409; a copy the target refuses is 422 and nothing is written. Every
// course, person and text is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const KEY = "00000000-0000-4000-8000-000000220001";
const STRICT = "00000000-0000-4000-8000-0000000022c5";
const path = (courseId: string) => `/api/v1/teacher/courses/${courseId}/assignments-copy`;
const milestonesOf = (id: string) => `/api/v1/teacher/assignments/${id}/milestones`;
const DAY = 86_400_000;

type Copies = { copies: { sourceId: string; id: string }[] };

async function setUp() {
  const state = createState();
  // A course of next year whose AI rule is stricter than the source assignment's.
  state.courses.push({
    ...state.courses.find((c) => c.id === IDS.emptyCourse)!,
    id: STRICT,
    name: "Izmišljeni strogi praktikum",
    aiPolicy: "prohibited",
    codes: [],
  });
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const copy = (headers: Record<string, string>, from: string, body: Record<string, unknown>) =>
    send(state, path(from), { method: "POST", headers, body });
  return { state, teacher, copy };
}

describe("course assignments copy", () => {
  it("copies every course assignment with its milestones moved, and a replay answers the same ids", async () => {
    const { state, teacher, copy } = await setUp();
    const put = await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: { milestones: [{ title: "Izmišljeni nacrt", dueAt: "2026-12-05T12:00:00.000Z" }] },
    });
    expect(put.status).toBe(200);
    const sources = state.assignments.filter((a) => a.courseId === IDS.course).map((a) => a.id);
    const before = state.assignments.length;

    const made = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: IDS.emptyCourse,
      shiftDays: 364,
    });
    expect(made.status).toBe(201);
    expect(contractProblems("teacher.course-assignments-copy.post", made)).toEqual([]);
    const { copies } = made.json as Copies;
    expect(copies.map((c) => c.sourceId).sort()).toEqual([...sources].sort());
    expect(state.assignments).toHaveLength(before + sources.length);
    for (const { sourceId, id } of copies) {
      const source = state.assignments.find((a) => a.id === sourceId)!;
      const copied = state.assignments.find((a) => a.id === id)!;
      expect(copied.courseId).toBe(IDS.emptyCourse);
      expect(copied.version).toBe(1);
      expect(Date.parse(copied.content.dueAt) - Date.parse(source.content.dueAt)).toBe(364 * DAY);
      expect(Date.parse(copied.content.opensAt) - Date.parse(source.content.opensAt)).toBe(
        364 * DAY,
      );
    }
    const main = copies.find((c) => c.sourceId === IDS.assignment)!;
    const moved = await send(state, milestonesOf(main.id), { headers: teacher });
    expect(moved.json).toMatchObject({
      milestones: [
        {
          title: "Izmišljeni nacrt",
          dueAt: new Date(Date.parse("2026-12-05T12:00:00.000Z") + 364 * DAY).toISOString(),
        },
      ],
    });
    // The source keeps its own milestone.
    expect((await send(state, milestonesOf(IDS.assignment), { headers: teacher })).json).toEqual(
      put.json,
    );

    const again = await copy(teacher, IDS.course, {
      requestKey: KEY.toUpperCase(),
      targetCourseId: IDS.emptyCourse,
      shiftDays: 364,
    });
    expect(again.status).toBe(201);
    expect(again.json).toEqual(made.json);
    expect(state.assignments).toHaveLength(before + sources.length);
    const other = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: IDS.emptyCourse,
      shiftDays: 0,
    });
    expect(other.status).toBe(409);
  });

  it("answers a teacher of one course, a student and an unknown course the same 404", async () => {
    const { state, copy } = await setUp();
    const before = state.assignments.length;
    const body = { requestKey: KEY, targetCourseId: IDS.emptyCourse, shiftDays: 7 };
    const second = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    for (const [headers, from, to] of [
      [second, IDS.course, IDS.emptyCourse],
      [student, IDS.course, IDS.emptyCourse],
      [teacher, "00000000-0000-4000-8000-0000000022c9", IDS.emptyCourse],
      [teacher, IDS.course, "00000000-0000-4000-8000-0000000022c9"],
    ] as const) {
      const got = await copy(headers, from, { ...body, targetCourseId: to });
      expect(got.status).toBe(404);
      expect(contractProblems("teacher.course-assignments-copy.post", got, "not_found")).toEqual(
        [],
      );
    }
    expect(state.assignments).toHaveLength(before);
  });

  it("writes nothing when one copy is refused or the course is the same", async () => {
    const { state, teacher, copy } = await setUp();
    const before = state.assignments.length;
    const strict = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: STRICT,
      shiftDays: 364,
    });
    expect(strict.status).toBe(422);
    const same = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: IDS.course,
      shiftDays: 0,
    });
    expect(same.status).toBe(422);
    const long = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: IDS.emptyCourse,
      shiftDays: 732,
    });
    expect(long.status).toBe(422);
    expect(state.assignments).toHaveLength(before);
    // The refused key made no request: the same key copies once the target allows it.
    const made = await copy(teacher, IDS.course, {
      requestKey: KEY,
      targetCourseId: IDS.emptyCourse,
      shiftDays: 364,
    });
    expect(made.status).toBe(201);
  });

  it("moves the dates by Zagreb calendar days across the start of summer time", async () => {
    const { state, teacher, copy } = await setUp();
    // Invented dates around 28. 3. 2027, when Europe/Zagreb moves from +01:00 to +02:00.
    const source = state.assignments.find((a) => a.id === IDS.assignment)!;
    source.content = {
      ...source.content,
      opensAt: "2027-03-15T08:00:00.000Z",
      dueAt: "2027-03-26T22:59:00.000Z",
    };
    const put = await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: { milestones: [{ title: "Izmišljeni nacrt", dueAt: "2027-03-24T11:00:00.000Z" }] },
    });
    expect(put.status).toBe(200);
    const made = await copy(teacher, IDS.course, {
      requestKey: "00000000-0000-4000-8000-000000220031",
      targetCourseId: IDS.emptyCourse,
      shiftDays: 7,
    });
    expect(made.status).toBe(201);
    const main = (made.json as Copies).copies.find((c) => c.sourceId === IDS.assignment)!;
    const copied = state.assignments.find((a) => a.id === main.id)!;
    // 09:00 the week before stays 09:00 (still +01:00); 23:59 and 12:00 stay 23:59 and 12:00
    // local time, an hour less of elapsed time than seven days.
    expect(copied.content.opensAt).toBe("2027-03-22T08:00:00.000Z");
    expect(copied.content.dueAt).toBe("2027-04-02T21:59:00.000Z");
    expect((await send(state, milestonesOf(main.id), { headers: teacher })).json).toMatchObject({
      milestones: [{ title: "Izmišljeni nacrt", dueAt: "2027-03-31T10:00:00.000Z" }],
    });
  });

  it("a single assignment copy carries the milestones too, moved with its deadline", async () => {
    const { state, teacher } = await setUp();
    await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: { milestones: [{ title: "Izmišljeni nacrt", dueAt: "2026-12-05T12:00:00.000Z" }] },
    });
    const single = (body: Record<string, unknown>) =>
      send(state, `/api/v1/teacher/assignments/${IDS.assignment}/copy`, {
        method: "POST",
        headers: teacher,
        body: { courseId: IDS.emptyCourse, ...body },
      });
    const made = await single({
      requestKey: "00000000-0000-4000-8000-000000220021",
      dueAt: "2027-02-07T22:59:00.000Z",
    });
    expect(made.status).toBe(201);
    const id = (made.json as { id: string }).id;
    expect((await send(state, milestonesOf(id), { headers: teacher })).json).toMatchObject({
      milestones: [{ title: "Izmišljeni nacrt", dueAt: "2026-12-12T12:00:00.000Z" }],
    });
    // A new opening after the milestone leaves it outside the copy: 422 and no copy.
    const before = state.assignments.length;
    const refused = await single({
      requestKey: "00000000-0000-4000-8000-000000220022",
      opensAt: "2026-12-10T08:00:00.000Z",
    });
    expect(refused.status).toBe(422);
    expect(state.assignments).toHaveLength(before);

    // A replay answers the earlier copy even if a milestone added to the source since would
    // fall outside it (Codex on #1141): the milestones are checked only when a copy is made.
    const later = {
      requestKey: "00000000-0000-4000-8000-000000220023",
      opensAt: "2026-12-10T08:00:00.000Z",
    };
    await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: { milestones: [{ title: "Izmišljeni nacrt", dueAt: "2026-12-20T12:00:00.000Z" }] },
    });
    const first = await single(later);
    expect(first.status).toBe(201);
    await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: {
        milestones: [{ title: "Izmišljeni raniji nacrt", dueAt: "2026-12-05T12:00:00.000Z" }],
      },
    });
    const replay = await single(later);
    expect(replay.status).toBe(201);
    expect(replay.json).toEqual(first.json);
  });

  it("refuses a move across the start of summer time that swaps two milestones, as the database does", async () => {
    const { state, teacher, copy } = await setUp();
    // Invented: 27. 3. 2027 at 02:45 and 03:15 Europe/Zagreb (+01:00). A day later 02:45 does
    // not exist and reads 03:45 (+02:00), after 03:15: institution.copy_assignment says ZD422.
    const source = state.assignments.find((a) => a.id === IDS.assignment)!;
    source.content = {
      ...source.content,
      opensAt: "2027-03-20T08:00:00.000Z",
      dueAt: "2027-03-30T21:59:00.000Z",
    };
    const put = await send(state, milestonesOf(IDS.assignment), {
      method: "PUT",
      headers: teacher,
      body: {
        milestones: [
          { title: "Izmišljeni prvi nacrt", dueAt: "2027-03-27T01:45:00.000Z" },
          { title: "Izmišljeni drugi nacrt", dueAt: "2027-03-27T02:15:00.000Z" },
        ],
      },
    });
    expect(put.status).toBe(200);
    const before = state.assignments.length;
    const course = await copy(teacher, IDS.course, {
      requestKey: "00000000-0000-4000-8000-000000220041",
      targetCourseId: IDS.emptyCourse,
      shiftDays: 1,
    });
    expect(course.status).toBe(422);
    const single = await send(state, `/api/v1/teacher/assignments/${IDS.assignment}/copy`, {
      method: "POST",
      headers: teacher,
      body: {
        courseId: IDS.emptyCourse,
        requestKey: "00000000-0000-4000-8000-000000220042",
        dueAt: "2027-03-31T21:59:00.000Z",
      },
    });
    expect(single.status).toBe(422);
    expect(state.assignments).toHaveLength(before);
    // Two days later both local times exist, so the order is kept and the copy is made.
    const later = await copy(teacher, IDS.course, {
      requestKey: "00000000-0000-4000-8000-000000220043",
      targetCourseId: IDS.emptyCourse,
      shiftDays: 2,
    });
    expect(later.status).toBe(201);
  });

  it("forgets the copy keys when the fake state is reset", async () => {
    const { state } = await setUp();
    const reset = async () => {
      expect((await send(state, "/__lazni/ponovno", { method: "POST" })).status).toBe(200);
      return { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    };
    const course = (headers: Record<string, string>, shiftDays: number) =>
      send(state, path(IDS.emptyCourse), {
        method: "POST",
        headers,
        body: { requestKey: KEY, targetCourseId: IDS.course, shiftDays },
      });
    const single = (headers: Record<string, string>, dueAt: string) =>
      send(state, `/api/v1/teacher/assignments/${IDS.assignment}/copy`, {
        method: "POST",
        headers,
        body: { courseId: IDS.emptyCourse, requestKey: KEY, dueAt },
      });
    let teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await course(teacher, 0)).status).toBe(201);
    expect((await single(teacher, "2027-02-07T22:59:00.000Z")).status).toBe(201);
    // Without a reset the same keys with other arguments are 409.
    expect((await course(teacher, 1)).status).toBe(409);
    expect((await single(teacher, "2027-02-08T22:59:00.000Z")).status).toBe(409);
    teacher = await reset();
    expect((await course(teacher, 1)).status).toBe(201);
    expect((await single(teacher, "2027-02-08T22:59:00.000Z")).status).toBe(201);
  });
});
