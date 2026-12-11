// NF-N-OBJAVA-SRV on the dev fake server: the teacher posts to the whole course or a group, the
// student reads the whole course and their own group only, a correction names its original,
// strangers are refused.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const TEACHER_PATH = `/api/v1/teacher/courses/${IDS.course}/announcements`;
const STUDENT_PATH = `/api/v1/student/courses/${IDS.course}/announcements`;
const WHOLE = { title: "Izmišljena obavijest", body: "Izmišljeni tekst za cijeli kolegij." };

type Page = {
  courseId: string;
  announcements: { announcementId: string; groupId: string | null; correctsId: string | null }[];
  nextBefore: string | null;
};

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  return { state, teacher, student };
}

describe("course announcements", () => {
  it("posts to the whole course and to a group; the student reads only their own", async () => {
    const { state, teacher, student } = await setUp();
    const whole = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: WHOLE,
    });
    expect(whole.status).toBe(201);
    expect(contractProblems("teacher.course-announcements.post", whole)).toEqual([]);
    const wholeId = (whole.json as { announcement: { announcementId: string } }).announcement
      .announcementId;

    const own = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: { ...WHOLE, groupId: IDS.groupA },
    });
    expect(own.status).toBe(201);
    const other = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: { ...WHOLE, groupId: IDS.groupB },
    });
    expect(other.status).toBe(201);
    const otherId = (other.json as { announcement: { announcementId: string } }).announcement
      .announcementId;

    const read = await send(state, STUDENT_PATH, { headers: student });
    expect(read.status).toBe(200);
    expect(contractProblems("student.course-announcements.get", read)).toEqual([]);
    const seen = (read.json as Page).announcements.map((a) => a.announcementId);
    expect(seen).toContain(wholeId);
    expect(seen).not.toContain(otherId);
    expect(seen).toHaveLength(3); // the demo one, the whole course one and the student's group

    const team = await send(state, TEACHER_PATH, { headers: teacher });
    expect(contractProblems("teacher.course-announcements.get", team)).toEqual([]);
    expect((team.json as Page).announcements).toHaveLength(4);
  });

  it("a correction names an announcement of the same audience", async () => {
    const { state, teacher } = await setUp();
    const first = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: { ...WHOLE, groupId: IDS.groupA },
    });
    const id = (first.json as { announcement: { announcementId: string } }).announcement
      .announcementId;
    const wrongAudience = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: { ...WHOLE, correctsId: id },
    });
    expect(wrongAudience.status).toBe(422);
    const fixed = await send(state, TEACHER_PATH, {
      method: "POST",
      headers: teacher,
      body: { ...WHOLE, groupId: IDS.groupA, correctsId: id },
    });
    expect(fixed.status).toBe(201);
    expect((fixed.json as { announcement: { correctsId: string } }).announcement.correctsId).toBe(
      id,
    );
  });

  it("pages of 50 with a cursor; a foreign cursor is 404", async () => {
    const { state, teacher } = await setUp();
    for (let i = 0; i < 49; i += 1)
      await send(state, TEACHER_PATH, { method: "POST", headers: teacher, body: WHOLE });
    const first = (await send(state, TEACHER_PATH, { headers: teacher })).json as Page;
    expect(first.announcements).toHaveLength(50);
    expect(first.nextBefore).toBeNull();
    // 50 in 24 hours is the bound: the demo one is older, so one more fits, the next is 422.
    expect(
      (await send(state, TEACHER_PATH, { method: "POST", headers: teacher, body: WHOLE })).status,
    ).toBe(201);
    expect(
      (await send(state, TEACHER_PATH, { method: "POST", headers: teacher, body: WHOLE })).status,
    ).toBe(422);
    const page = (await send(state, TEACHER_PATH, { headers: teacher })).json as Page;
    expect(page.announcements).toHaveLength(50);
    expect(page.nextBefore).not.toBeNull();
    const next = await send(state, `${TEACHER_PATH}?before=${page.nextBefore}`, {
      headers: teacher,
    });
    // The demo one and 50 new: 51, so the second page holds the oldest one only.
    expect((next.json as Page).announcements).toHaveLength(1);
    expect((next.json as Page).nextBefore).toBeNull();
    const foreign = await send(
      state,
      `${TEACHER_PATH}?before=00000000-0000-4000-8000-00000000ffff`,
      { headers: teacher },
    );
    expect(foreign.status).toBe(404);
  });

  it("the teacher of a group posts to it only; strangers are refused", async () => {
    const { state, teacher, student } = await setUp();
    expect((await send(state, TEACHER_PATH)).status).toBe(401);
    const groupOnly = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    const post = (headers: Record<string, string>, groupId?: string) =>
      send(state, TEACHER_PATH, {
        method: "POST",
        headers,
        body: groupId === undefined ? WHOLE : { ...WHOLE, groupId },
      });
    expect((await post(groupOnly)).status).toBe(403);
    expect((await post(groupOnly, IDS.groupA)).status).toBe(403);
    expect((await post(groupOnly, IDS.groupB)).status).toBe(201);
    expect((await send(state, TEACHER_PATH, { headers: groupOnly })).status).toBe(200);
    expect((await post(teacher, "00000000-0000-4000-8000-00000000ffff")).status).toBe(404);
    expect((await send(state, TEACHER_PATH, { headers: student })).status).toBe(404);
    expect((await send(state, STUDENT_PATH, { headers: teacher })).status).toBe(404);
    const stranger = await signIn(state, "student-2");
    expect((await send(state, STUDENT_PATH, { headers: stranger })).status).toBe(404);
    const admin = await signIn(state, "administrator");
    expect((await send(state, TEACHER_PATH, { headers: admin })).status).toBe(404);
    expect((await send(state, STUDENT_PATH, { headers: admin })).status).toBe(404);
    // Posting: a student of the course is a member without the right (403); the administrator
    // and a student of no course have no relation to it (404, another's is the same as none).
    expect((await post({ ...student, ...ORIGIN })).status).toBe(403);
    expect((await post({ ...admin, ...ORIGIN })).status).toBe(404);
    expect((await post({ ...stranger, ...ORIGIN })).status).toBe(404);
  });

  it("tells the student in the notification list, which read marks", async () => {
    const { state, student } = await setUp();
    const list = await send(state, "/api/v1/notifications/course-announcements", {
      headers: student,
    });
    expect(list.status).toBe(200);
    expect(contractProblems("notifications.course-announcements.list.get", list)).toEqual([]);
    const [first] = (list.json as { notifications: { id: string; readAt: string | null }[] })
      .notifications;
    expect(first?.readAt).toBeNull();
    const read = await send(state, `/api/v1/notifications/${first?.id}/read`, {
      method: "POST",
      headers: student,
    });
    expect(read.status).toBe(204);
    const after = await send(state, "/api/v1/notifications/course-announcements", {
      headers: student,
    });
    expect(
      (after.json as { notifications: { readAt: string | null }[] }).notifications[0]?.readAt,
    ).not.toBeNull();
  });
});
