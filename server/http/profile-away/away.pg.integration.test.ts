import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createMessagesRoutesFor } from "../messages/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createProfileAwayRoutesFor } from "./index.ts";

// POST-SRV-ODSUTNOST over the live database roles (migration 20261225330000): Ana sets an away
// period; Marko, who writes to her, sees her note once that day, however often he writes, and
// reads her as away; Ana never sees her own note; in a group the note is shown once, not once per
// writer; clearing the period ends it. Fixture tokens of institution.inc: B Marko (teacher of K2),
// D Ana and E Dora (students of K1). Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const MARKO = "00000000-0000-4000-8000-000000000102";
const ANA = "00000000-0000-4000-8000-000000000104";
const DORA = "00000000-0000-4000-8000-000000000105";
const NOTE = "Izmišljeno: na terenu do kraja tjedna,\nodgovaram nakon povratka.";

type Notice = { messageId: string; userId: string; note: string; endsAt: string };
type Page = { messages: { messageId: string; body: string }[]; awayNotices?: Notice[] };
type Conversation = { conversationId: string; awayMemberIds?: string[] };

it("the note of an away person is shown once a day, never to them, and ends when cleared", async () => {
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
        ...createProfileAwayRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const send = (actor: string, method: string, path: string, body: unknown) =>
      fetch(`${base}${path}`, { method, headers: headers(actor), body: JSON.stringify(body) });
    const get = async <T>(actor: string, path: string) => {
      const response = await fetch(`${base}${path}`, { headers: headers(actor) });
      expect(response.status).toBe(200);
      return response.json() as Promise<T>;
    };
    const start = async (actor: string, participantIds: string[], body: string, title?: string) => {
      const started = await send(actor, "POST", "/conversations", { participantIds, title, body });
      expect(started.status).toBe(201);
      return ((await started.json()) as { conversation: Conversation }).conversation.conversationId;
    };
    const write = async (actor: string, id: string, body: string) =>
      expect((await send(actor, "POST", `/conversations/${id}/messages`, { body })).status).toBe(
        201,
      );
    const notices = async (actor: string, id: string) =>
      (await get<Page>(actor, `/conversations/${id}/messages`)).awayNotices;
    const awayIn = async (actor: string, id: string) =>
      (await get<{ conversations: Conversation[] }>(actor, "/conversations")).conversations.find(
        (c) => c.conversationId === id,
      )?.awayMemberIds;
    try {
      expect(await get("D", "/profile/away")).toEqual({ away: null, active: false });
      const now = Date.now();
      const period = {
        startsAt: new Date(now - 3_600_000).toISOString(),
        endsAt: new Date(now + 7 * 86_400_000).toISOString(),
        note: NOTE,
      };
      const set = await send("D", "PUT", "/profile/away", { away: period });
      expect(set.status).toBe(200);
      expect(await set.json()).toEqual({ away: period, active: true });
      expect(await get("D", "/profile/away")).toEqual({ away: period, active: true });
      expect(await get("B", "/profile/away")).toEqual({ away: null, active: false });

      // Marko writes to Ana three times: her note is shown once, after his first message.
      const direct = await start("B", [ANA], "Izmišljeno: jesi li stigla?");
      await write("B", direct, "Izmišljeno: još jedno pitanje.");
      await write("B", direct, "Izmišljeno: i treće.");
      const page = await get<Page>("B", `/conversations/${direct}/messages`);
      const first = page.messages.find((m) => m.body === "Izmišljeno: jesi li stigla?");
      expect(page.awayNotices).toEqual([
        expect.objectContaining({
          messageId: first?.messageId,
          userId: ANA,
          note: NOTE,
          endsAt: period.endsAt,
        }),
      ]);
      expect(await awayIn("B", direct)).toEqual([ANA]);
      // Ana never sees her own note, and does not read herself as away.
      expect(await notices("D", direct)).toEqual([]);
      expect(await awayIn("D", direct)).toEqual([]);
      await write("D", direct, "Izmišljeno: javljam se s terena.");
      expect(await notices("B", direct)).toHaveLength(1);

      // A group: Marko and Dora both write; Ana's note is shown once there too.
      const group = await start("B", [ANA, DORA], "Izmišljeno: dobrodošli.", "Izmišljena grupa");
      await write("E", group, "Izmišljeno: hvala.");
      await write("B", group, "Izmišljeno: podsjetnik.");
      expect(await notices("B", group)).toHaveLength(1);
      expect(await notices("E", group)).toHaveLength(1);
      expect(await notices("D", group)).toEqual([]);
      expect(await awayIn("E", group)).toEqual([ANA]);

      // Cleared: no longer away; the notes already shown stay.
      const cleared = await send("D", "PUT", "/profile/away", { away: null });
      expect(await cleared.json()).toEqual({ away: null, active: false });
      expect(await awayIn("B", direct)).toEqual([]);
      expect(await notices("B", direct)).toHaveLength(1);

      // Only the owner's own period: a body naming someone else is refused before the database.
      const foreign = await send("B", "PUT", "/profile/away", {
        away: { ...period, userId: ANA },
      });
      expect(foreign.status).toBe(422);
      expect(await get("D", "/profile/away")).toEqual({ away: null, active: false });

      // A day the calendar does not have reaches the database (22008) and is refused, not a 503.
      const noSuchDay = await send("D", "PUT", "/profile/away", {
        away: { ...period, startsAt: "2026-02-30T00:00:00.000Z" },
      });
      expect(noSuchDay.status).toBe(422);
      expect(await get("D", "/profile/away")).toEqual({ away: null, active: false });
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
