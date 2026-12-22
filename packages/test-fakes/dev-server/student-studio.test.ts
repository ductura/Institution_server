// STUDIO-UGR-S7 (contract T9): the student's notebook on the dev server.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { fakeJournalScope } from "./state.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = `/api/v1/works/${IDS.document}/studio`;
const EMPTY = { revision: 0, state: "{}", scope: fakeJournalScope(IDS.student) };

it("keeps the student's notebook private and refuses stale revision, scope or media", async () => {
  const state = createState();
  const student = await signIn(state, "student");
  const put = (headers: object, body: object) =>
    send(state, PATH, {
      method: "PUT",
      headers: { ...headers, origin: "http://localhost:3000" },
      body,
    });
  const first = await send(state, PATH, { headers: student });
  expect(first.json).toEqual(EMPTY);
  expect(contractProblems("student.studio.get", first)).toEqual([]);
  const change = { ...EMPTY, state: JSON.stringify({ dnevnik: ["Suziti temu."] }) };
  const saved = await put(student, change);
  expect(saved.json).toEqual({ ...change, revision: 1 });
  expect(contractProblems("student.studio.put", saved)).toEqual([]);
  expect((await put(student, EMPTY)).status).toBe(409);
  expect(
    (await put(student, { ...EMPTY, revision: 1, scope: fakeJournalScope(IDS.teacher) })).status,
  ).toBe(409);
  expect((await put(student, { ...EMPTY, revision: 1, state: "[]" })).status).toBe(422);
  const media = JSON.stringify({ glas: "data:audio/webm;base64,GkXf" });
  expect((await put(student, { ...EMPTY, revision: 1, state: media })).status).toBe(422);
  const teacher = await signIn(state, "nastavnik");
  expect((await send(state, PATH, { headers: teacher })).status).toBe(404);
  expect((await put(teacher, { ...EMPTY, scope: fakeJournalScope(IDS.teacher) })).status).toBe(404);
  // The teacher's own notebook of the same work stays apart (T3).
  const teacherPath = `/api/v1/teacher/works/${IDS.document}/studio`;
  expect((await send(state, teacherPath, { headers: teacher })).json).toMatchObject({
    revision: 0,
    state: "{}",
  });
  expect((await send(state, PATH, { headers: student })).json).toEqual(saved.json);
});
