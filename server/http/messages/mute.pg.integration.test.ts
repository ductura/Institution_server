import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createNotificationsRoutesFor } from "../notifications/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createMessagesRoutesFor } from "./index.ts";

// POST-SRV-PORUKE-UTISAJ over the live database roles (migration 20261225290000): a member mutes a
// conversation and is then not told of a new message, though the message stays and is unread;
// unmuting tells again; an archive is the member's own; a non-member and an unknown id read the
// same 404. Fixture tokens of institution.inc: B Marko (teacher of K2), D Ana and E Dora (students
// of K1). Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const MARKO = "00000000-0000-4000-8000-000000000102";

type Conversation = {
  conversationId: string;
  unreadCount: number;
  muted?: boolean;
  mutedUntil?: string | null;
  archived?: boolean;
};

it("a muted conversation makes no notification; its messages stay", async () => {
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
    const post = (actor: string, path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    const get = async (actor: string, path: string) => {
      const response = await fetch(`${base}${path}`, { headers: headers(actor) });
      expect(response.status).toBe(200);
      return response.json() as Promise<unknown>;
    };
    const conversation = async (actor: string, id: string) =>
      (
        (await get(actor, "/conversations")) as { conversations: Conversation[] }
      ).conversations.find((c) => c.conversationId === id);
    const told = async (actor: string) =>
      ((await get(actor, "/notifications/conversation-messages")) as { notifications: unknown[] })
        .notifications.length;
    try {
      // Ana writes to Marko: he is told once.
      const started = await post("D", "/conversations", {
        participantIds: [MARKO],
        body: "Izmišljeno: prvo pitanje.",
      });
      expect(started.status).toBe(201);
      const id = ((await started.json()) as { conversation: Conversation }).conversation
        .conversationId;
      expect(await told("B")).toBe(1);
      expect(await conversation("B", id)).toMatchObject({
        muted: false,
        mutedUntil: null,
        archived: false,
      });

      // Marko mutes it for eight hours: Ana's next message makes no notification for him.
      const muted = await post("B", `/conversations/${id}/mute`, { duration: "eight_hours" });
      expect(muted.status).toBe(200);
      const state = (await muted.json()) as { muted: boolean; mutedUntil: string | null };
      expect(state.muted).toBe(true);
      expect(Date.parse(state.mutedUntil ?? "") - Date.now()).toBeGreaterThan(7.9 * 3_600_000);
      expect(
        (await post("D", `/conversations/${id}/messages`, { body: "Izmišljeno: tiho." })).status,
      ).toBe(201);
      expect(await told("B")).toBe(1);
      expect(await conversation("B", id)).toMatchObject({ muted: true, unreadCount: 2 });
      const messages = (await get("B", `/conversations/${id}/messages`)) as {
        messages: { body: string }[];
      };
      expect(messages.messages.map((m) => m.body)).toEqual([
        "Izmišljeno: tiho.",
        "Izmišljeno: prvo pitanje.",
      ]);
      // Ana, who did not mute it, is still told of Marko's answer.
      expect(
        (await post("B", `/conversations/${id}/messages`, { body: "Izmišljeno: odgovor." })).status,
      ).toBe(201);
      expect(await told("D")).toBe(1);

      // Always, then unmuted: told again.
      expect(
        await (await post("B", `/conversations/${id}/mute`, { duration: "always" })).json(),
      ).toEqual({ conversationId: id, muted: true, mutedUntil: null, archived: false });
      const unmuted = await post("B", `/conversations/${id}/mute`, { duration: null });
      expect(await unmuted.json()).toEqual({
        conversationId: id,
        muted: false,
        mutedUntil: null,
        archived: false,
      });
      expect(
        (await post("D", `/conversations/${id}/messages`, { body: "Izmišljeno: opet." })).status,
      ).toBe(201);
      expect(await told("B")).toBe(2);

      // Ana archives it for herself; Marko's state and reading do not change.
      const archived = await post("D", `/conversations/${id}/archive`, { archived: true });
      expect(await archived.json()).toEqual({
        conversationId: id,
        muted: false,
        mutedUntil: null,
        archived: true,
      });
      expect(await conversation("D", id)).toMatchObject({ archived: true });
      expect(await conversation("B", id)).toMatchObject({ archived: false });
      expect(
        ((await get("B", `/conversations/${id}/messages`)) as { messages: unknown[] }).messages,
      ).toHaveLength(4);

      // A non-member and an unknown id: the same 404, nothing written.
      const foreign = await post("E", `/conversations/${id}/mute`, { duration: "week" });
      const unknown = await post("D", `/conversations/00000000-0000-4000-8000-0000004030ff/mute`, {
        duration: "week",
      });
      expect([foreign.status, unknown.status]).toEqual([404, 404]);
      const [a, b] = (await Promise.all([foreign.json(), unknown.json()])) as {
        code: string;
        messageKey: string;
      }[];
      expect([a?.code, a?.messageKey]).toEqual([b?.code, b?.messageKey]);
      expect((await post("E", `/conversations/${id}/archive`, { archived: true })).status).toBe(
        404,
      );
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
