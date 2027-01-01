// OC-8, OC-133 on the dev fake server: a text for a single criterion, "not applicable" with its
// reason, and a criterion that was not assessed, which is refused until the teacher confirms it.
import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const TOPIC = { criterionId: "topic", explanation: "Izmišljeni tekst.", notApplicable: false };
const SOURCES = { criterionId: "sources", explanation: "Izmišljeni razlog.", notApplicable: true };
const LEVELS = [{ criterionId: "topic", level: 1 }];

async function setUp() {
  const state = createState();
  state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
  const headers = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = await signIn(state, "student");
  return {
    post: async (body: object) => {
      const answer = await send(
        state,
        `/api/v1/teacher/works/${IDS.document}/assessment-publication`,
        {
          method: "POST",
          headers,
          body: { rubricVersion: 0, selectedLevels: LEVELS, feedback: null, ...body },
        },
      );
      const code = { 409: "conflict", 422: "invalid_input" }[answer.status];
      expect(contractProblems("teacher.assessment-publication.post", answer, code)).toEqual([]);
      return answer;
    },
    read: async () => {
      const answer = await send(state, `/api/v1/works/${IDS.document}/assessment-publication`, {
        headers: student,
      });
      expect(contractProblems("student.assessment-publication.get", answer)).toEqual([]);
      return answer.json;
    },
  };
}

it("publishes texts for single criteria in the rubric's order and the student reads them", async () => {
  const { post, read } = await setUp();
  const first = await post({ criterionExplanations: [SOURCES, TOPIC] });
  expect(first.status).toBe(200);
  const texts = { criterionExplanations: [TOPIC, SOURCES] };
  expect(first.json).toMatchObject({ ...texts, replaces: null });
  expect(await read()).toMatchObject({ publication: texts });
  // The same content adds nothing; another text and no text are corrections.
  expect((await post({ criterionExplanations: [TOPIC, SOURCES] })).json).toEqual(first.json);
  const changed = { ...TOPIC, explanation: "Izmišljeni ispravak." };
  expect((await post({ criterionExplanations: [changed, SOURCES] })).json).toMatchObject({
    replaces: (first.json as { id: string }).id,
  });
  expect((await post({})).json).not.toHaveProperty("criterionExplanations");
  // A text alone is a publication too.
  expect((await post({ selectedLevels: [], criterionExplanations: [TOPIC] })).status).toBe(200);
});

it("refuses a text that does not fit and a criterion left without an assessment", async () => {
  const { post, read } = await setUp();
  for (const criterionExplanations of [
    [{ ...TOPIC, notApplicable: true }],
    [{ ...SOURCES, explanation: "  " }],
    [SOURCES, SOURCES],
    [{ ...SOURCES, criterionId: "nepoznat" }],
  ]) {
    expect((await post({ criterionExplanations })).status).toBe(422);
  }
  expect((await post({ unassessedConfirmed: false })).status).toBe(422);
  expect(await read()).toEqual({ publication: null });
  expect((await post({ unassessedConfirmed: true })).status).toBe(200);
});

it("compares the texts under a request key", async () => {
  const { post } = await setUp();
  const requestKey = randomUUID();
  const first = await post({ criterionExplanations: [TOPIC], requestKey });
  await post({ criterionExplanations: [SOURCES] });
  expect((await post({ criterionExplanations: [TOPIC], requestKey })).json).toEqual(first.json);
  expect((await post({ criterionExplanations: [SOURCES], requestKey })).status).toBe(409);
  expect((await post({ requestKey })).status).toBe(409);
});
