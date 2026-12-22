// ARH-S9b on the dev fake server: a repeated publication of drafts with the same requestKey writes
// nothing, also after a correction, and answers with what the student reads now; the same key with
// other content is 409.
import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const ROUTE = "teacher.assessment-publications.post";

it("does not publish an older assessment again on a late repeat", async () => {
  const state = createState();
  state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = await signIn(state, "student");
  const post = (feedback: string, extra: object) =>
    send(state, `/api/v1/teacher/assignments/${IDS.assignment}/assessment-publications`, {
      method: "POST",
      headers: teacher,
      body: { rubricVersion: 0, works: [{ documentId: IDS.document, feedback }], ...extra },
    });
  const read = async () =>
    (
      await send(state, `/api/v1/works/${IDS.document}/assessment-publication`, {
        headers: student,
      })
    ).json;
  const requestKey = randomUUID();

  const first = await post("Prvo obrazloženje.", { requestKey });
  expect(first.status).toBe(200);
  expect(contractProblems(ROUTE, first)).toEqual([]);
  expect(first.json).toMatchObject({ publications: [{ created: true }] });
  expect((await post("Ispravak.", {})).json).toMatchObject({ publications: [{ created: true }] });
  const corrected = await read();

  const late = await post("Prvo obrazloženje.", { requestKey: requestKey.toUpperCase() });
  expect(contractProblems(ROUTE, late)).toEqual([]);
  expect(late.json).toMatchObject({
    publications: [{ created: false, publication: { feedback: "Ispravak." } }],
  });
  expect(await read()).toEqual(corrected);
  expect((await post("Drugo obrazloženje.", { requestKey })).status).toBe(409);
  // Without the key the same request is a new correction, as before.
  expect((await post("Prvo obrazloženje.", {})).json).toMatchObject({
    publications: [{ created: true }],
  });
});
