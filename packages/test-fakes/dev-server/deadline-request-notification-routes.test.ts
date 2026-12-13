// NF-S-PRODULJ-OBAV on the dev fake server: the list is the caller's own, newest first, with a
// cursor that must be the caller's own; reading a notice keeps its first read time and only its
// recipient may read it. Invented data only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { seedDeadlineRequestNotice } from "./deadline-request-notification-routes.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = "/api/v1/notifications/deadline-requests";
const ASSIGNMENT = "00000000-0000-4000-8000-00000000a801";
const REQUEST = "00000000-0000-4000-8000-00000000b801";

type Page = {
  notifications: { id: string; kind: string; state: string; readAt: string | null }[];
  nextBefore: string | null;
};

function setUp() {
  const state = createState();
  const teacherNotice = seedDeadlineRequestNotice(state, {
    recipientId: IDS.teacher,
    kind: "deadline_request_new",
    targetId: ASSIGNMENT,
    requestId: REQUEST,
    requestKind: "extension",
    state: "pending",
    proposedAt: "2026-12-20T22:59:00.000Z",
    studentId: IDS.student,
    createdAt: "2026-12-10T09:30:00.000Z",
  });
  const studentNotice = seedDeadlineRequestNotice(state, {
    recipientId: IDS.student,
    kind: "deadline_request_decided",
    targetId: ASSIGNMENT,
    requestId: REQUEST,
    requestKind: "late_exception",
    state: "approved",
    proposedAt: "2026-12-22T10:00:00.000Z",
    studentId: IDS.student,
    createdAt: "2026-12-11T08:15:00.000Z",
  });
  return { state, teacherNotice, studentNotice };
}

describe("deadline request notifications", () => {
  it("is empty until a notice is seeded", async () => {
    const state = createState();
    const answer = await send(state, PATH, { headers: await signIn(state, "student") });
    expect(answer.status).toBe(200);
    expect(contractProblems("notifications.deadline-requests.list.get", answer)).toEqual([]);
    expect((answer.json as Page).notifications).toEqual([]);
  });

  it("gives each account only its own notices, in the shape of the contract", async () => {
    const { state, teacherNotice, studentNotice } = setUp();
    const teacher = await send(state, PATH, { headers: await signIn(state, "nastavnik") });
    expect(contractProblems("notifications.deadline-requests.list.get", teacher)).toEqual([]);
    expect((teacher.json as Page).notifications.map((n) => n.id)).toEqual([teacherNotice.id]);
    const student = await send(state, PATH, { headers: await signIn(state, "student") });
    expect(contractProblems("notifications.deadline-requests.list.get", student)).toEqual([]);
    expect((student.json as Page).notifications).toMatchObject([
      { id: studentNotice.id, kind: "deadline_request_decided", state: "approved" },
    ]);
  });

  it("refuses a cursor that is not the caller's own", async () => {
    const { state, teacherNotice } = setUp();
    const student = await signIn(state, "student");
    const answer = await send(state, PATH, {
      headers: student,
      query: `?before=${teacherNotice.id}`,
    });
    expect(answer.status).toBe(404);
  });

  it("marks a notice read once, only for its recipient", async () => {
    const { state, studentNotice } = setUp();
    const student = await signIn(state, "student");
    const teacher = await signIn(state, "nastavnik");
    const read = `/api/v1/notifications/${studentNotice.id}/read`;
    expect((await send(state, read, { method: "POST", headers: teacher })).status).toBe(404);
    expect((await send(state, read, { method: "POST", headers: student })).status).toBe(204);
    const first = ((await send(state, PATH, { headers: student })).json as Page).notifications[0]!;
    expect(first.readAt).not.toBeNull();
    expect((await send(state, read, { method: "POST", headers: student })).status).toBe(204);
    const again = ((await send(state, PATH, { headers: student })).json as Page).notifications[0]!;
    expect(again.readAt).toBe(first.readAt);
  });
});
