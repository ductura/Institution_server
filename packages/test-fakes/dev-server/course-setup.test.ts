import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

// SRV-03 on the dev fake server: the administrator's course, the groups of a
// course and a teacher's new assignment. All values are invented.
const COURSE = {
  name: "Kolegij administratorice",
  academicYear: "2026/2027",
  aiPolicy: "prohibited",
  holderId: IDS.teacher2,
  groups: ["Grupa A"],
};
const CONTENT = {
  title: "Naslov",
  instructions: "Upute.",
  workType: "essay",
  opensAt: "2026-10-01T06:00:00Z",
  dueAt: "2027-01-31T22:59:00Z",
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading"],
  evidenceProfile: "basic",
  importAllowed: false,
  wordMin: null,
  wordMax: 2500,
};

describe("dev fake server: course setup", () => {
  it("the administrator creates a course with its holder and groups; a teacher may not", async () => {
    const state = createState();
    const url = "/api/v1/institution/admin/courses";
    const admin = await signIn(state, "administrator");
    const made = await send(state, url, { body: COURSE, headers: admin });
    expect(contractProblems("institution.admin-courses.post", made)).toEqual([]);
    expect(await send(state, url, { body: COURSE, headers: admin })).toMatchObject({
      json: made.json,
    });
    const other = await send(state, url, {
      body: { ...COURSE, aiPolicy: "encouraged" },
      headers: admin,
    });
    expect(other.status).toBe(409);
    const teacher = await signIn(state, "nastavnik");
    expect((await send(state, url, { body: COURSE, headers: teacher })).status).toBe(403);
  });

  it("AI-RAZINE-KOLEGIJ-SRV: the three paths take a template level of the policy, nothing else", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const admin = await signIn(state, "administrator");
    const paths = [
      ["institution.courses.post", "/api/v1/institution/courses", teacher, {}],
      ["institution.admin-courses.post", "/api/v1/institution/admin/courses", admin, COURSE],
      ["teacher.course-openings.post", "/api/v1/teacher/course-openings", teacher, {}],
    ] as const;
    for (const [id, url, headers, base] of paths) {
      const course = { ...base, name: `Razina ${id}`, academicYear: "2026/2027" };
      const made = await send(state, url, {
        body: { ...course, aiPolicy: "encouraged", aiLevelKey: "encouraged" },
        headers,
      });
      expect(contractProblems(id, made)).toEqual([]);
      for (const wrong of [
        { aiPolicy: "prohibited", aiLevelKey: "encouraged" },
        { aiPolicy: "prohibited", aiLevelKey: "nepoznata-razina" },
      ]) {
        const refused = await send(state, url, { body: { ...course, ...wrong }, headers });
        expect([id, refused.status]).toEqual([id, 422]);
      }
    }
    const url = "/api/v1/institution/courses";
    const replay = { name: "Razina institution.courses.post", academicYear: "2026/2027" };
    const same = await send(state, url, {
      body: { ...replay, aiPolicy: "encouraged" },
      headers: teacher,
    });
    expect(same.status).toBe(200);
    const list = await send(state, "/api/v1/teacher/courses", { headers: teacher });
    expect(contractProblems("teacher.courses.get", list)).toEqual([]);
    const levels = (list.json as { courses: { name: string; aiLevelKey: string }[] }).courses;
    expect(levels.find((c) => c.name === replay.name)?.aiLevelKey).toBe("encouraged");
    expect(levels.every((c) => typeof c.aiLevelKey === "string")).toBe(true);
  });

  it("the holder adds a group and a teacher; the list names the teachers, not the students", async () => {
    const state = createState();
    const holder = await signIn(state, "nastavnik");
    const groups = `/api/v1/institution/courses/${IDS.course}/groups`;
    const added = await send(state, groups, { body: { name: "Grupa C" }, headers: holder });
    const id = (added.json as { id: string }).id;
    expect(await send(state, groups, { body: { name: "Grupa C" }, headers: holder })).toMatchObject(
      {
        json: { id },
      },
    );
    const teachers = `/api/v1/institution/groups/${id}/teachers`;
    const body = { teacherId: IDS.teacher2 };
    expect((await send(state, teachers, { body, headers: holder })).json).toEqual({
      assigned: true,
    });
    expect((await send(state, teachers, { body, headers: holder })).json).toEqual({
      assigned: false,
    });
    const list = await send(state, groups, { headers: holder });
    expect(contractProblems("institution.course-groups.get", list)).toEqual([]);
    expect(list.json).toMatchObject({
      groups: expect.arrayContaining([
        expect.objectContaining({ id, teachers: [expect.objectContaining({ id: IDS.teacher2 })] }),
      ]),
    });
    const student = await signIn(state, "student");
    expect((await send(state, groups, { headers: student })).status).toBe(403);
  });

  it("a teacher creates an assignment once per requestKey; other content under the key is 409", async () => {
    const state = createState();
    const url = `/api/v1/institution/courses/${IDS.course}/assignments`;
    const teacher = await signIn(state, "nastavnik");
    const headers = teacher;
    const body = { requestKey: "b15e6f70-8192-4da4-8eb5-f60718293a05", ...CONTENT };
    const made = await send(state, url, { body, headers });
    expect(contractProblems("institution.course-assignments.post", made)).toEqual([]);
    expect((await send(state, url, { body, headers })).json).toEqual(made.json);
    expect((await send(state, url, { body: { ...body, title: "Drugi" }, headers })).status).toBe(
      409,
    );
    const wider = {
      ...body,
      requestKey: "b15e6f70-8192-4da4-8eb5-f60718293a06",
      aiPolicy: "encouraged",
    };
    expect((await send(state, url, { body: wider, headers: teacher })).status).toBe(422);
  });

  it("ED-D-SVRHE-SRV: the reasons of the purposes not allowed go with the version, absent and {} alike", async () => {
    const state = createState();
    const url = `/api/v1/institution/courses/${IDS.course}/assignments`;
    const headers = await signIn(state, "nastavnik");
    const reasons = { translation: "Prijevod je vlastiti rad.", formatting: "Oblikujte sami." };
    const key = (n: number) => `b15e6f70-8192-4da4-8eb5-f60718293b${String(n).padStart(2, "0")}`;
    const body = { requestKey: key(1), ...CONTENT, aiPurposeReasons: reasons };
    const made = await send(state, url, { body, headers });
    expect(contractProblems("institution.course-assignments.post", made)).toEqual([]);
    const id = (made.json as { id: string }).id;
    expect((await send(state, url, { body, headers })).json).toEqual(made.json);
    const without = { requestKey: key(1), ...CONTENT };
    expect((await send(state, url, { body: without, headers })).status).toBe(409);
    // Absent and {} are the same content under one key.
    const plain = { ...CONTENT, requestKey: key(2) };
    const first = await send(state, url, { body: plain, headers });
    expect(first.status).toBe(201);
    expect(
      (await send(state, url, { body: { ...plain, aiPurposeReasons: {} }, headers })).json,
    ).toEqual(first.json);
    const current = await send(state, `/api/v1/institution/assignments/${id}`, { headers });
    expect(contractProblems("institution.assignment.get", current)).toEqual([]);
    expect(current.json).toMatchObject({ aiPurposeReasons: reasons });
    const plainId = (first.json as { id: string }).id;
    const plainRead = await send(state, `/api/v1/institution/assignments/${plainId}`, { headers });
    expect(plainRead.json).not.toHaveProperty("aiPurposeReasons");
    // Each refusal is 422 and creates nothing.
    const refused = [
      { proofreading: "Dopuštena svrha nema razlog." },
      { translation: " Razmak na početku." },
      { translation: "Razmak na kraju " },
      { translation: "Kontrolni\u200Bznak." },
      { translation: "e\u0301 nije NFC." },
      { translation: "x".repeat(301) },
    ];
    for (const [n, aiPurposeReasons] of refused.entries()) {
      const bad = { ...CONTENT, requestKey: key(10 + n), aiPurposeReasons };
      expect((await send(state, url, { body: bad, headers })).status).toBe(422);
    }
    expect(
      (
        await send(state, url, {
          body: {
            ...CONTENT,
            requestKey: key(20),
            aiPurposeReasons: { translation: "ž".repeat(300) },
          },
          headers,
        })
      ).status,
    ).toBe(201);
  });

  it("ED-D-SVRHE-SRV: a new version takes its own reasons and the notice shows them", async () => {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    const made = await send(state, `/api/v1/institution/courses/${IDS.course}/assignments`, {
      body: { requestKey: "b15e6f70-8192-4da4-8eb5-f60718293c01", ...CONTENT },
      headers,
    });
    const id = (made.json as { id: string }).id;
    const versions = `/api/v1/institution/assignments/${id}/versions`;
    const reasons = { literature_search: "Izvore tražite sami." };
    const bad = { ...CONTENT, expectedVersion: 1, aiPurposeReasons: { proofreading: "Ne." } };
    expect((await send(state, versions, { body: bad, headers })).status).toBe(422);
    const next = { ...CONTENT, expectedVersion: 1, aiPurposeReasons: reasons };
    const published = await send(state, versions, { body: next, headers });
    expect(contractProblems("institution.assignment-versions.post", published)).toEqual([]);
    expect(published.json).toMatchObject({ versionNo: 2 });
    const student = await signIn(state, "student");
    const notice = await send(state, `/api/v1/student/assignments/${id}/notice`, {
      headers: student,
    });
    expect(contractProblems("student.notice.get", notice)).toEqual([]);
    expect(notice.json).toMatchObject({ versionNo: 2, aiPurposeReasons: reasons });
    // The next version without reasons has none: they are per version.
    await send(state, versions, { body: { ...CONTENT, expectedVersion: 2 }, headers });
    const later = await send(state, `/api/v1/student/assignments/${id}/notice`, {
      headers: student,
    });
    expect(later.json).toMatchObject({ versionNo: 3 });
    expect(later.json).not.toHaveProperty("aiPurposeReasons");
  });
});
