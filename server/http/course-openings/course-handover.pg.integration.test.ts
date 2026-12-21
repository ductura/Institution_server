// ARH-D4 (plan ARHITEKTURA-ULOGA, O8) acceptance over HTTP on hand_over_course in PostgreSQL:
// (1) a teacher of the course and another institution's administrator cannot hand it over (403
// and 404, nothing written); (2) a holder who is not a teacher of the course is 422; (3) the
// administrator hands K1 from Vesna to Marko, Vesna leaves the course team and the trail has one
// row; (4) the same handover again is 200 with handedOver false and writes nothing. The people
// and K1 are those of the shared pgTAP fixture; nothing here is real.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseOpeningRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher and holder of K1
const IVA = "C"; // administrator of fak-a
const LEA = "H"; // administrator of fak-b
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";

it("the administrator hands a course over and the previous holder leaves its team", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const asActor = async <T>(token: Parameters<WithActor>[0], run: () => Promise<T>) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run();
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const withActor: WithActor = (token, run) =>
      asActor(token, () =>
        run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        }),
      );
    // Vesna names herself the first holder; Marko joins the K1 team as a teacher.
    await asActor(VESNA.repeat(43), () =>
      db.query(
        "SELECT institution.set_course_holder($1, (SELECT id FROM person WHERE name = 'vesna'))",
        [K1],
      ),
    );
    await db.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, '00000000-0000-4000-8000-00000000000a', $2, 'teacher')`,
      [K1, MARKO_ID],
    );
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createCourseOpeningRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const handOver = (actor: string, courseId: string, holderId: string) =>
      fetch(`${base}/institution/admin/courses/${courseId}/handover`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ holderId }),
      });
    const trail = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit.course_handover"))
        .rows[0]!.n;
    const team = async () =>
      (
        await db.query<{ name: string }>(
          `SELECT p.name FROM institution.course_member m JOIN person p ON p.id = m.user_id
            WHERE m.course_id = $1 AND m.role = 'teacher' AND m.member_to IS NULL ORDER BY p.name`,
          [K1],
        )
      ).rows.map((row) => row.name);

    // (1) Vesna is a teacher, not an administrator; Lea administers another institution.
    expect((await handOver(VESNA, K1, MARKO_ID)).status).toBe(403);
    expect((await handOver(LEA, K1, MARKO_ID)).status).toBe(404);
    expect(await trail()).toBe(0);

    // (2) Vesna has a teacher role but is not on the K2 team.
    const vesnaId = (
      await db.query<{ id: string }>("SELECT id::text FROM person WHERE name = 'vesna'")
    ).rows[0]!.id;
    expect((await handOver(IVA, K2, vesnaId)).status).toBe(422);
    expect(await trail()).toBe(0);

    // (3) Iva hands K1 to Marko.
    const done = await handOver(IVA, K1.toUpperCase(), MARKO_ID);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ courseId: K1, holderId: MARKO_ID, handedOver: true });
    expect(await team()).toEqual(["marko"]);
    expect(await trail()).toBe(1);

    // (4) Again: Marko already holds it.
    const again = await handOver(IVA, K1, MARKO_ID);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ courseId: K1, holderId: MARKO_ID, handedOver: false });
    expect(await trail()).toBe(1);
  } finally {
    await server?.close();
    await db.close();
  }
});
