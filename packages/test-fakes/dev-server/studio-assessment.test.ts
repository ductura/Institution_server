import { expect, it } from "vitest";
import type { Operations } from "../../contracts/index.ts";
import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

// All people, works and texts are fictitious.
type Feed = Operations["work.studio-assessments.get"]["success"]["body"];
type Headers = Record<string, string>;
const path = `/api/v1/works/${IDS.document}/studio-assessments`;

async function fixture() {
  const state = createState();
  const student = await signIn(state, "student");
  const teacher = await signIn(state, "nastavnik");
  const second = await signIn(state, "nastavnik-2");
  const other = await signIn(state, "student-2");
  // The second teacher teaches the same course, so she can see the work.
  state.courses[0]!.teacherIds = [IDS.teacher2];
  const get = (headers: Headers) => send(state, path, { headers });
  const read = async (headers: Headers) => {
    const result = await get(headers);
    expect(result.status).toBe(200);
    expect(contractProblems("work.studio-assessments.get", result)).toEqual([]);
    return result.json as Feed;
  };
  const write = async (headers: Headers, body: object) => {
    const result = await send(state, path, {
      headers: { ...headers, origin: "http://localhost:3000" },
      method: "POST",
      body,
    });
    if (result.status === 200)
      expect(contractProblems("work.studio-assessments.post", result)).toEqual([]);
    return result.status;
  };
  return { student, teacher, second, other, read, write, get };
}

const OPEN = { op: "open", kind: "rubric", nodeId: "odlomak-1", topic: "Jasnoća argumenta" };

it("keeps each answer sealed until the reader has committed its own", async () => {
  const { student, teacher, second, other, get, read, write } = await fixture();
  expect((await get({})).status).toBe(401);
  expect((await get(other)).status).toBe(404);
  expect(await write(student, OPEN)).toBe(404);
  expect(await write(teacher, OPEN)).toBe(200);
  const id = (await read(student)).items[0]!.id;
  expect((await read(second)).items).toEqual([]);
  expect(await write(student, { op: "answer", id, note: "Bez razine." })).toBe(422);
  expect(await write(student, { op: "answer", id, level: "met", note: "Jasno je." })).toBe(200);
  expect(await write(student, { op: "answer", id, level: "partial", note: "Drugo." })).toBe(409);
  expect((await read(teacher)).items[0]).toMatchObject({
    own: null,
    other: null,
    otherAnswered: true,
  });
  expect(await write(teacher, { op: "withdraw", id })).toBe(409);
  expect(await write(teacher, { op: "answer", id, level: "partial", note: "Tek u trećem." })).toBe(
    200,
  );
  expect((await read(student)).items[0]).toMatchObject({
    own: { level: "met", note: "Jasno je." },
    other: { level: "partial", note: "Tek u trećem." },
  });
});

it("lets the opening teacher withdraw before the author answers", async () => {
  const { student, teacher, second, read, write } = await fixture();
  expect(await write(teacher, { ...OPEN, kind: "understanding" })).toBe(200);
  const id = (await read(teacher)).items[0]!.id;
  expect(await write(second, { op: "withdraw", id })).toBe(409);
  expect(await write(student, { op: "withdraw", id })).toBe(404);
  expect(await write(teacher, { op: "withdraw", id })).toBe(200);
  expect((await read(student)).items).toEqual([]);
});
