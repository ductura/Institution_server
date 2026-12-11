// F4-PM2-R08-SRV on the dev fake server: a state reset (as /__lazni/ponovno
// does it, by Object.assign) clears the accommodation mark, and a submission
// withdrawn since still locks it (409), as app.work_submission_requested does.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = `/api/v1/student/assignments/${IDS.assignment}/accommodation`;

describe("work accommodation mark", () => {
  it("forgets the mark on reset", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const put = await send(state, PATH, {
      method: "PUT",
      headers: student,
      body: { marked: true },
    });
    expect(put.json).toEqual({ marked: true, kinds: [], considerations: [] });
    Object.assign(state, createState());
    const again = { ...(await signIn(state, "student")), ...ORIGIN };
    expect((await send(state, PATH, { headers: again })).json).toEqual({
      marked: false,
      kinds: [],
      considerations: [],
    });
  });

  it("stays locked after a withdrawn submission", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const account = state.accounts.find((a) => a.key === "student");
    state.submissionWithdrawals.push({
      assignmentId: IDS.assignment,
      studentId: account!.id,
    } as (typeof state.submissionWithdrawals)[number]);
    const put = await send(state, PATH, {
      method: "PUT",
      headers: student,
      body: { marked: true },
    });
    expect(put.status).toBe(409);
  });

  it("sets kinds in canonical order, rejects bad lists and clears them on unmark", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const kindsPath = `${PATH}/kinds`;
    const put = (body: unknown, path = kindsPath) =>
      send(state, path, { method: "PUT", headers: student, body });
    const ok = await put({ kinds: ["dyslexia", "dictation"] });
    expect(ok.json).toEqual({
      marked: true,
      kinds: ["dictation", "dyslexia"],
      considerations: ["large_insertions", "uniform_rhythm", "long_pauses", "many_revisions"],
    });
    expect((await send(state, PATH, { headers: student })).json).toEqual(ok.json);
    expect((await put({ kinds: ["dictation", "dictation"] })).status).toBe(422);
    expect((await put({ kinds: ["telepathy"] })).status).toBe(422);
    expect(
      (await put({ kinds: [] }, `/api/v1/student/assignments/${randomUUID()}/accommodation/kinds`))
        .status,
    ).toBe(403);
    expect((await put({ marked: true }, PATH)).json).toEqual(ok.json);
    expect((await put({ marked: false }, PATH)).json).toEqual({
      marked: false,
      kinds: [],
      considerations: [],
    });
    expect((await put({ kinds: [] })).json).toEqual({
      marked: true,
      kinds: [],
      considerations: [],
    });
  });
});
