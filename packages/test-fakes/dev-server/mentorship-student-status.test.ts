// IDN-17-SRV on the dev fake server: a person who teaches and studies gets a
// mentor as any student does and reads the own student side; a teacher who is
// no student does not, as in the database. Invented texts only.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const MINE = "/api/v1/student/mentorships";
const REQUESTS = "/api/v1/student/mentorship-requests";

it("asks for the student status, not for the absence of a teacher role", async () => {
  const state = createState();
  const mentor = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const assistant = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
  const open = (headers: Record<string, string>, studentId: string) =>
    send(state, "/api/v1/mentorships", {
      method: "POST",
      headers,
      body: { studentId, workType: "doctoral_thesis" },
    });

  expect((await open(mentor, IDS.teacher2)).status).toBe(404);
  expect((await send(state, MINE, { headers: assistant })).status).toBe(403);
  expect((await send(state, REQUESTS, { headers: assistant })).status).toBe(403);

  state.accounts.find((a) => a.id === IDS.teacher2)!.roles.push("student");
  expect((await open(assistant, IDS.teacher2)).status).toBe(404);
  const opened = await open(mentor, IDS.teacher2);
  expect(opened.status).toBe(201);
  const mine = await send(state, MINE, { headers: assistant });
  expect(contractProblems("mentorship.student-mentorships.get", mine)).toEqual([]);
  expect((mine.json as { mentorships: unknown[] }).mentorships).toEqual([
    expect.objectContaining({ workType: "doctoral_thesis", mentorId: IDS.teacher }),
  ]);
  expect((await send(state, REQUESTS, { headers: assistant })).status).toBe(200);
});
