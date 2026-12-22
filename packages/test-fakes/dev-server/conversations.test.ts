// PORUKE-SRV on the dev fake server: only a member reads and writes a conversation (anyone else
// reads 404), a second start with the same person reuses the direct conversation, every other
// member (never the author) is told, and reading marks the notifications read.
import { describe, expect, it } from "vitest";

import { DEMO_CONVERSATION_ID } from "./conversations-routes.ts";
import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const CONVERSATIONS = "/api/v1/conversations";
const NOTICES = "/api/v1/notifications/conversation-messages";

type Conversation = {
  conversationId: string;
  kind: string;
  title: string | null;
  memberIds: string[];
  unreadCount: number;
  lastMessage: { body: string } | null;
};
type Notices = {
  notifications: { id: string; readAt: string | null }[];
  nextBefore: string | null;
};

async function setUp() {
  const state = createState();
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const student2 = { ...(await signIn(state, "student-2")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  return { state, student, student2, teacher, admin };
}

describe("conversations", () => {
  it("a reset of the fake state forgets every conversation the session started", async () => {
    const { state, student } = await setUp();
    const started = await send(state, CONVERSATIONS, {
      method: "POST",
      headers: student,
      body: { participantIds: [IDS.teacher], title: "Tema", body: "Primjer." },
    });
    expect(started.status).toBe(201);
    expect((await send(state, "/__lazni/ponovno", { method: "POST" })).status).toBe(200);
    const again = { ...(await signIn(state, "student")), ...ORIGIN };
    const list = await send(state, CONVERSATIONS, { headers: again });
    const titles = (list.json as { conversations: Conversation[] }).conversations.map(
      (c) => c.title,
    );
    expect(titles).not.toContain("Tema");
    expect(titles).toEqual([null]);
  });

  it("the student reads the demo conversation, its message and its notification", async () => {
    const { state, student } = await setUp();
    const list = await send(state, CONVERSATIONS, { headers: student });
    expect(list.status).toBe(200);
    expect(contractProblems("messages.conversations.get", list)).toEqual([]);
    const [demo] = (list.json as { conversations: Conversation[] }).conversations;
    expect(demo?.unreadCount).toBe(1);
    const messages = await send(state, `${CONVERSATIONS}/${demo?.conversationId}/messages`, {
      headers: student,
    });
    expect(contractProblems("messages.conversation-messages.get", messages)).toEqual([]);
    const notices = await send(state, NOTICES, { headers: student });
    expect(contractProblems("notifications.conversation-messages.list.get", notices)).toEqual([]);
    expect((notices.json as Notices).notifications).toHaveLength(1);
  });

  it("starts a direct conversation, reuses it and a title makes a group", async () => {
    const { state, student, student2 } = await setUp();
    const start = (body: object) =>
      send(state, CONVERSATIONS, { method: "POST", headers: student, body });
    const first = await start({ participantIds: [IDS.student2], body: "Poruka." });
    expect(first.status).toBe(201);
    expect(contractProblems("messages.conversations.post", first)).toEqual([]);
    const created = (first.json as { conversation: Conversation }).conversation;
    expect(created.kind).toBe("direct");
    expect(created.unreadCount).toBe(0);

    const again = await start({ participantIds: [IDS.student2, IDS.student], body: "Još jedna." });
    expect((again.json as { conversation: Conversation }).conversation.conversationId).toBe(
      created.conversationId,
    );

    const group = await start({
      participantIds: [IDS.student2],
      title: "Grupa",
      body: "Grupna poruka.",
    });
    const grouped = (group.json as { conversation: Conversation }).conversation;
    expect(grouped.kind).toBe("group");
    expect(grouped.title).toBe("Grupa");
    expect(grouped.conversationId).not.toBe(created.conversationId);

    // The other member is told twice and the author never; the list shows the unread count.
    const notices = ((await send(state, NOTICES, { headers: student2 })).json as Notices)
      .notifications;
    expect(notices).toHaveLength(3);
    expect(
      ((await send(state, NOTICES, { headers: student })).json as Notices).notifications,
    ).toHaveLength(1);
    const list = (await send(state, CONVERSATIONS, { headers: student2 })).json as {
      conversations: Conversation[];
    };
    expect(list.conversations.map((c) => c.unreadCount).sort()).toEqual([1, 2]);
  });

  it("PAR-POR-KONTEKST-SRV: a context needs every member's relation; one direct per context", async () => {
    const { state, student } = await setUp();
    const start = (body: object) =>
      send(state, CONVERSATIONS, { method: "POST", headers: student, body });
    const course = { kind: "course", courseId: IDS.course };
    const about = await start({ participantIds: [IDS.teacher], body: "Pitanje.", context: course });
    expect(about.status).toBe(201);
    expect(contractProblems("messages.conversations.post", about)).toEqual([]);
    const created = (about.json as { conversation: Conversation & { context: unknown } })
      .conversation;
    expect(created.context).toEqual(course);
    // The demo conversation of the pair names no context: a new one, then reused for the course.
    expect(created.conversationId).not.toBe(DEMO_CONVERSATION_ID);
    const again = await start({ participantIds: [IDS.teacher], body: "Još.", context: course });
    expect((again.json as { conversation: Conversation }).conversation.conversationId).toBe(
      created.conversationId,
    );
    const plain = await start({ participantIds: [IDS.teacher], body: "Bez teme." });
    expect((plain.json as { conversation: Conversation }).conversation.conversationId).toBe(
      DEMO_CONVERSATION_ID,
    );
    // Another student is not in the course: the same 404 as an unknown account.
    const refused = await start({
      participantIds: [IDS.student2],
      body: "Pitanje.",
      context: course,
    });
    expect(refused.status).toBe(404);
    const work = state.works.find((w) => w.studentId === IDS.student)!;
    const onWork = await start({
      participantIds: [IDS.teacher],
      body: "O radu.",
      context: { kind: "work", workId: work.documentId },
    });
    expect(onWork.status).toBe(201);
    const unknownWork = await start({
      participantIds: [IDS.teacher],
      body: "O radu.",
      context: { kind: "work", workId: "nepostojeci-rad" },
    });
    expect(unknownWork.status).toBe(404);
    const list = await send(state, CONVERSATIONS, { headers: student });
    expect(contractProblems("messages.conversations.get", list)).toEqual([]);
  });

  it("a member writes and reads; reading marks the notifications read", async () => {
    const { state, student, teacher } = await setUp();
    const path = `${CONVERSATIONS}/00000000-0000-4000-8000-000000001801`;
    const write = await send(state, `${path}/messages`, {
      method: "POST",
      headers: student,
      body: { body: "Odgovor." },
    });
    expect(write.status).toBe(201);
    expect(contractProblems("messages.conversation-messages.post", write)).toEqual([]);
    expect(
      ((await send(state, NOTICES, { headers: teacher })).json as Notices).notifications,
    ).toHaveLength(1);

    const read = await send(state, `${path}/read`, { method: "POST", headers: student });
    expect(read.status).toBe(204);
    const [notice] = ((await send(state, NOTICES, { headers: student })).json as Notices)
      .notifications;
    expect(notice?.readAt).not.toBeNull();
    const list = (await send(state, CONVERSATIONS, { headers: student })).json as {
      conversations: Conversation[];
    };
    expect(list.conversations[0]?.unreadCount).toBe(0);
    expect(list.conversations[0]?.lastMessage?.body).toBe("Odgovor.");

    // A notification is also marked read with notifications.read.post.
    const one = ((await send(state, NOTICES, { headers: teacher })).json as Notices)
      .notifications[0];
    expect(
      (
        await send(state, `/api/v1/notifications/${one?.id}/read`, {
          method: "POST",
          headers: teacher,
        })
      ).status,
    ).toBe(204);
    expect(
      ((await send(state, NOTICES, { headers: teacher })).json as Notices).notifications[0]?.readAt,
    ).not.toBeNull();
  });

  it("anyone who is not a member reads 404, an unknown account 404, an empty text 422", async () => {
    const { state, student, student2, admin } = await setUp();
    const demo = `${CONVERSATIONS}/00000000-0000-4000-8000-000000001801`;
    expect((await send(state, CONVERSATIONS)).status).toBe(401);
    for (const headers of [student2, admin]) {
      expect((await send(state, `${demo}/messages`, { headers })).status).toBe(404);
      expect(
        (await send(state, `${demo}/messages`, { method: "POST", headers, body: { body: "x" } }))
          .status,
      ).toBe(404);
      expect((await send(state, `${demo}/read`, { method: "POST", headers })).status).toBe(404);
    }
    expect(
      (await send(state, `${CONVERSATIONS}/neispravno/messages`, { headers: student })).status,
    ).toBe(404);
    const stranger = await send(state, CONVERSATIONS, {
      method: "POST",
      headers: student,
      body: { participantIds: ["00000000-0000-4000-8000-00000000ffff"], body: "x" },
    });
    expect(stranger.status).toBe(404);
    const self = await send(state, CONVERSATIONS, {
      method: "POST",
      headers: student,
      body: { participantIds: [IDS.student], body: "x" },
    });
    expect(self.status).toBe(422);
    const empty = await send(state, `${demo}/messages`, {
      method: "POST",
      headers: student,
      body: { body: "" },
    });
    expect(empty.status).toBe(422);
    const foreignCursor = await send(
      state,
      `${CONVERSATIONS}?before=00000000-0000-4000-8000-00000000ffff`,
      {
        headers: student,
      },
    );
    expect(foreignCursor.status).toBe(404);
  });

  it("pages of 50 with a cursor and 20 messages a minute", async () => {
    const { state, student, student2, teacher } = await setUp();
    const start = await send(state, CONVERSATIONS, {
      method: "POST",
      headers: teacher,
      body: { participantIds: [IDS.student, IDS.student2], body: "Prva poruka." },
    });
    const path = `${CONVERSATIONS}/${(start.json as { conversation: Conversation }).conversation.conversationId}/messages`;
    const write = (headers: Record<string, string>, text: string) =>
      send(state, path, { method: "POST", headers, body: { body: text } });
    // The start was the teacher's first message: 19 more fit in the minute, the next is 429.
    for (let i = 0; i < 19; i += 1) expect((await write(teacher, `Poruka ${i}`)).status).toBe(201);
    const limited = await write(teacher, "x");
    expect(limited.status).toBe(429);
    expect(
      contractProblems("messages.conversation-messages.post", limited, "too_many_attempts"),
    ).toEqual([]);
    for (let i = 0; i < 20; i += 1) expect((await write(student, `Odgovor ${i}`)).status).toBe(201);
    for (let i = 0; i < 11; i += 1)
      expect((await write(student2, `Odgovor ${i}`)).status).toBe(201);

    type Page = { messages: unknown[]; nextBefore: string | null };
    const first = (await send(state, path, { headers: student })).json as Page;
    expect(first.messages).toHaveLength(50);
    expect(first.nextBefore).not.toBeNull();
    const next = (await send(state, `${path}?before=${first.nextBefore}`, { headers: student }))
      .json as Page;
    expect(next.messages).toHaveLength(1);
    expect(next.nextBefore).toBeNull();
  });

  it("POST-SRV-PORUKE-UTISAJ: a muted member is not told, an archive is the member's own", async () => {
    const { state, student, teacher, admin } = await setUp();
    // The demo conversation of the student and the teacher.
    const base = `${CONVERSATIONS}/00000000-0000-4000-8000-000000001801`;
    const mute = (headers: Record<string, string>, duration: string | null) =>
      send(state, `${base}/mute`, { method: "POST", headers, body: { duration } });
    const archive = (headers: Record<string, string>, archived: boolean) =>
      send(state, `${base}/archive`, { method: "POST", headers, body: { archived } });
    const told = async () =>
      ((await send(state, NOTICES, { headers: student })).json as Notices).notifications.length;
    const write = (text: string) =>
      send(state, `${base}/messages`, { method: "POST", headers: teacher, body: { body: text } });

    const muted = await mute(student, "always");
    expect(muted.status).toBe(200);
    expect(contractProblems("messages.mute.post", muted)).toEqual([]);
    expect(muted.json).toMatchObject({ muted: true, mutedUntil: null, archived: false });
    const before = await told();
    expect((await write("Utišano.")).status).toBe(201);
    expect(await told()).toBe(before);
    const list = (await send(state, CONVERSATIONS, { headers: student })).json as {
      conversations: (Conversation & { muted: boolean })[];
    };
    expect(list.conversations[0]).toMatchObject({ muted: true, unreadCount: 2 });

    const unmuted = await mute(student, null);
    expect(unmuted.json).toMatchObject({ muted: false, mutedUntil: null });
    expect((await write("Opet čujno.")).status).toBe(201);
    expect(await told()).toBe(before + 1);
    const eight = await mute(student, "eight_hours");
    expect((eight.json as { mutedUntil: string | null }).mutedUntil).not.toBeNull();

    const archived = await archive(student, true);
    expect(contractProblems("messages.archive.post", archived)).toEqual([]);
    expect(archived.json).toMatchObject({ muted: true, archived: true });
    const teachers = (await send(state, CONVERSATIONS, { headers: teacher })).json as {
      conversations: (Conversation & { archived: boolean; muted: boolean })[];
    };
    expect(teachers.conversations[0]).toMatchObject({ archived: false, muted: false });
    expect((await archive(student, false)).json).toMatchObject({ archived: false });

    // A non-member and an unknown id: the same 404.
    expect((await mute(admin, "week")).status).toBe(404);
    expect((await archive(admin, true)).status).toBe(404);
    const unknown = await send(
      state,
      `${CONVERSATIONS}/00000000-0000-4000-8000-00000000ffff/mute`,
      {
        method: "POST",
        headers: student,
        body: { duration: "week" },
      },
    );
    expect(unknown.status).toBe(404);
  });
});
