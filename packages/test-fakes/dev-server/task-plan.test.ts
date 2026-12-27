// PLAN-MENTORSTVO on the dev fake server: the student of a mentorship keeps the plan of steps of the
// mentored work, as of a course assignment; the mentor and another person read the same 404.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const steps = [{ id: "s1", text: "Izmišljeni korak", done: false }];

it.each([
  ["a course assignment", IDS.assignment],
  ["a mentored work", IDS.thesis],
])("keeps the plan of %s for its student alone", async (_name, assignmentId) => {
  const state = createState();
  const path = `/api/v1/student/assignments/${assignmentId}/plan`;
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const write = { method: "PUT", body: { expectedStateVersion: "0", steps } };

  expect((await send(state, path, { headers: student })).json).toEqual({
    steps: [],
    stateVersion: "0",
  });
  const put = await send(state, path, { ...write, headers: student });
  expect(put.json).toEqual({ steps, stateVersion: "1" });
  expect(contractProblems("student.assignment-plan.put", put)).toEqual([]);
  expect((await send(state, path, { ...write, headers: student })).status).toBe(409);
  const suggestion = await send(state, `${path}/suggestion?wordGoal=1000`, { headers: student });
  expect(suggestion.status).toBe(200);
  expect(contractProblems("student.assignment-plan-suggestion.get", suggestion)).toEqual([]);

  expect((await send(state, path, { headers: teacher })).status).toBe(404);
  expect((await send(state, path, { ...write, headers: teacher })).status).toBe(404);
  expect((await send(state, `${path}/suggestion`, { headers: teacher })).status).toBe(404);
});
