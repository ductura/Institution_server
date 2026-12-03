// SRV-ED-PROFIL-ALATI on the dev fake server: the teacher sets the tools (kept in the order formula,
// code, chem), the student of the assignment reads them, a repeated tool is 422 and an account that
// is not the teacher reads 404.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const TEACHER = `/api/v1/teacher/assignments/${IDS.assignment}/profile-tools`;
const STUDENT = `/api/v1/student/assignments/${IDS.assignment}/profile-tools`;

describe("profile tools", () => {
  it("the teacher sets them and the student reads them", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    expect((await send(state, STUDENT, { headers: student })).json).toEqual({ tools: [] });
    expect((await send(state, TEACHER, { headers: teacher })).json).toEqual({
      tools: [],
      changedAt: null,
    });
    const put = await send(state, TEACHER, {
      method: "PUT",
      headers: teacher,
      body: { tools: ["chem", "code"] },
    });
    expect(put.status).toBe(200);
    expect((put.json as { tools: string[] }).tools).toEqual(["code", "chem"]);
    expect((await send(state, STUDENT, { headers: student })).json).toEqual({
      tools: ["code", "chem"],
    });
  });

  it("refuses a repeated tool and a reader who is not the teacher", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const twice = await send(state, TEACHER, {
      method: "PUT",
      headers: teacher,
      body: { tools: ["code", "code"] },
    });
    expect(twice.status).toBe(422);
    expect((await send(state, TEACHER, { headers: student })).status).toBe(404);
    expect((await send(state, STUDENT, { headers: teacher })).status).toBe(404);
  });
});
