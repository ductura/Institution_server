import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsArchiveRoutesFor,
  startServer,
} from "../index.ts";

import { createMentorshipConsultationRoutesFor } from "./index.ts";

// SRV-OBAV-ARHIVA-MENTOR over the live database roles: a real (invented) mentorship.open.post, then
// the student's mentorship list gives the notice with archivedAt and snoozedUntil null; the
// student archives, snoozes and restores it and a second session of the same account reads the
// same state; the mentor, an administrator, another student and another institution get the same
// 404 and change nothing. Fixture tokens of institution.inc: A Vesna (teacher of K1), C Iva
// (administrator of fak-a), D Ana and E Dora (students of K1), J Tomo (fak-b); W is a second
// session of Dora's, made here. Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";

it("archives, snoozes and restores the notice of an opened mentorship for its student only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    for (const fixture of ["institution.inc", "mentorship.inc"]) {
      await db.exec(readFileSync(new URL(fixture, FIXTURES), "utf8"));
    }
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljena')`);
    // A second session of Dora's account (another device).
    await db.exec(`INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
      SELECT sha256(convert_to(repeat('W', 43), 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
        FROM person p WHERE p.name = 'dora'`);
    const dora = (await db.query<{ id: string }>("SELECT pg_temp.id('dora')::text AS id")).rows[0]!
      .id;

    // One connection: calls, the routes' fire-and-forget activity write included, run one at a time.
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

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createMentorshipConsultationRoutesFor({ withActor }),
        ...createNotificationsArchiveRoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const headers = (actor: string) => ({
        cookie: `__Host-ductus_session=${actor.repeat(43)}`,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      });
      const post = async (actor: string, path: string, body?: unknown) => {
        const response = await fetch(base + path, {
          method: "POST",
          headers: headers(actor),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        // The request id differs per request; the rest of the answer is compared.
        const text = (await response.text()).replace(/"requestId":"[^"]*"/u, '"requestId":"-"');
        return { status: response.status, text };
      };
      type Item = {
        id: string;
        targetId: string;
        readAt: string | null;
        archivedAt?: string | null;
        snoozedUntil?: string | null;
      };
      const list = async (actor: string) => {
        const response = await fetch(`${base}/notifications/mentorship-opened`, {
          headers: { cookie: headers(actor).cookie },
        });
        expect(response.status).toBe(200);
        return ((await response.json()) as { notifications: Item[] }).notifications;
      };
      const trail = async () =>
        (
          await db.query<{ action: string; actor: string }>(
            `SELECT e.action, p.name AS actor FROM audit.notification_state_event e
               JOIN person p ON p.id = e.actor_id ORDER BY e.occurred_at, e.id`,
          )
        ).rows.map((row) => `${row.actor} ${row.action}`);
      const stored = async (id: string) =>
        (
          await db.query<{ archived: boolean; snoozed: boolean }>(
            `SELECT archived_at IS NOT NULL AS archived, snoozed_until IS NOT NULL AS snoozed
               FROM institution.notification WHERE id = $1`,
            [id],
          )
        ).rows[0];

      // Vesna opens a mentorship for Dora: the notice is in Dora's list, neither archived nor snoozed.
      const opened = await post("A", "/mentorships", {
        studentId: dora,
        workType: "master_thesis",
        topic: "Izmišljena tema o pčelama",
      });
      expect(opened.status).toBe(201);
      const mentorshipId = (JSON.parse(opened.text) as { mentorshipId: string }).mentorshipId;
      const [notice] = await list("E");
      expect(notice).toMatchObject({
        targetId: mentorshipId,
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
      });
      const id = notice!.id;
      // The state is read by the notification, not the mentorship: the mentorship id is not one.
      expect((await post("E", `/notifications/${mentorshipId}/archive`)).status).toBe(404);

      // Everybody else gets the same 404 as an unknown id, changes nothing and writes no trail.
      const until = () => new Date(Date.now() + 3_600_000).toISOString();
      const unknown = await post(
        "E",
        "/notifications/00000000-0000-4000-8000-00000000dead/archive",
      );
      expect(unknown.status).toBe(404);
      for (const actor of ["A", "C", "D", "J"]) {
        const archived = await post(actor, `/notifications/${id}/archive`);
        expect(archived).toEqual(unknown);
        expect((await post(actor, `/notifications/${id}/snooze`, { until: until() })).status).toBe(
          404,
        );
        expect((await post(actor, `/notifications/${id}/restore`)).status).toBe(404);
        expect(await list(actor)).toEqual([]);
      }
      expect((await post("X", `/notifications/${id}/archive`)).status).toBe(401);
      expect(await stored(id)).toEqual({ archived: false, snoozed: false });
      expect(await trail()).toEqual([]);

      // Dora archives it; her other session reads the same archive, the list keeps the notice.
      expect((await post("E", `/notifications/${id}/archive`)).status).toBe(204);
      const archived = (await list("W"))[0]!;
      expect(archived.id).toBe(id);
      expect(archived.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
      expect(archived.snoozedUntil).toBeNull();
      // A repeat from the other session keeps the first time and writes nothing.
      expect((await post("W", `/notifications/${id}/archive`)).status).toBe(204);
      expect((await list("E"))[0]!.archivedAt).toBe(archived.archivedAt);
      expect(await trail()).toEqual(["dora archive"]);

      // Snooze: in (now, now + 30 days]; another time is 422 and writes nothing.
      const later = new Date(Date.now() + 2 * 3_600_000);
      expect(
        (await post("W", `/notifications/${id}/snooze`, { until: later.toISOString() })).status,
      ).toBe(204);
      expect((await list("E"))[0]).toMatchObject({
        archivedAt: archived.archivedAt,
        snoozedUntil: later.toISOString(),
      });
      const far = new Date(Date.now() + 31 * 86_400_000).toISOString();
      expect((await post("E", `/notifications/${id}/snooze`, { until: far })).status).toBe(422);
      expect(await trail()).toEqual(["dora archive", "dora snooze"]);

      // Restore clears both on every session, and leaves readAt alone.
      await db.query("UPDATE institution.notification SET read_at = now() WHERE id = $1", [id]);
      const readAt = (await list("E"))[0]!.readAt;
      expect(readAt).not.toBeNull();
      expect((await post("E", `/notifications/${id}/restore`)).status).toBe(204);
      for (const session of ["E", "W"]) {
        expect((await list(session))[0]).toMatchObject({
          id,
          readAt,
          archivedAt: null,
          snoozedUntil: null,
        });
      }
      expect(await trail()).toEqual(["dora archive", "dora snooze", "dora restore"]);
      expect(await stored(id)).toEqual({ archived: false, snoozed: false });
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
