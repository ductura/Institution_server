import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createDatabases, createLayers, startServer } from "./index.ts";
import { createNotificationsArchiveRoutesFor } from "./notifications-archive.ts";
import { createNotificationsRoutesFor } from "./notifications/index.ts";

// SRV-OBAV-ARHIVA over the live database roles: the recipient archives, snoozes and restores their
// own notification and the inbox gives the state; anybody else gets the same 404 and changes
// nothing; the muted kinds are the account's own; every change is in the audit trail. Fixture
// tokens of institution.inc: A Vesna (teacher of K1), D Ana and E Dora (students of K1), J Tomo
// (fak-b). Every person and text is invented.
const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";

it("keeps the archive, the snooze and the muted kinds per account, for the account only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
       SELECT u.institution_id, u.id, 'comment_posted', 'comment_posted:' || t.id, t.id
         FROM person u, (SELECT gen_random_uuid() AS id FROM generate_series(1, 2)) t
        WHERE u.name = 'ana'
       RETURNING id`,
    );
    const [first, second] = rows.map((row) => row.id) as [string, string];

    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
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
    const token = (actor: string) => actor.repeat(43);

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createNotificationsRoutesFor({ withActor }),
        ...createNotificationsArchiveRoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/notifications`;
      const headers = (actor: string) => ({
        cookie: `__Host-ductus_session=${token(actor)}`,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      });
      const post = async (actor: string, path: string, body?: unknown) =>
        (
          await fetch(base + path, {
            method: "POST",
            headers: headers(actor),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          })
        ).status;
      type Item = { id: string; archivedAt: string | null; snoozedUntil: string | null };
      const inbox = async (actor: string) => {
        const response = await fetch(base, { headers: { cookie: headers(actor).cookie } });
        expect(response.status).toBe(200);
        const body = (await response.json()) as { notifications: Item[] };
        return new Map(body.notifications.map((n) => [n.id, n]));
      };
      const trail = async () =>
        (
          await db.query<{ action: string; actor: string }>(
            `SELECT e.action, p.name AS actor FROM audit.notification_state_event e
               JOIN person p ON p.id = e.actor_id ORDER BY e.occurred_at, e.action`,
          )
        ).rows.map((row) => `${row.actor} ${row.action}`);

      // Nothing yet: the inbox gives both, neither archived nor snoozed.
      const fresh = await inbox("D");
      expect(fresh.get(first)).toMatchObject({ archivedAt: null, snoozedUntil: null });
      expect(fresh.get(second)).toMatchObject({ archivedAt: null, snoozedUntil: null });

      // Somebody else, in the institution or not, gets 404 and changes nothing.
      for (const actor of ["E", "A", "J"]) {
        expect(await post(actor, `/${first}/archive`)).toBe(404);
        expect(await post(actor, `/${first}/restore`)).toBe(404);
        const until = new Date(Date.now() + 3_600_000).toISOString();
        expect(await post(actor, `/${first}/snooze`, { until })).toBe(404);
      }
      expect(await trail()).toEqual([]);

      // A notice of an opened mentorship is refused even for its recipient: its own list gives no
      // archive or snooze, so a saved state could never be read back (codex review of #1255).
      const mentorship = await db.query<{ id: string }>(
        `INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
         SELECT u.institution_id, u.id, 'mentorship_opened', 'mentorship_opened:' || t.id, t.id
           FROM person u, (SELECT gen_random_uuid() AS id) t
          WHERE u.name = 'ana'
         RETURNING id`,
      );
      const opened = mentorship.rows[0]?.id as string;
      expect(await post("D", `/${opened}/archive`)).toBe(404);
      expect(
        await post("D", `/${opened}/snooze`, {
          until: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      ).toBe(404);
      expect(await post("D", `/${opened}/restore`)).toBe(404);
      const untouched = await db.query<{ archived: boolean; snoozed: boolean }>(
        `SELECT archived_at IS NOT NULL AS archived, snoozed_until IS NOT NULL AS snoozed
           FROM institution.notification WHERE id = $1`,
        [opened],
      );
      expect(untouched.rows).toEqual([{ archived: false, snoozed: false }]);
      expect(await trail()).toEqual([]);

      // The recipient archives one and snoozes the other; a repeat writes nothing.
      expect(await post("D", `/${first}/archive`)).toBe(204);
      expect(await post("D", `/${first}/archive`)).toBe(204);
      const until = new Date(Date.now() + 3_600_000);
      expect(await post("D", `/${second}/snooze`, { until: until.toISOString() })).toBe(204);
      const kept = await inbox("D");
      expect(kept.get(first)?.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
      expect(kept.get(first)?.snoozedUntil).toBeNull();
      expect(kept.get(second)).toMatchObject({
        archivedAt: null,
        snoozedUntil: until.toISOString(),
      });
      expect(await trail()).toEqual(["ana archive", "ana snooze"]);

      // A time in the past or more than 30 days ahead is 422 and writes nothing.
      expect(await post("D", `/${second}/snooze`, { until: "2020-01-01T00:00:00Z" })).toBe(422);
      const far = new Date(Date.now() + 31 * 86_400_000).toISOString();
      expect(await post("D", `/${second}/snooze`, { until: far })).toBe(422);

      // Restore takes both back into the inbox.
      expect(await post("D", `/${first}/restore`)).toBe(204);
      expect(await post("D", `/${second}/restore`)).toBe(204);
      const back = await inbox("D");
      expect(back.get(first)).toMatchObject({ archivedAt: null, snoozedUntil: null });
      expect(back.get(second)).toMatchObject({ archivedAt: null, snoozedUntil: null });
      expect(await trail()).toEqual(["ana archive", "ana snooze", "ana restore", "ana restore"]);

      // Muted kinds are the account's own: Ana's set is not Dora's.
      const put = async (actor: string, kinds: string[]) => {
        const response = await fetch(`${base}/muted-kinds`, {
          method: "PUT",
          headers: headers(actor),
          body: JSON.stringify({ kinds }),
        });
        return { status: response.status, body: await response.json() };
      };
      const muted = async (actor: string) =>
        (await fetch(`${base}/muted-kinds`, { headers: { cookie: headers(actor).cookie } })).json();
      expect(await put("D", ["questionnaire_opened", "deadline_reminder"])).toEqual({
        status: 200,
        body: { kinds: ["deadline_reminder", "questionnaire_opened"] },
      });
      expect(await muted("D")).toEqual({ kinds: ["deadline_reminder", "questionnaire_opened"] });
      expect(await muted("E")).toEqual({ kinds: [] });
      expect((await put("D", ["email_digest"])).status).toBe(422);
      expect(await muted("D")).toEqual({ kinds: ["deadline_reminder", "questionnaire_opened"] });
      expect((await trail()).at(-1)).toBe("ana mute");
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
