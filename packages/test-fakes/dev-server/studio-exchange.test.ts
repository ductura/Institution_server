import { expect, it } from "vitest";
import type { Operations } from "../../contracts/index.ts";
import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

type Feed = Operations["work.studio-exchange.get"]["success"]["body"];
type Lane = Feed["items"][number]["lane"];
type Headers = Record<string, string>;
const path = (lane: Lane) => `/api/v1/works/${IDS.document}/studio-exchange/${lane}`;
async function fixture(lane: Lane, state = createState()) {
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

it("lets only the author move a saved reflection and removes feedback on return to private", async () => {
  const draft = await fixture("private");
  const shared = await fixture("portfolio", draft.state);
  const { student, teacher, other } = draft;
  const reflection = { period: "Jesen", skill: "method", text: "Moj osvrt." };
  const create = { op: "create", ...reflection };
  for (const account of [teacher, other]) {
    expect((await draft.get(account)).status).toBe(404);
    expect(await draft.write(account, create)).toBe(404);
  }
  expect(await draft.write(student, create)).toBe(200);
  const { id } = (await draft.read(student)).items[0]!;
  const entry = { ...reflection, id, revision: 1, lane: "private" };
  expect(await draft.read(student)).toEqual({ items: [entry], candidates: [] });
  expect((await shared.read(teacher)).items).toEqual([]);
  const share = { op: "share", id, revision: 1 };
  expect(await draft.write(student, share)).toBe(200);
  expect(await draft.write(student, share)).toBe(409);
  expect((await draft.read(student)).items).toEqual([]);
  expect((await shared.read(teacher)).items).toEqual([
    { ...entry, lane: "portfolio", feedback: "", revision: 2 },
  ]);
  expect(await shared.write(teacher, { op: "feedback", id, revision: 2, text: "Savjet." })).toBe(
    200,
  );
  const withdraw = { op: "withdraw", id, revision: 3 };
  expect(await shared.write(teacher, withdraw)).toBe(404);
  expect(await shared.write(student, { ...withdraw, revision: 2 })).toBe(409);
  expect(await shared.write(student, withdraw)).toBe(200);
  expect((await shared.read(teacher)).items).toEqual([]);
  expect((await draft.read(student)).items).toEqual([{ ...entry, revision: 4 }]);
  expect(await draft.write(student, { op: "revoke", id, revision: 4 })).toBe(200);
  expect((await draft.read(student)).items).toEqual([]);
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
  for (const viewer of [teacher, second]) {
    expect((await read(viewer)).items).toMatchObject([
      {
        history: [{ proposal: "Prvi.", proposedBy: "lead", objection: "Još jednom." }],
      },
    ]);
  }
  expect((await get(student)).status).toBe(404);
  state.courses[0]!.teacherIds = [];
  expect(await read(teacher)).toEqual({ items: [], candidates: [] });
  expect((await get(second)).status).toBe(404);
});

it("keeps a reflection in its original collection if the destination is full", async () => {
  const draft = await fixture("private");
  const shared = await fixture("portfolio", draft.state);
  const post = { op: "create", period: "Jesen", skill: "method", text: "Moj osvrt." };
  for (let index = 0; index < 100; index++) {
    expect(await draft.write(draft.student, post)).toBe(200);
  }
  expect(await shared.write(shared.student, post)).toBe(200);
  const item = (await shared.read(shared.student)).items[0]!;
  const withdraw = { op: "withdraw", id: item.id, revision: item.revision };
  expect(await shared.write(shared.student, withdraw)).toBe(409);
  expect((await shared.read(shared.teacher)).items).toEqual([item]);
  const first = (await draft.read(draft.student)).items[0]!;
  expect(
    await draft.write(draft.student, { op: "revoke", id: first.id, revision: first.revision }),
  ).toBe(200);
  expect(await shared.write(shared.student, withdraw)).toBe(200);
  expect((await draft.read(draft.student)).items).toHaveLength(100);
  expect((await shared.read(shared.teacher)).items).toEqual([]);
});

it("retains all fifty returned proposals and still allows approval at the history limit", async () => {
  const { state, teacher, second, read, write } = await fixture("mentors");
  state.courses[0]!.teacherIds = [IDS.teacher2];
  expect(
    await write(teacher, {
      op: "create",
      nodeId: "p1",
      quote: "Primjer.",
      topic: "Uvod",
      lead: "Prva uputa.",
      otherId: IDS.teacher2,
    }),
  ).toBe(200);
  const { id } = (await read(second)).items[0]!;
  expect(await write(second, { op: "second", id, revision: 1, text: "Druga uputa." })).toBe(200);
  const history = [];
  for (let n = 0; n < 50; n++) {
    const proposal = "Prijedlog " + n;
    const objection = "Napomena " + n;
    const revision = 2 + 2 * n;
    const author = n % 2 === 0;
    expect(
      await write(author ? teacher : second, { op: "propose", id, revision, text: proposal }),
    ).toBe(200);
    expect(
      await write(author ? second : teacher, {
        op: "return",
        id,
        revision: revision + 1,
        text: objection,
      }),
    ).toBe(200);
    history.push({ proposal, proposedBy: author ? "lead" : "second", objection });
  }
  expect(await write(second, { op: "propose", id, revision: 102, text: "Završno." })).toBe(200);
  expect(await write(teacher, { op: "return", id, revision: 103, text: "Previše." })).toBe(409);
  expect(await write(teacher, { op: "approve", id, revision: 103 })).toBe(200);
  expect((await read(second)).items).toMatchObject([{ history, revision: 104, final: "Završno." }]);
});
