// OC-40 on the dev fake server: the student resolves a teacher's comment only after a change of
// the marked text or with a reply, and never reopens; the teacher does both. Invented texts only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const NODE = "0a000000-0000-4000-8000-000000000001";
const anchor = (quote: string) => ({
  nodeId: NODE,
  quote,
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: quote.length,
});
const textOf = (text: string) =>
  JSON.stringify({
    nodes: [{ children: [{ marks: [], text, type: "text" }], id: NODE, type: "paragraph" }],
    schemaVersion: 1,
  });

async function setUp() {
  const state = createState();
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.revision = 1;
  work.submittedDocument = null;
  const write = (text: string) => {
    work.live = { json: textOf(text), token: "0a000000-0000-4000-8000-0000000000aa" };
  };
  write("Prvi odlomak.");
  const [teacher, student] = [await signIn(state, "nastavnik"), await signIn(state, "student")];
  const act = (action: string, headers: Record<string, string>, body: Record<string, unknown>) =>
    send(state, `/api/v1/comments/${action}`, { headers: { ...headers, ...ORIGIN }, body });
  const open = async (place: ReturnType<typeof anchor> | null, headers = teacher) => {
    const answer = await act("create", headers, {
      anchor: place,
      body: "Dopunite.",
      documentId: IDS.document,
      revision: 1,
    });
    expect(answer.status).toBe(200);
    const { id } = answer.json as { id: string };
    return state.comments.find((c) => c.id === id || c.threadId === id)!.threadId;
  };
  const status = async (
    action: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
  ) => (await act(action, headers, body)).status;
  return { state, work, write, teacher, student, open, status };
}

describe("dev fake server: the student resolves a comment", () => {
  it("asks for an explanation while the marked text stands, and takes a reply as one", async () => {
    const { teacher, student, open, status } = await setUp();
    const threadId = await open(anchor("Prvi"));
    expect(await status("resolve", student, { threadId })).toBe(422);
    expect(await status("reply", student, { threadId, body: "Ostavljam zbog citata." })).toBe(200);
    expect(await status("resolve", student, { threadId })).toBe(204);
    expect(await status("resolve", student, { threadId })).toBe(409);
    // Reopened by the teacher: the old explanation does not count again.
    expect(await status("reopen", student, { threadId })).toBe(403);
    expect(await status("reopen", teacher, { threadId })).toBe(204);
    expect(await status("resolve", student, { threadId })).toBe(422);
    expect(await status("resolve", teacher, { threadId })).toBe(204);
  });

  it("takes a changed text without an explanation, once every place changed", async () => {
    const { state, write, student, open, status } = await setUp();
    const threadId = await open(anchor("Prvi"));
    state.threadPlaces.set(threadId, [anchor("odlomak")]);
    write("Novi odlomak.");
    expect(await status("resolve", student, { threadId })).toBe(422);
    write("Nova rečenica.");
    expect(await status("resolve", student, { threadId })).toBe(204);
  });

  it("compares with the submitted text, and needs a word for a comment on the whole work", async () => {
    const { work, write, student, open, status } = await setUp();
    const threadId = await open(anchor("Prvi"));
    work.submittedDocument = Buffer.from(textOf("Prvi odlomak.")).toString("base64");
    write("Drugo.");
    expect(await status("resolve", student, { threadId })).toBe(422);
    expect(await status("resolve", student, { threadId: await open(null) })).toBe(422);
    expect(await status("resolve", student, { threadId: await open(null, student) })).toBe(204);
  });
});
