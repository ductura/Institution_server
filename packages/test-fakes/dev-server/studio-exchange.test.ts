import { expect, it } from "vitest";
import type { Operations } from "../../contracts/index.ts";
import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

type Feed = Operations["work.studio-exchange.get"]["success"]["body"];
type Lane = Feed["items"][number]["lane"];
type Headers = Record<string, string>;
const path = (lane: Lane) => `/api/v1/works/${IDS.document}/studio-exchange/${lane}`;
async function fixture(lane: Lane) {
  const state = createState();
  const student = await signIn(state, "student");
  const teacher = await signIn(state, "nastavnik");
  const second = await signIn(state, "nastavnik-2");
  const other = await signIn(state, "student-2");
  const get = (headers: Headers) => send(state, path(lane), { headers });
  const read = async (headers: Headers) => {
    const result = await get(headers);
    expect(result.status).toBe(200);
    expect(contractProblems("work.studio-exchange.get", result)).toEqual([]);
    return result.json as Feed;
  };
  const write = async (headers: Headers, body: object) => {
    const result = await send(state, path(lane), {
      headers: { ...headers, origin: "http://localhost:3000" },
      method: "POST",
      body: { lane, ...body },
    });
    if (result.status === 200)
      expect(contractProblems("work.studio-exchange.post", result)).toEqual([]);
    return result.status;
  };
  return { state, student, teacher, second, other, read, write, get };
}

it("shares an entry after a student post, checks version, and removes both parts on withdrawal", async () => {
  const { student, teacher, other, get, read, write } = await fixture("portfolio");
  expect((await get({})).status).toBe(401);
  expect((await get(other)).status).toBe(404);
  const post = { op: "create", period: "Jesen", skill: "method", text: "Moj osvrt." };
  expect(await write(teacher, post)).toBe(404);
  expect(await write(student, { ...post, text: " " })).toBe(422);
  expect(await write(student, post)).toBe(200);
  const { id, revision } = (await read(teacher)).items[0]!;
  const feedback = { op: "feedback", id, revision, text: "Dopuni." };
  expect(await write(student, feedback)).toBe(404);
  expect(await write(teacher, feedback)).toBe(200);
  expect(await write(teacher, feedback)).toBe(409);
  expect((await read(student)).items).toMatchObject([{ feedback: "Dopuni.", revision: 2 }]);
  expect(await write(student, { op: "revoke", id, revision: 2 })).toBe(200);
  expect(await read(teacher)).toEqual({ items: [], candidates: [] });
  expect(await write(teacher, { ...feedback, revision: 2 })).toBe(409);
});

it("limits recordings to creator and owner even when another teacher can see the work", async () => {
  const { state, student, teacher, second, read, write } = await fixture("audio");
  state.courses[0]!.teacherIds = [IDS.teacher2];
  const clip = {
    op: "create",
    nodeId: "p1",
    quote: "Prvi.",
    note: "",
    audio: "data:audio/wav;base64,UklGRgQAAABXQVZF",
  };
  expect(await write(student, clip)).toBe(404);
  expect(await write(teacher, { ...clip, audio: "data:audio/wav;base64,QQ==" })).toBe(422);
  expect(await write(teacher, clip)).toBe(200);
  expect((await read(student)).items).toMatchObject([{ own: false, audio: clip.audio }]);
  const { id, revision } = (await read(teacher)).items[0]!;
  expect(await read(second)).toEqual({ items: [], candidates: [] });
  expect(await write(second, { op: "revoke", id, revision })).toBe(409);
  expect(await write(teacher, { op: "revoke", id, revision })).toBe(200);
  expect(await read(student)).toEqual({ items: [], candidates: [] });
});

it("requires two active teachers, distinct proposal and approval, and hides private discussion", async () => {
  const { state, student, teacher, second, read, write, get } = await fixture("mentors");
  const create = {
    op: "create",
    nodeId: "p1",
    quote: "Prvi.",
    topic: "Nalaz",
    lead: "Prva uputa.",
    otherId: IDS.teacher2,
  };
  expect(await write(teacher, create)).toBe(404);
  state.courses[0]!.teacherIds = [IDS.teacher2];
  expect((await read(teacher)).candidates).toMatchObject([{ id: IDS.teacher2 }]);
  expect(await write(teacher, { ...create, otherId: IDS.teacher })).toBe(404);
  expect(await write(teacher, create)).toBe(200);
  const { id } = (await read(second)).items[0]!;
  const answer = { op: "second", id, revision: 1, text: "Druga uputa." };
  expect(await write(teacher, answer)).toBe(409);
  expect(await write(second, answer)).toBe(200);
  expect(await write(teacher, { op: "propose", id, revision: 2, text: "Prvi." })).toBe(200);
  expect(await write(teacher, { op: "approve", id, revision: 3 })).toBe(409);
  expect(await write(second, { op: "return", id, revision: 3, text: "Još jednom." })).toBe(200);
  expect(await write(second, { op: "propose", id, revision: 4, text: "Zajedno." })).toBe(200);
  expect(await write(teacher, { op: "approve", id, revision: 5 })).toBe(200);
  expect((await read(second)).items).toMatchObject([{ side: "second", final: "Zajedno." }]);
  expect((await get(student)).status).toBe(404);
  state.courses[0]!.teacherIds = [];
  expect(await read(teacher)).toEqual({ items: [], candidates: [] });
  expect((await get(second)).status).toBe(404);
});
