// NF-N-PRIGOVOR-SRV on the dev fake server: the student objects to the latest publication within
// the period, one open objection at a time; the teacher of the work is told, answers once and may
// link a later publication; the student is told of the answer; the administrator reads only the
// trail; everyone else reads 404. All values are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";
import { seedAssessmentPublication } from "./work-rubric-routes.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const FIRST = "00000000-0000-4000-8000-000000002101";
const LATER = "00000000-0000-4000-8000-000000002106";
const OWN_PATH = `/api/v1/works/${IDS.document}/assessment-objections`;
const TEACHER_PATH = `/api/v1/teacher/assignments/${IDS.assignment}/assessment-objections`;

async function setUp(publishedAt = new Date().toISOString()) {
  const state = createState();
  seedAssessmentPublication(state, IDS.document, FIRST, publishedAt);
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const other = { ...(await signIn(state, "student-2")), ...ORIGIN };
  return { state, student, teacher, admin, other };
}

describe("assessment objections", () => {
  it("objects once, is answered once and tells each side", async () => {
    const { state, student, teacher, admin, other } = await setUp();
    const window = await send(state, OWN_PATH, { headers: student });
    expect(contractProblems("student.assessment-objections.get", window)).toEqual([]);
    expect(window.json).toMatchObject({ window: { publicationId: FIRST, open: true } });

    const body = { publicationId: FIRST, text: "Izmišljeni prigovor.", criterionId: "sources" };
    expect((await send(state, OWN_PATH, { headers: other, body })).status).toBe(404);
    expect(
      (await send(state, OWN_PATH, { headers: student, body: { ...body, criterionId: "method" } }))
        .status,
    ).toBe(422);
    const filed = await send(state, OWN_PATH, { headers: student, body });
    expect(filed.status).toBe(201);
    expect(contractProblems("student.assessment-objection.post", filed)).toEqual([]);
    const id = (filed.json as { objection: { id: string } }).objection.id;
    expect((await send(state, OWN_PATH, { headers: student, body })).status).toBe(409);

    const told = await send(state, "/api/v1/notifications/assessment-objections", {
      headers: teacher,
    });
    expect(told.json).toMatchObject({ notifications: [{ objectionId: id, event: "filed" }] });
    expect((await send(state, TEACHER_PATH, { headers: other })).status).toBe(404);
    expect((await send(state, TEACHER_PATH, { headers: teacher })).json).toMatchObject({
      objections: [{ id, state: "received" }],
    });

    const answerPath = `${TEACHER_PATH}/${id}/answer`;
    const answer = { outcome: "corrected", text: "Ispravljeno.", correctedPublicationId: LATER };
    expect((await send(state, answerPath, { headers: teacher, body: answer })).status).toBe(422);
    seedAssessmentPublication(state, IDS.document, LATER, new Date().toISOString());
    const answered = await send(state, answerPath, { headers: teacher, body: answer });
    expect(answered.status).toBe(200);
    expect(contractProblems("teacher.assessment-objection-answer.post", answered)).toEqual([]);
    expect((await send(state, answerPath, { headers: teacher, body: answer })).status).toBe(409);
    expect(
      (await send(state, "/api/v1/notifications/assessment-objections", { headers: student })).json,
    ).toMatchObject({ notifications: [{ objectionId: id, event: "answered" }] });

    const trail = await send(state, "/api/v1/institution/assessment-objection-trail", {
      headers: admin,
    });
    expect(contractProblems("institution.assessment-objection-trail.get", trail)).toEqual([]);
    expect((trail.json as { events: { action: string }[] }).events.map((e) => e.action)).toEqual([
      "corrected",
      "filed",
    ]);
    expect(
      (await send(state, "/api/v1/institution/assessment-objection-trail", { headers: teacher }))
        .status,
    ).toBe(403);
  });

  it("lets only the recipient read and archive the notice of an objection", async () => {
    const { state, student, teacher, other } = await setUp();
    const body = { publicationId: FIRST, text: "Izmišljeni prigovor." };
    expect((await send(state, OWN_PATH, { headers: student, body })).status).toBe(201);
    const list = async () =>
      (
        (await send(state, "/api/v1/notifications/assessment-objections", { headers: teacher }))
          .json as {
          notifications: { id: string; readAt: string | null; archivedAt: string | null }[];
        }
      ).notifications[0];
    const notice = await list();
    expect(notice?.readAt).toBeNull();
    const readPath = `/api/v1/notifications/${notice?.id}/read`;
    const archivePath = `/api/v1/notifications/${notice?.id}/archive`;
    expect((await send(state, readPath, { method: "POST", headers: other })).status).toBe(404);
    expect((await send(state, archivePath, { method: "POST", headers: other })).status).toBe(404);
    expect((await send(state, readPath, { method: "POST", headers: teacher })).status).toBe(204);
    expect((await list())?.readAt).not.toBeNull();
    const archived = await send(state, archivePath, { method: "POST", headers: teacher });
    expect(archived.status).toBeLessThan(300);
    expect((await list())?.archivedAt).not.toBeNull();
  });

  it("refuses after the period with not_open", async () => {
    const { state, student } = await setUp("2026-01-01T08:00:00.000Z");
    const late = await send(state, OWN_PATH, {
      headers: student,
      body: { publicationId: FIRST, text: "Prekasno." },
    });
    expect(late.status).toBe(409);
    expect(late.json).toMatchObject({ code: "not_open" });
    expect((await send(state, OWN_PATH, { headers: student })).json).toMatchObject({
      window: { open: false },
    });
  });
});
