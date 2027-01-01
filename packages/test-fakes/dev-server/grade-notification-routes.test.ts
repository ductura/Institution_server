// OC-28 and OC-16 on the dev fake server: one notice for the first published grade, one for each
// published change, none for a working grade or a repeat, and never a grade or a reason in it.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = "/api/v1/notifications/grades";
type Page = { notifications: { id: string; kind: string; readAt: string | null }[] };

it("tells the student of a published grade and of its change, once each", async () => {
  const state = createState();
  state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const work = `/api/v1/teacher/works/${IDS.document}`;
  const grade = async (value: string, reason: string | null, publish: boolean) => {
    const body = { grade: value, reason, publish };
    const sent = await send(state, `${work}/grade`, { headers: teacher, method: "PUT", body });
    expect(sent.status).toBe(200);
  };
  const list = async (headers: Record<string, string>) => {
    const read = await send(state, PATH, { headers });
    expect(contractProblems("notifications.grades.list.get", read)).toEqual([]);
    return read.json as Page;
  };
  const kinds = async () => (await list(student)).notifications.map(({ kind }) => kind);

  const feedback = "Izmišljeno obrazloženje.";
  const justified = await send(state, `${work}/assessment-publication`, {
    headers: teacher,
    method: "POST",
    body: { rubricVersion: 0, selectedLevels: [], feedback },
  });
  expect(justified.status).toBe(200);

  await grade("3", null, false);
  expect(await kinds()).toEqual([]);
  await grade("3", null, true);
  await grade("3", null, true);
  expect(await kinds()).toEqual(["grade_published"]);
  await grade("4", "Izmišljen razlog.", false);
  expect(await kinds()).toEqual(["grade_published"]);
  await grade("4", "Izmišljen razlog.", true);
  expect(await kinds()).toEqual(["grade_changed", "grade_published"]);

  const page = await list(student);
  expect(JSON.stringify(page)).not.toContain("Izmišljen");
  expect(page.notifications[0]).toMatchObject({
    targetId: IDS.assignment,
    documentId: IDS.document,
    readAt: null,
  });
  const [newest] = page.notifications;
  const second = await send(state, `${PATH}?before=${newest!.id}`, { headers: student });
  expect((second.json as Page).notifications.map(({ kind }) => kind)).toEqual(["grade_published"]);

  // The teacher has none, and may neither use nor read the student's.
  expect((await list(teacher)).notifications).toEqual([]);
  expect((await send(state, `${PATH}?before=${newest!.id}`, { headers: teacher })).status).toBe(
    404,
  );
  const readOne = (headers: Record<string, string>) =>
    send(state, `/api/v1/notifications/${newest!.id}/read`, { headers, method: "POST" });
  expect((await readOne(teacher)).status).toBe(404);
  expect((await readOne(student)).status).toBe(204);
  expect((await list(student)).notifications[0]?.readAt).not.toBeNull();
  expect((await send(state, PATH)).status).toBe(401);

  for (const course of state.courses) course.studentIds = [];
  expect((await list(student)).notifications).toEqual([]);
});
