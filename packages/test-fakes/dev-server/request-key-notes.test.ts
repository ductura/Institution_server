// ARH-S9b on the dev fake server: a repeated defence question, mentor note or interview explanation
// with the same requestKey writes nothing again and answers with what was stored; the same key with
// other content is 422, because these routes declare no 409; without a key every request writes.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const INTERVIEW = `/api/v1/works/${IDS.document}/interview`;

const CASES = [
  {
    id: "teacher.defence-questions.post",
    as: "nastavnik",
    path: `/api/v1/teacher/works/${IDS.document}/defence-questions`,
    body: { text: "Prvo pitanje?", anchor: null },
    other: { text: "Drugo pitanje?", anchor: null },
  },
  {
    id: "mentorship.notes.post",
    as: "nastavnik",
    path: `/api/v1/mentorships/${IDS.mentorship}/notes`,
    body: { body: "Prva bilješka." },
    other: { body: "Druga bilješka." },
  },
  {
    id: "work.interview-explanations.post",
    as: "student",
    path: `${INTERVIEW}/explanations`,
    body: { questionId: null, text: "Prvo objašnjenje." },
    other: { questionId: null, text: "Drugo objašnjenje." },
  },
] as const;

describe("the request key of questions, notes and explanations", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other }) => {
    const state = createState();
    if (id === "work.interview-explanations.post") {
      const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
      const question = { paragraphRef: "odlomak-1", questionText: "Kako je nastao uzorak?" };
      await send(state, `${INTERVIEW}/questions`, {
        method: "POST",
        headers: teacher,
        body: question,
      });
      const invited = await send(state, `${INTERVIEW}/invite`, {
        method: "POST",
        headers: teacher,
      });
      expect(invited.status).toBe(200);
    }
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    const post = (content: object) => send(state, path, { method: "POST", headers, body: content });
    const requestKey = randomUUID();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(201);
    const again = await post({ ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(201);
    expect(again.json).toEqual(first.json);
    expect((await post({ ...other, requestKey })).status).toBe(422);
    const unkeyed = await post(body);
    expect(unkeyed.status).toBe(201);
    expect(unkeyed.json).not.toEqual(first.json);
  });
});
