// PRISTUP-SAMODODJELA-SRV (migration 20261224150000): POST
// /api/v1/institution/admin/courses on a real server over the real
// institution.admin_create_course. A course holder must be someone other than
// the creating administrator (two-person rule): Iva, an administrator of fak-a
// who is here also a confirmed teacher, naming herself is the route's existing
// 422 invalid_input and writes nothing; Boris, a second administrator, names
// Iva and the course is created. The people are those of the shared pgTAP
// fixture; every name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createAdminCourseRouteFor } from "./admin-courses.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const IVA = "C"; // administrator of fak-a
const BORIS = "F"; // here a second administrator of fak-a
const IVA_ID = "00000000-0000-4000-8000-000000000103";
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const BORIS_ID = "00000000-0000-4000-8000-000000000106";
const FAK_A = "00000000-0000-4000-8000-00000000000a";

it("an administrator cannot name herself holder; another administrator can", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    await db.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
       VALUES ($1, $2, 'teacher', $3, now())`,
      [FAK_A, IVA_ID, VESNA_ID],
    );
    await db.query("SELECT institution.appoint_institution_admin($1, 'Zahtjev boris/2026')", [
      BORIS_ID,
    ]);
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [createAdminCourseRouteFor({ withActor })],
    });
    const post = async (actor: string, holderId: string) => {
      const got = await fetch(`http://127.0.0.1:${server!.port}/api/v1/institution/admin/courses`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Izmišljeni seminar",
          academicYear: "2026/2027",
          aiPolicy: "encouraged",
          holderId,
          groups: [],
        }),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const courses = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM institution.course")).rows[0]!
        .n;
    const before = await courses();

    const self = await post(IVA, IVA_ID);
    expect([self.status, self.body.code]).toEqual([422, "invalid_input"]);
    expect(await courses()).toBe(before);

    const other = await post(BORIS, IVA_ID);
    expect(other.status).toBe(200);
    const holder = await db.query<{ userId: string; assignedBy: string }>(
      `SELECT user_id::text AS "userId", assigned_by::text AS "assignedBy" FROM institution.course_holder
        WHERE course_id = $1 AND valid_to IS NULL`,
      [other.body.id],
    );
    expect(holder.rows).toEqual([{ userId: IVA_ID, assignedBy: BORIS_ID }]);
  } finally {
    await server?.close();
    await db.close();
  }
});
