// OC-7 on the dev fake server: a grade names the rubric version it was given by, a named old version
// is a conflict, and a value already written keeps its own. The real rules are 20261227730000.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };

it("keeps the rubric version of each grade", async () => {
  const state = createState();
  state.works.find((work) => work.documentId === IDS.document)!.state = "submitted";
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const put = (path: string, body: object, method = "PUT") =>
    send(state, `/api/v1/teacher/${path}`, { headers: teacher, method, body });
  const grade = (body: object) =>
    put(`works/${IDS.document}/grade`, { grade: "4", reason: null, publish: false, ...body });
  const versions = async () => {
    const read = await send(state, `/api/v1/teacher/works/${IDS.document}/grade`, {
      headers: teacher,
    });
    expect(contractProblems("teacher.work-grade.get", read)).toEqual([]);
    return (read.json as { history: { rubricVersion: number }[] }).history.map(
      ({ rubricVersion }) => rubricVersion,
    );
  };

  /** What "Moji radovi" says of the grade: published only, a draft never. */
  const listed = async () => {
    const list = await send(state, "/api/v1/student/works", { headers: student });
    expect(contractProblems("student-work.works.get", list)).toEqual([]);
    const { works } = list.json as { works: { workId: string; publishedGrade: unknown }[] };
    return works.find(({ workId }) => workId === IDS.document)!.publishedGrade;
  };

  expect((await grade({})).status).toBe(200);
  expect(await listed()).toBeNull();
  const levels = ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" }));
  const criteria = [{ id: "tema", title: "Izmišljena tema", levels }];
  const rubric = await put(`assignments/${IDS.assignment}/rubric`, {
    expectedVersion: 0,
    criteria,
  });
  expect(rubric.status).toBe(200);
  const justified = await put(
    `works/${IDS.document}/assessment-publication`,
    { rubricVersion: 1, selectedLevels: [], feedback: "Izmišljeno obrazloženje." },
    "POST",
  );
  expect(justified.status).toBe(200);

  expect((await grade({ rubricVersion: 0 })).status).toBe(409);
  expect(await versions()).toEqual([0]);
  // Published without a version it stays by version 0; confirmed under version 1 it is a new entry.
  expect((await grade({ publish: true })).status).toBe(200);
  expect((await grade({ rubricVersion: 1 })).status).toBe(200);
  expect((await grade({ rubricVersion: 1 })).status).toBe(200);
  expect(await versions()).toEqual([0, 0, 1]);
  expect(await listed()).toMatchObject({ official: false, grade: "4", points: null });

  const shown = await send(state, `/api/v1/works/${IDS.document}/grade`, { headers: student });
  expect(contractProblems("student.work-grade.get", shown)).toEqual([]);
  expect(shown.json).toMatchObject({
    grade: { rubricVersion: 0, justificationRubricVersion: 1 },
    history: [{}],
  });
});
