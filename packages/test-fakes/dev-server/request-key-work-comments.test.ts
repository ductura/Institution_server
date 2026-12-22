// ARH-S9b on the dev fake server: a repeated comment, reply, suggestion, revision request, voice
// comment or revision plan with the same requestKey writes nothing again and answers with what was
// stored; the same key with other content is 409 where the route declares it, else 422; without a
// key every request writes as before.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/works/${IDS.document}`;
const NODE_ID = "0a000000-0000-4000-8000-000000000001";
const ANCHOR = {
  nodeId: NODE_ID,
  quote: "Poglavlje",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 9,
};
const COMMENT = { anchor: ANCHOR, body: "Komentar.", documentId: IDS.document, revision: 1 };
const PLACED = {
  body: "Komentar odlomka.",
  documentId: IDS.document,
  place: { type: "node", nodeId: NODE_ID, quote: "Poglavlje." },
  revision: 1,
};
const SUGGESTION = { anchor: ANCHOR, documentId: IDS.document, text: "Primjer" };
const REQUEST = {
  anchor: ANCHOR,
  documentId: IDS.document,
  instruction: "Uputa.",
  requestedRevision: 1,
};
const VOICE = {
  anchor: ANCHOR,
  mediaType: "audio/webm",
  durationMs: 45_000,
  audioBase64: Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.alloc(16, 0xab),
  ]).toString("base64"),
};
const PLAN = { revision: 1, items: [{ text: "Dopunite uvod primjerom." }] };
const MARKED = {
  revision: 1,
  items: [{ text: "Navedite izvor.", label: "sources", priority: "required" }],
};

const CASES = [
  {
    id: "collaboration.comments.post",
    path: "/api/v1/comments/create",
    body: COMMENT,
    other: { ...COMMENT, body: "Drugi komentar." },
    statuses: [200, 409],
  },
  {
    id: "collaboration.placed-comment.post",
    path: "/api/v1/placed-comments",
    body: PLACED,
    other: { ...PLACED, body: "Drugi komentar." },
    statuses: [200, 409],
  },
  {
    id: "collaboration.suggestions.post",
    path: "/api/v1/suggestions",
    body: SUGGESTION,
    other: { ...SUGGESTION, text: "Drugi primjer" },
    statuses: [200, 409],
  },
  {
    id: "collaboration.revision-requests.post",
    path: "/api/v1/revision-requests/create",
    body: REQUEST,
    other: { ...REQUEST, instruction: "Druga uputa." },
    statuses: [200, 409],
  },
  {
    id: "work.voice-comments.post",
    path: `${WORK}/voice-comments`,
    body: VOICE,
    other: { ...VOICE, durationMs: 46_000 },
    statuses: [201, 422],
  },
  {
    id: "work.revision-plans.post",
    path: `${WORK}/revision-plans`,
    body: PLAN,
    other: { ...PLAN, items: [{ text: "Dopunite zaključak." }] },
    statuses: [201, 422],
  },
  {
    id: "work.marked-revision-plans.post",
    path: `${WORK}/marked-revision-plans`,
    body: MARKED,
    other: { ...MARKED, items: [{ ...MARKED.items[0]!, priority: "recommended" }] },
    statuses: [201, 422],
  },
] as const;

async function start() {
  const state = createState();
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.revision = 1;
  const paragraph = {
    children: [{ marks: [], text: "Poglavlje.", type: "text" }],
    id: NODE_ID,
    type: "paragraph",
  };
  work.live = {
    json: JSON.stringify({ nodes: [paragraph], schemaVersion: 1 }),
    token: randomUUID(),
  };
  const poster = async (as: "student" | "nastavnik") => {
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    return (path: string, body: object) => send(state, path, { method: "POST", headers, body });
  };
  return { teacher: await poster("nastavnik"), student: await poster("student") };
}

describe("the request key of comments, suggestions, requests and plans", () => {
  it.each(CASES)("$id", async ({ id, path, body, other, statuses: [written, refused] }) => {
    const { teacher } = await start();
    const requestKey = randomUUID();

    const first = await teacher(path, { ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect(first.status).toBe(written);
    const again = await teacher(path, { ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(written);
    expect(again.json).toEqual(first.json);
    expect((await teacher(path, { ...other, requestKey })).status).toBe(refused);
    const unkeyed = await teacher(path, body);
    expect(unkeyed.status).toBe(written);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it("writes a repeated reply once and answers it also after the thread was resolved", async () => {
    const { teacher, student } = await start();
    const threadId = ((await teacher("/api/v1/comments/create", COMMENT)).json as { id: string })
      .id;
    const reply = { body: "Odgovor.", threadId, requestKey: randomUUID() };
    const first = await student("/api/v1/comments/reply", reply);
    expect(first.status).toBe(200);
    const resolved = await teacher("/api/v1/comments/resolve", { threadId });
    expect(resolved.status).toBe(204);
    expect((await student("/api/v1/comments/reply", reply)).json).toEqual(first.json);
    const other = await student("/api/v1/comments/reply", { ...reply, body: "Drugo." });
    expect(other.status).toBe(409);
    const after = await teacher("/api/v1/comments/list", { documentId: IDS.document });
    expect((after.json as { comments: unknown[] }).comments).toHaveLength(2);
  });
});
