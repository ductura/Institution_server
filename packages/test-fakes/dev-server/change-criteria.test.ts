// The fake links between changes and criteria (OC-60) answer as
// collaboration.list_change_criteria and save_change_criterion do. Every value
// is invented.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";
import { recordVersionSaved } from "./versions-routes.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = `/api/v1/teacher/works/${IDS.document}/change-criteria`;

it("keeps the teacher's links for one pair of versions and one rubric version", async () => {
  const state = createState();
  const work = state.works.find((item) => item.documentId === IDS.document)!;
  Object.assign(work, { revision: 3, lastChangeAt: "2026-10-03T10:00:00.000Z" });
  for (const revision of [1, 2]) {
    work.versionSnapshots.set(revision, "");
    recordVersionSaved(state, IDS.document, revision, `2026-10-0${revision}T10:00:00.000Z`);
  }
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const put = async (link: object, headers: Record<string, string> = teacher) => {
    const body = { fromRevision: 1, toRevision: 3, blockId: "blok-1", criterionId: null, ...link };
    const got = await send(state, PATH, { headers, method: "PUT", body });
    if (got.status === 200)
      expect(contractProblems("teacher.change-criterion.put", got)).toEqual([]);
    return got;
  };
  const list = async (from = 1, to = 3, headers: Record<string, string> = teacher) => {
    const got = await send(state, `${PATH}?fromRevision=${from}&toRevision=${to}`, { headers });
    if (got.status === 200)
      expect(contractProblems("teacher.change-criteria.get", got)).toEqual([]);
    return got;
  };

  expect((await put({ blockId: "blok-2", criterionId: "method" })).status).toBe(200);
  expect((await put({ criterionId: "language" })).status).toBe(200);
  expect((await put({ criterionId: "sources" })).json).toMatchObject({ rubricVersion: 0 });
  expect((await list()).json).toEqual({
    documentId: IDS.document,
    fromRevision: 1,
    toRevision: 3,
    rubricVersion: 0,
    links: [
      { blockId: "blok-1", criterionId: "sources" },
      { blockId: "blok-2", criterionId: "method" },
    ],
  });
  expect((await list(2, 3)).json).toMatchObject({ links: [] });
  expect((await put({})).status).toBe(200);
  expect((await list()).json).toMatchObject({ links: [{ blockId: "blok-2" }] });

  expect((await put({ criterionId: "ocjena" })).status).toBe(404);
  expect((await put({ toRevision: 4 })).status).toBe(404);
  expect((await put({ toRevision: 1 })).status).toBe(422);
  expect((await list(3, 1)).status).toBe(422);
  expect((await put({ criterionId: "sources" }, student)).status).toBe(404);
  expect((await list(1, 3, student)).status).toBe(404);

  const levels = ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" }));
  const rubric = await send(state, `/api/v1/teacher/assignments/${IDS.assignment}/rubric`, {
    headers: teacher,
    method: "PUT",
    body: { expectedVersion: 0, criteria: [{ id: "tema", title: "Izmišljena tema", levels }] },
  });
  expect(rubric.status).toBe(200);
  expect((await list()).json).toMatchObject({ rubricVersion: 1, links: [] });
});
