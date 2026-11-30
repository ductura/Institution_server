import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createNotificationsRoutesFor } from "./index.ts";

// SRV-DS-OBAVIJESTI over the live database roles: opening a questionnaire tells the active
// students of its course, through the state change itself, and the new list shows it to them
// only. Fixture tokens of institution.inc: A Vesna (teacher of K1), B Marko (teacher of K2),
// D Ana and E Dora (students of K1), J Tomo (fak-b). Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";

it("tells the students of a course when a questionnaire opens, and nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));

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
    const write = (actor: string, sql: string, args: unknown[] = []) =>
      withActor(token(actor), (tx) => tx.query(sql, args));

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createNotificationsRoutesFor({ withActor }),
    });
    try {
      const list = async (actor: string, path = "questionnaires") => {
        const response = await fetch(
          `http://127.0.0.1:${server.port}/api/v1/notifications/${path}`,
          { headers: { cookie: `__Host-ductus_session=${token(actor)}` } },
        );
        return {
          status: response.status,
          body: (await response.json()) as {
            notifications: {
              id: string;
              kind: string;
              targetId: string;
              courseId: string;
            }[];
          },
        };
      };
      const kinds = async (actor: string) =>
        (await list(actor)).body.notifications.map((n) => n.kind);

      const created = await write(
        "A",
        `SELECT app.create_questionnaire(id, 'Izmišljeni upitnik', $1::jsonb) AS id
           FROM institution.course WHERE name = 'K1'`,
        ['[{"kind":"text","text":"Pitanje?"}]'],
      );
      const questionnaireId = (created.rows[0] as { id: string }).id;
      for (const actor of ["A", "B", "D", "E", "J"]) expect(await kinds(actor)).toEqual([]);

      await write("A", "SELECT app.set_questionnaire_state($1, 'open')", [questionnaireId]);
      for (const student of ["D", "E"]) {
        const { status, body } = await list(student);
        expect(status).toBe(200);
        expect(body.notifications).toHaveLength(1);
        expect(body.notifications[0]).toMatchObject({
          kind: "questionnaire_opened",
          targetId: questionnaireId,
        });
      }
      for (const other of ["A", "B", "J"]) expect(await kinds(other)).toEqual([]);

      // The old inbox keeps to its own kinds; a notification is marked read through the old route.
      const inbox = await fetch(`http://127.0.0.1:${server.port}/api/v1/notifications`, {
        headers: { cookie: `__Host-ductus_session=${token("D")}` },
      });
      expect(inbox.status).toBe(200);
      const old = ((await inbox.json()) as { notifications: { kind: string }[] }).notifications;
      expect(old.map((n) => n.kind)).not.toContain("questionnaire_opened");
      const mine = (await list("D")).body.notifications[0]!;
      const read = (actor: string) =>
        fetch(`http://127.0.0.1:${server.port}/api/v1/notifications/${mine.id}/read`, {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${token(actor)}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
          },
        });
      expect((await read("E")).status).toBe(404);
      expect((await read("D")).status).toBe(204);
      // Another account's notification is no cursor: it reads as not found.
      expect((await list("E", `questionnaires?before=${mine.id}`)).status).toBe(404);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
