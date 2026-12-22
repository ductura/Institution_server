// ARH-S9b on the dev fake server: a repeated publication with the same requestKey publishes nothing
// again, neither a newer draft nor an old assessment over a newer one; the same key with other
// content is 409, and so is an assessment over a publication the teacher did not see.
import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";
import { liveSubmission } from "./work-rubric-routes.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/teacher/works/${IDS.document}`;

async function teacherOfSubmittedWork() {
  const state = createState();
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.state = "submitted";
  work.submittedAt = "2026-12-22T08:00:00.000Z";
  const headers = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  return {
    state,
    call: (method: string, path: string, body: unknown) =>
      send(state, `${WORK}${path}`, { method, headers, body }),
  };
}

it("publishes a conclusion once per key, and never a newer draft on a repeat", async () => {
  const id = "teacher.work-conclusion-publish-for-submission.post";
  const { state, call } = await teacherOfSubmittedWork();
  const draft = (text: string) => call("PUT", "/conclusion", { text });
  const publish = (body: unknown) => call("POST", "/conclusion/publish/submission", body);
  const requestKey = randomUUID();
  const body = { expectedSubmissionId: liveSubmission(state, IDS.document), requestKey };

  expect((await draft("Prvi osvrt.")).status).toBe(200);
  const first = await publish(body);
  expect(first.status).toBe(200);
  expect(contractProblems(id, first)).toEqual([]);
  expect((await draft("Drugi osvrt.")).status).toBe(200);
  const again = await publish({ ...body, requestKey: requestKey.toUpperCase() });
  expect(contractProblems(id, again)).toEqual([]);
  expect(again).toMatchObject({
    status: 200,
    json: { draft: { text: "Drugi osvrt." }, published: { text: "Prvi osvrt." } },
  });
  expect((await publish({ ...body, expectedSubmissionId: randomUUID() })).status).toBe(409);
  expect(await publish({ ...body, requestKey: randomUUID() })).toMatchObject({
    status: 200,
    json: { published: { text: "Drugi osvrt." } },
  });
});

it("publishes an assessment once per key, and never an old one over a newer one", async () => {
  const id = "teacher.assessment-publication.post";
  const { call } = await teacherOfSubmittedWork();
  const publish = (body: unknown) => call("POST", "/assessment-publication", body);
  const content = { rubricVersion: 0, selectedLevels: [{ criterionId: "sources", level: 1 }] };
  const requestKey = randomUUID();
  const old = { ...content, feedback: "Prvo.", expectedPublicationId: null, requestKey };

  const first = await publish(old);
  expect(first.status).toBe(200);
  expect(contractProblems(id, first)).toEqual([]);
  const firstId = (first.json as { id: string }).id;
  const newer = { ...content, feedback: "Drugo." };
  expect((await publish({ ...newer, expectedPublicationId: null })).status).toBe(409);
  const second = await publish({ ...newer, expectedPublicationId: firstId });
  expect(second).toMatchObject({ status: 200, json: { replaces: firstId } });

  const again = await publish({ ...old, requestKey: requestKey.toUpperCase() });
  expect(again).toEqual(first);
  expect((await publish({ ...old, feedback: "Treće." })).status).toBe(409);
  // Without the key the old request is refused by the publication it names.
  expect((await publish({ ...old, requestKey: undefined })).status).toBe(409);
  const { id: secondId } = second.json as { id: string };
  expect(
    await publish({ ...newer, feedback: "Treće.", expectedPublicationId: secondId }),
  ).toMatchObject({ status: 200, json: { replaces: secondId } });
});
