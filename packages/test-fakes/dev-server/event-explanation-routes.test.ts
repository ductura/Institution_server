// ZNAK-BILJESKA-IZVOZ-SRV on the dev fake server: a note beside a sign needs a
// text that says something, the student reads it at once and the teacher only
// once the work is submitted. All values are invented.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = `/api/v1/works/${IDS.document}/event-explanations`;
const NOTE = {
  eventId: "paste-sign/0a000000-0000-4000-8000-000000000001",
  context: "own_notes",
  text: "Iz mojih bilježaka.",
};

it("keeps a note beside a sign from the teacher until the submission, and refuses an empty one", async () => {
  const state = createState();
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const post = (body: unknown) => send(state, PATH, { method: "POST", headers: student, body });
  const count = async (headers: Record<string, string>) =>
    ((await send(state, PATH, { headers })).json as { explanations: unknown[] }).explanations
      .length;

  expect((await post({ ...NOTE, text: null })).status).toBe(422);
  expect((await post({ ...NOTE, text: "\u200B" })).status).toBe(422);
  expect((await post({ eventId: "pastes/0", context: "own_notes" })).status).toBe(201);
  expect((await post(NOTE)).status).toBe(201);
  expect([await count(student), await count(teacher)]).toEqual([2, 1]);
  state.works.find((work) => work.documentId === IDS.document)!.submittedAt =
    "2026-12-20T10:00:00.000Z";
  expect([await count(student), await count(teacher)]).toEqual([2, 2]);
});

it("adds and replaces nothing while the work is submitted (R-4)", async () => {
  const state = createState();
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const post = (body: unknown) => send(state, PATH, { method: "POST", headers: student, body });
  const work = state.works.find(({ documentId }) => documentId === IDS.document)!;
  const first = await post(NOTE);
  expect(first.status).toBe(201);
  const { explanationId } = first.json as { explanationId: string };

  work.submittedAt = "2026-12-20T10:00:00.000Z";
  expect((await post({ eventId: "pastes/1", context: "own_notes" })).status).toBe(409);
  expect((await post({ ...NOTE, supersedes: explanationId })).status).toBe(409);
  expect((await post({ ...NOTE, text: null })).status).toBe(422);
  expect(state.eventExplanations).toHaveLength(1);

  // Withdrawn or returned for revision.
  work.submittedAt = null;
  expect((await post({ ...NOTE, supersedes: explanationId })).status).toBe(201);
});
