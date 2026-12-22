import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createNotificationsRoutesFor } from "../notifications/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createMessagesRoutesFor } from "./index.ts";

// PORUKE-SRV over the live database roles (migration 20261223330000): conversations between the users
// of one institution, whatever their roles. Only a member reads or writes; every other member is
// told, never the author; no conversation crosses an institution. Fixture tokens of
// institution.inc: A Vesna (teacher of K1), B Marko (teacher of K2), C Iva (administrator), D Ana and
// E Dora (students of K1), I Petra and J Tomo (fak-b). Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "00000000-0000-4000-8000-000000000101";
const MARKO = "00000000-0000-4000-8000-000000000102";
const ANA = "00000000-0000-4000-8000-000000000104";
const DORA = "00000000-0000-4000-8000-000000000105";
const PETRA = "00000000-0000-4000-8000-000000000109";

type Message = { messageId: string; conversationId: string; senderId: string; body: string };
type Conversation = {
  conversationId: string;
  kind: string;
  title: string | null;
  memberIds: string[];
  lastMessage: Message | null;
  unreadCount: number;
};

it("a conversation is read and written by its members only, and tells the others", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    // The institution chooses allow_from = institution: Marko and Ana share no course, and the
    // default (courses_and_mentors) is tested in allow-from.pg.integration.test.ts.
    await db.exec(`INSERT INTO settings.value (level, institution_id, key, value)
      VALUES ('institution', pg_temp.id('fak_a'), 'messages.allow_from', '"institution"')`);
    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<R>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<R>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const withActor: WithActor = (token, run) => {
      const next = queue.then(() => withOneActor(token, run));
      queue = next.catch(() => undefined);
      return next;
    };
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createMessagesRoutesFor({ withActor }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const post = (actor: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: headers(actor),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const get = (actor: string, path: string) =>
      fetch(`${base}${path}`, { headers: headers(actor) });
    const conversations = async (actor: string) => {
      const response = await get(actor, "/conversations");
      expect(response.status).toBe(200);
      return ((await response.json()) as { conversations: Conversation[] }).conversations;
    };
    const notices = async (actor: string) => {
      const response = await get(actor, "/notifications/conversation-messages");
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          notifications: {
            kind: string;
            conversationId: string;
            messageId: string;
            readAt: string | null;
          }[];
        }
      ).notifications;
    };
    try {
      // 1. Ana (a student) writes to Marko (a teacher of another course): a direct conversation.
      const started = await post("D", "/conversations", {
        participantIds: [MARKO],
        body: "Izmišljeno: mogu li doći na konzultacije?",
      });
      expect(started.status).toBe(201);
      const first = (await started.json()) as { conversation: Conversation; message: Message };
      expect(first.conversation).toMatchObject({
        kind: "direct",
        title: null,
        memberIds: [MARKO, ANA].sort(),
        unreadCount: 0,
      });
      expect(first.message).toMatchObject({
        senderId: ANA,
        body: "Izmišljeno: mogu li doći na konzultacije?",
      });
      const c1 = first.conversation.conversationId;

      // 2. Marko is told (identifiers only) and sees one unread; Ana is not told.
      const markoNotices = await notices("B");
      expect(markoNotices).toEqual([
        expect.objectContaining({
          kind: "conversation_message",
          conversationId: c1,
          messageId: first.message.messageId,
          readAt: null,
        }),
      ]);
      expect(await notices("D")).toEqual([]);
      expect((await conversations("B"))[0]).toMatchObject({ conversationId: c1, unreadCount: 1 });
      // The general inbox leaves the new kind out and still answers.
      const inbox = await get("B", "/notifications");
      expect(inbox.status).toBe(200);
      expect(((await inbox.json()) as { notifications: { kind: string }[] }).notifications).toEqual(
        [],
      );

      // 3. Marko answers; starting the same pair again from his side takes the same conversation.
      const again = await post("B", "/conversations", {
        participantIds: [ANA],
        body: "Izmišljeno: može.",
      });
      expect(again.status).toBe(201);
      expect(
        ((await again.json()) as { conversation: Conversation }).conversation.conversationId,
      ).toBe(c1);
      const page = await get("D", `/conversations/${c1}/messages`);
      expect(page.status).toBe(200);
      expect(((await page.json()) as { messages: Message[] }).messages.map((m) => m.body)).toEqual([
        "Izmišljeno: može.",
        "Izmišljeno: mogu li doći na konzultacije?",
      ]);

      // 4. Marking read: the unread count and the notices follow; a retry is 204 again.
      expect((await post("D", `/conversations/${c1}/read`)).status).toBe(204);
      expect((await post("D", `/conversations/${c1}/read`)).status).toBe(204);
      expect((await conversations("D"))[0]).toMatchObject({ conversationId: c1, unreadCount: 0 });
      expect((await notices("D")).every((n) => n.readAt !== null)).toBe(true);

      // 5. A non-member reads, writes and marks the same 404 as an unknown id: another student,
      // the administrator and a teacher of another institution.
      for (const actor of ["E", "C", "I"]) {
        expect((await get(actor, `/conversations/${c1}/messages`)).status).toBe(404);
        expect((await post(actor, `/conversations/${c1}/messages`, { body: "Upad." })).status).toBe(
          404,
        );
        expect((await post(actor, `/conversations/${c1}/read`)).status).toBe(404);
        expect(await conversations(actor)).toEqual([]);
      }
      expect(
        (await get("D", "/conversations/00000000-0000-4000-8000-0000003510ff/messages")).status,
      ).toBe(404);
      expect((await get("D", "/conversations/not-an-id/messages")).status).toBe(404);

      // 6. No conversation crosses an institution: Petra (fak-b) is the same as nobody.
      const across = await post("D", "/conversations", { participantIds: [PETRA], body: "Preko." });
      expect(across.status).toBe(404);
      const acrossBack = await post("I", "/conversations", {
        participantIds: [ANA],
        body: "Preko.",
      });
      expect(acrossBack.status).toBe(404);

      // 7. A group of a teacher with two students: every other member is told, never the author.
      const group = await post("A", "/conversations", {
        participantIds: [ANA, DORA],
        title: "Seminar K1",
        body: "Izmišljeno: dobrodošli.",
      });
      expect(group.status).toBe(201);
      const g = ((await group.json()) as { conversation: Conversation }).conversation;
      expect(g).toMatchObject({
        kind: "group",
        title: "Seminar K1",
        memberIds: [VESNA, ANA, DORA].sort(),
      });
      const written = await post("E", `/conversations/${g.conversationId}/messages`, {
        body: "Izmišljeno: hvala.",
      });
      expect(written.status).toBe(201);
      const message = ((await written.json()) as { message: Message }).message;
      expect(message).toMatchObject({ conversationId: g.conversationId, senderId: DORA });
      for (const actor of ["A", "D"]) {
        expect((await notices(actor)).map((n) => n.messageId)).toContain(message.messageId);
      }
      expect((await notices("E")).map((n) => n.messageId)).not.toContain(message.messageId);
      expect((await get("B", `/conversations/${g.conversationId}/messages`)).status).toBe(404);

      // 8. Refused input and a cross-site read.
      expect((await post("D", `/conversations/${c1}/messages`, { body: "" })).status).toBe(422);
      expect(
        (await post("D", `/conversations/${c1}/messages`, { body: "x".repeat(4001) })).status,
      ).toBe(422);
      expect((await post("D", `/conversations/${c1}/messages`, { body: "Skriveno​" })).status).toBe(
        422,
      );
      expect(
        (await post("D", "/conversations", { participantIds: [ANA], body: "Sam." })).status,
      ).toBe(422);
      expect((await get("D", "/conversations?before=nope")).status).toBe(422);
      const crossSite = await fetch(`${base}/conversations`, {
        headers: { ...headers("D"), "sec-fetch-site": "cross-site" },
      });
      expect(crossSite.status).toBe(403);

      // 9. The bound per sender: 20 messages a minute, then 429.
      for (let n = 2; n <= 20; n += 1) {
        const ok = await post("E", `/conversations/${g.conversationId}/messages`, {
          body: `Izmišljeno ${n}`,
        });
        expect(ok.status, `message ${n}`).toBe(201);
      }
      const over = await post("E", `/conversations/${g.conversationId}/messages`, {
        body: "Izmišljeno 21",
      });
      expect(over.status).toBe(429);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
