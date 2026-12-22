import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createNotificationsRoutesFor } from "./index.ts";

// POST-SRV-PODSJETNIK-OFFSETS over the live database roles: notifications.list.get reads the
// caller's own notifications.reminder_offsets (20261223760000) and the push worker reads the same
// row (20261225420000), so "off" makes no reminder on either path, each chosen day makes one, no
// row is the default 1_3, another person's choice never reaches the caller, and reading again
// makes no second row. Fixture tokens of institution.inc: A Vesna (teacher of K1), D Ana and
// E Dora (students of K1). Every person, endpoint and date is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const NEAR = "00000000-0000-4000-8000-0000000000c1";
const FIVE = "00000000-0000-4000-8000-0000000000c2";

it("makes the deadline reminders of the caller's own days, on reading and in the push worker", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    // Two deadlines of K1: 12 hours and 5 days away.
    await db.exec(`
      SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
      SELECT x.id::uuid, pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
        FROM (VALUES ('${NEAR}'), ('${FIVE}')) x(id);
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      SELECT x.id::uuid, 1, v.title, v.instructions, v.work_type, now() - interval '1 day', now() + x.remaining,
             v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
        FROM institution.assignment_version v
        CROSS JOIN (VALUES ('${NEAR}', interval '12 hours'), ('${FIVE}', interval '5 days')) x(id, remaining)
       WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 1;
      SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;`);

    const token = (actor: string) => actor.repeat(43);
    const asApp = async <T>(actor: string, run: () => Promise<T>): Promise<T> => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token(actor)]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run();
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    let queue: Promise<unknown> = Promise.resolve();
    const withActor: WithActor = (actorToken, run) => {
      const next = queue.then(async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [actorToken]);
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
      });
      queue = next.catch(() => undefined);
      return next;
    };
    // The caller's own choice, as settings.personal.put stores it.
    const choose = (actor: string, value: string) =>
      asApp(actor, () =>
        db.query(
          "SELECT settings.set_value('personal', NULL, 'notifications.reminder_offsets', $1)",
          [JSON.stringify(value)],
        ),
      );
    // The cooldown passes: every reminder is 6 minutes older (the cooldown is 300 s).
    const later = () =>
      db.exec(
        "UPDATE institution.notification SET created_at = created_at - interval '6 minutes' WHERE kind = 'deadline_reminder'",
      );
    const stored = async (name: string) =>
      (
        await db.query<{ key: string }>(
          `SELECT CASE n.target_id WHEN '${NEAR}' THEN 'near' ELSE 'five' END ||
                  coalesce(substring(n.event_key FROM '(:[37])$'), ':1') AS key
             FROM institution.notification n JOIN person p ON p.id = n.recipient_id
            WHERE p.name = $1 AND n.kind = 'deadline_reminder' ORDER BY 1`,
          [name],
        )
      ).rows.map((row) => row.key);

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createNotificationsRoutesFor({ withActor }),
    });
    try {
      const reminders = async (actor: string) => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/notifications`, {
          headers: { cookie: `__Host-ductus_session=${token(actor)}` },
        });
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          notifications: { kind: string; targetId: string }[];
        };
        return body.notifications
          .filter((n) => n.kind === "deadline_reminder")
          .map((n) => (n.targetId === NEAR ? "near" : "five"))
          .sort();
      };

      // Ana chooses off, Vesna 7 alone; Dora chooses nothing.
      await choose("D", "off");
      await choose("A", "7");

      expect(await reminders("D")).toEqual([]);
      expect(await reminders("E")).toEqual(["near"]);
      expect(await reminders("A")).toEqual(["near"]);
      await later();
      expect(await reminders("D")).toEqual([]);
      expect(await reminders("E")).toEqual(["near"]);
      expect(await reminders("A")).toEqual(["five", "near"]);
      // Reading again, after the cooldown, makes no second row.
      await later();
      expect(await reminders("E")).toEqual(["near"]);
      expect(await reminders("A")).toEqual(["five", "near"]);
      expect(await stored("ana")).toEqual([]);
      expect(await stored("dora")).toEqual(["near:1"]);
      expect(await stored("vesna")).toEqual(["five:7", "near:7"]);

      // The push worker reads the same row: Ana subscribes and stays off, so it makes none.
      await asApp("D", () =>
        db.query("SELECT institution.subscribe_push($1, $2, $3)", [
          "https://fcm.googleapis.com/fcm/send/demo-offsets-ana",
          `B${"A".repeat(86)}`,
          "A".repeat(22),
        ]),
      );
      await later();
      await db.exec("SET LOCAL ROLE ductus_worker");
      const { rows } = await db.query<{ made: number }>(
        "SELECT app.worker_push_deadline_reminders() AS made",
      );
      await db.exec("RESET ROLE");
      expect(rows[0]?.made).toBe(0);
      expect(await stored("ana")).toEqual([]);

      // Her own change takes effect on both paths at once.
      await choose("D", "1");
      await db.exec("SET LOCAL ROLE ductus_worker");
      const again = await db.query<{ made: number }>(
        "SELECT app.worker_push_deadline_reminders() AS made",
      );
      await db.exec("RESET ROLE");
      expect(again.rows[0]?.made).toBe(1);
      expect(await reminders("D")).toEqual(["near"]);
      expect(await stored("ana")).toEqual(["near:1"]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
