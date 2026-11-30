// FUN-PLANER-SRV on the dev fake server: the course teacher sets the milestones of a course
// assignment, the student of a work in it reads them through work.milestones.get and
// work.milestone-states.get, submits one, and the course teacher asks for a revision or approves
// it (FUN-ETAPE-PREDAJA-FAKE, as the real routes after FUN-ETAPE-PREDAJA-BAZA/SRV): 403 for
// another part in the work, 404 for anyone without one. Invented texts only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const URL = `/api/v1/teacher/assignments/${IDS.assignment}/milestones`;
const LIST = {
  milestones: [
    { title: "Izmišljeni nacrt", dueAt: "2026-12-05T12:00:00Z" },
    {
      title: "Izmišljeno poglavlje",
      description: "Izmišljeni opis.",
      dueAt: "2027-01-10T12:00:00+01:00",
    },
  ],
};

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  return { state, teacher, student };
}

describe("milestones of a course assignment", () => {
  it("are set by the course teacher and read by the student of a work in the assignment", async () => {
    const { state, teacher, student } = await setUp();
    expect((await send(state, URL, { headers: teacher })).json).toEqual({ milestones: [] });
    const put = await send(state, URL, { method: "PUT", headers: teacher, body: LIST });
    expect(put.status).toBe(200);
    expect(contractProblems("teacher.assignment-milestones.put", put)).toEqual([]);
    const set = (put.json as { milestones: { id: string; dueAt: string }[] }).milestones;
    expect(set.map((m) => m.dueAt)).toEqual([
      "2026-12-05T12:00:00.000Z",
      "2027-01-10T11:00:00.000Z",
    ]);
    expect((await send(state, URL, { headers: teacher })).json).toEqual(put.json);

    const works = await send(state, `/api/v1/works/${IDS.document}/milestones`, {
      headers: student,
    });
    expect(contractProblems("work.milestones.get", works)).toEqual([]);
    const titles = (works.json as { milestones: { title: string }[] }).milestones.map(
      (m) => m.title,
    );
    expect(titles).toEqual(expect.arrayContaining(["Izmišljeni nacrt", "Izmišljeno poglavlje"]));
    const states = await send(state, `/api/v1/works/${IDS.document}/milestone-states`, {
      headers: student,
    });
    expect(contractProblems("work.milestone-states.get", states)).toEqual([]);
    expect(
      (states.json as { milestones: { id: string; state: string }[] }).milestones.find(
        (m) => m.id === set[0]!.id,
      ),
    ).toMatchObject({ state: "not_submitted" });

    // The student owner submits a course milestone like any other.
    const submit = await send(
      state,
      `/api/v1/works/${IDS.document}/milestones/${set[0]!.id}/submit`,
      {
        method: "POST",
        headers: student,
      },
    );
    expect(submit.status).toBe(200);
    expect(contractProblems("work.milestones.submit.post", submit)).toEqual([]);
    expect(submit.json).toMatchObject({ id: set[0]!.id, state: "submitted" });

    // Keeping the first by id, dropping the second: the student reads the new list at once.
    // (The first one has progress now, so only the second may go: the removal keeps it.)
    const kept = await send(state, URL, {
      method: "PUT",
      headers: teacher,
      body: { milestones: [{ id: set[0]!.id, title: "Nacrt v2", dueAt: "2026-12-06T12:00:00Z" }] },
    });
    expect((kept.json as { milestones: { id: string }[] }).milestones[0]!.id).toBe(set[0]!.id);
    const after = await send(state, `/api/v1/works/${IDS.document}/milestones`, {
      headers: student,
    });
    const now = (after.json as { milestones: { title: string }[] }).milestones.map((m) => m.title);
    expect(now).toContain("Nacrt v2");
    expect(now).not.toContain("Izmišljeno poglavlje");
  });

  it("is the same 404 for a student, an account without a role and an unknown assignment", async () => {
    const { state, student } = await setUp();
    const nobody = { ...(await signIn(state, "bez-uloge")), ...ORIGIN };
    for (const headers of [student, nobody]) {
      expect((await send(state, URL, { headers })).status).toBe(404);
      const put = await send(state, URL, { method: "PUT", headers, body: LIST });
      expect(put.status).toBe(404);
      expect(contractProblems("teacher.assignment-milestones.put", put, "not_found")).toEqual([]);
    }
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const unknown = `/api/v1/teacher/assignments/00000000-0000-4000-8000-0000000003ff/milestones`;
    expect((await send(state, unknown, { headers: teacher })).status).toBe(404);
    expect((await send(state, URL, {})).status).toBe(401);
  });

  it("refuses a deadline outside the assignment, a decreasing one, an unknown id, and a removal with progress", async () => {
    const { state, teacher } = await setUp();
    const bad = [
      [{ title: "Rano", dueAt: "2026-09-01T12:00:00Z" }],
      [{ title: "Kasno", dueAt: "2027-03-01T12:00:00Z" }],
      [
        { title: "Druga", dueAt: "2026-12-06T12:00:00Z" },
        { title: "Prva", dueAt: "2026-12-05T12:00:00Z" },
      ],
      [{ id: "00000000-0000-4000-8000-0000000003fe", title: "X", dueAt: "2026-12-05T12:00:00Z" }],
      [{ title: "   ", dueAt: "2026-12-05T12:00:00Z" }],
    ];
    for (const milestones of bad) {
      const put = await send(state, URL, { method: "PUT", headers: teacher, body: { milestones } });
      expect(put.status).toBe(422);
    }
    const put = await send(state, URL, { method: "PUT", headers: teacher, body: LIST });
    const id = (put.json as { milestones: { id: string }[] }).milestones[0]!.id;
    state.milestoneProgress.set(`${IDS.document}/${id}`, {
      state: "submitted",
      submittedRevisionId: 0,
      submittedAt: "2026-11-20T10:00:00.000Z",
      revisionComment: null,
      revisionDueAt: null,
      revisionRequestedAt: null,
      approvedAt: null,
      approvalMessage: null,
    });
    const removed = await send(state, URL, {
      method: "PUT",
      headers: teacher,
      body: { milestones: [] },
    });
    expect(removed.status).toBe(409);
    expect((await send(state, URL, { headers: teacher })).json).toEqual(put.json);
  });

  it("moves the deadline of a course milestone for one work only", async () => {
    const { state, teacher } = await setUp();
    const put = await send(state, URL, { method: "PUT", headers: teacher, body: LIST });
    const id = (put.json as { milestones: { id: string }[] }).milestones[0]!.id;
    const moved = await send(state, `/api/v1/works/${IDS.document}/milestones/${id}`, {
      method: "PATCH",
      headers: teacher,
      body: { dueAt: "2026-12-08T12:00:00Z" },
    });
    expect(moved.status).toBe(200);
    expect(moved.json).toMatchObject({ id, dueAt: "2026-12-08T12:00:00.000Z" });
    expect((await send(state, URL, { headers: teacher })).json).toEqual(put.json);
  });

  it("are submitted by the student and reviewed by the course teacher, with 403 and 404 as the real routes", async () => {
    const { state, teacher, student } = await setUp();
    const put = await send(state, URL, { method: "PUT", headers: teacher, body: LIST });
    const id = (put.json as { milestones: { id: string }[] }).milestones[0]!.id;
    const base = `/api/v1/works/${IDS.document}/milestones/${id}`;
    const stranger = { ...(await signIn(state, "student-2")), ...ORIGIN };
    const nobody = { ...(await signIn(state, "bez-uloge")), ...ORIGIN };
    const group = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    const post = (path: string, headers: Record<string, string>, body?: object) =>
      send(state, `${base}/${path}`, { method: "POST", headers, body });

    // No part in the work: the same 404 as an unknown milestone; the teacher of the course and
    // another part in the work (a teacher, before it is submitted) read 403 or 409 as the rules say.
    for (const headers of [stranger, nobody]) {
      expect((await post("submit", headers)).status).toBe(404);
      expect((await post("approve", headers, {})).status).toBe(404);
    }
    expect((await post("submit", teacher)).status).toBe(403);
    expect((await post("approve", teacher, {})).status).toBe(409);
    const unknown = "00000000-0000-4000-8000-0000000003fd";
    const missing = await send(
      state,
      `/api/v1/works/${IDS.document}/milestones/${unknown}/submit`,
      {
        method: "POST",
        headers: student,
      },
    );
    expect(missing.status).toBe(404);

    expect((await post("submit", student)).status).toBe(200);
    expect((await post("submit", student)).status).toBe(409);

    // A teacher who reaches the work only through a seminar group has a part in it: 403.
    state.courses[0]!.groups[0]!.teacherIds.push(IDS.teacher2);
    for (const [path, body] of [
      ["approve", { message: "U redu." }],
      ["request-revision", { comment: "Izmišljena primjedba." }],
    ] as const) {
      const refused = await post(path, group, body);
      expect(refused.status).toBe(403);
      expect(contractProblems(`work.milestones.${path}.post`, refused, "forbidden")).toEqual([]);
    }
    expect((await post("request-revision", student, { comment: "x" })).status).toBe(403);

    const revision = await post("request-revision", teacher, { comment: "Dopuni uvod." });
    expect(revision.status).toBe(200);
    expect(contractProblems("work.milestones.request-revision.post", revision)).toEqual([]);
    expect(revision.json).toMatchObject({
      state: "revision_requested",
      revisionComment: "Dopuni uvod.",
    });
    expect((await post("submit", student)).status).toBe(200);
    const approved = await post("approve", teacher, { message: "U redu." });
    expect(approved.status).toBe(200);
    expect(contractProblems("work.milestones.approve.post", approved)).toEqual([]);
    expect(approved.json).toMatchObject({ state: "approved", approvalMessage: "U redu." });
    expect((await post("approve", teacher, {})).status).toBe(409);
  });
});
