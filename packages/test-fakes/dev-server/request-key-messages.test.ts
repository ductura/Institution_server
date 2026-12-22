// ARH-S9b on the dev fake server: a repeated announcement or message with the same requestKey writes
// nothing again and answers with what was stored; the same key with other content is 422, because
// these routes declare no 409; without a key every request writes as before.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const COURSE = `/api/v1/teacher/courses/${IDS.course}/announcements`;

const CASES = [
  {
    id: "teacher.course-announcements.post",
    as: "nastavnik",
    path: COURSE,
    body: { title: "Obavijest", body: "Prvi tekst." },
    other: { title: "Obavijest", body: "Drugi tekst." },
  },
  {
    id: "notifications.institution-announcements.post",
    as: "administrator",
    path: "/api/v1/institution/admin/announcements",
    body: { audience: "teachers", title: "Obavijest", body: "Prvi tekst." },
    other: { audience: "teachers", title: "Obavijest", body: "Drugi tekst." },
  },
  {
    id: "messages.conversations.post",
    as: "student",
    path: "/api/v1/conversations",
    body: { participantIds: [IDS.teacher], title: "Tema", body: "Prvi tekst." },
    other: { participantIds: [IDS.teacher], title: "Tema", body: "Drugi tekst." },
  },
  {
    id: "messages.conversation-messages.post",
    as: "student",
    path: "",
    body: { body: "Prvi tekst." },
    other: { body: "Drugi tekst." },
  },
  {
    id: "work.messages.post",
    as: "student",
    path: `/api/v1/works/${IDS.document}/messages`,
    body: { text: "Prvi tekst." },
    other: { text: "Drugi tekst." },
  },
] as const;

describe("the request key of announcements and messages", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other }) => {
    const state = createState();
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    let target: string = path;
    if (target === "") {
      const list = await send(state, "/api/v1/conversations", { headers });
      const [first] = (list.json as { conversations: { conversationId: string }[] }).conversations;
      target = `/api/v1/conversations/${first?.conversationId}/messages`;
    }
    const post = (content: object) =>
      send(state, target, { method: "POST", headers, body: content });
    const requestKey = randomUUID();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect([200, 201]).toContain(first.status);
    const again = await post({ ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(first.status);
    expect(again.json).toEqual(first.json);
    expect((await post({ ...other, requestKey })).status).toBe(422);
    const unkeyed = await post(body);
    expect(unkeyed.status).toBe(first.status);
    expect(unkeyed.json).not.toEqual(first.json);
  });
});
