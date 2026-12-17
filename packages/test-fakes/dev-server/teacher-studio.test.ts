import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { fakeJournalScope } from "./state.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = `/api/v1/teacher/works/${IDS.document}/studio`;
const EMPTY = { revision: 0, state: "{}", scope: fakeJournalScope(IDS.teacher) };

it("keeps Studio private and refuses stale revision or scope on the dev server", async () => {
  const state = createState();
  const teacher = await signIn(state, "nastavnik");
  const put = (headers: object, body: object) =>
    send(state, PATH, {
      method: "PUT",
      headers: { ...headers, origin: "http://localhost:3000" },
      body,
    });
  const first = await send(state, PATH, { headers: teacher });
  expect(first.json).toEqual(EMPTY);
  expect(contractProblems("teacher.studio.get", first)).toEqual([]);
  const change = { ...EMPTY, state: JSON.stringify({ notes: ["Prva bilješka."] }) };
  const saved = await put(teacher, change);
  expect(saved.json).toEqual({ ...change, revision: 1 });
  expect(contractProblems("teacher.studio.put", saved)).toEqual([]);
  expect((await put(teacher, EMPTY)).status).toBe(409);
  expect(
    (await put(teacher, { ...EMPTY, revision: 1, scope: fakeJournalScope(IDS.teacher2) })).status,
  ).toBe(409);
  expect((await put(teacher, { ...EMPTY, revision: 1, state: "[]" })).status).toBe(422);
  const student = await signIn(state, "student");
  expect((await send(state, PATH, { headers: student })).status).toBe(404);
  expect((await put(student, EMPTY)).status).toBe(404);
  expect((await send(state, PATH, { headers: teacher })).json).toEqual(saved.json);
});
