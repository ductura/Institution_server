// OC-225, OC-226 and OC-309 on the dev fake server: a text of the rubric in other words reaches
// the student only once it is confirmed, and only for the latest version. Invented data only.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const words = (word: string, ...ids: string[]) =>
  ids.map((id) => ({
    id,
    title: `${word} ${id}`,
    levels: ["1", "2", "3"].map((n) => ({ label: `${word} ${n}`, descriptor: "" })),
  }));

it("gives the student a confirmed text only, until the rubric changes", async () => {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const write = async (method: "PUT" | "POST", path: string, body: object) =>
    send(state, `/api/v1/teacher/assignments/${IDS.assignment}/rubric${path}`, {
      headers: teacher,
      method,
      body,
    });
  const seen = async () => {
    const got = await send(state, `/api/v1/student/assignments/${IDS.assignment}/rubric/variants`, {
      headers: student,
    });
    expect(contractProblems("student.assignment-rubric-variants.get", got)).toEqual([]);
    return (got.json as { variants: unknown[] }).variants;
  };
  const plain = {
    language: "hr",
    plain: true,
    rubricVersion: 1,
    expectedRevision: 0,
    criteria: words("Jednostavno", "a", "b"),
  };
  const confirm = { language: "hr", plain: true, revision: 1 };

  await write("PUT", "", { expectedVersion: 0, criteria: words("Stručno", "a", "b") });
  expect((await write("PUT", "/variants", plain)).status).toBe(409);
  expect((await write("PUT", "/language", { language: "hr" })).status).toBe(200);
  expect((await write("PUT", "/variants", { ...plain, plain: false })).status).toBe(422);
  expect(
    (await write("PUT", "/variants", { ...plain, criteria: words("Jednostavno", "a") })).status,
  ).toBe(422);
  expect((await write("PUT", "/variants", plain)).status).toBe(200);
  expect(await seen()).toEqual([]);
  expect((await write("POST", "/variants/confirmation", { ...confirm, revision: 2 })).status).toBe(
    409,
  );
  expect((await write("POST", "/variants/confirmation", confirm)).status).toBe(200);
  expect(await seen()).toEqual([{ language: "hr", plain: true, criteria: plain.criteria }]);
  await write("PUT", "", { expectedVersion: 1, criteria: words("Novo", "a", "b") });
  expect(await seen()).toEqual([]);
});
