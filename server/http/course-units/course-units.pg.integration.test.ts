// FAK-15-SRV acceptance over HTTP on the real functions in PostgreSQL (migrations 20261227493000 and
// 20261227494000): (1) a teacher is 403; (2) the administrator reads the undecided courses of a
// university of two units; (3) sets K1, reads it back, and the trail holds one row, also after the
// same value again; (4) a unit of another institution is 422 and another institution's course 404.
// Everything is invented; the people and K1 to K3 are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseUnitRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const IVA = "C"; // administrator of fak-a
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3"; // of fak-b

it("the administrator reads and sets which faculty runs a course", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`
      INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
        ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
        ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
        ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
      UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = '${FAK_A}';`);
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
      routes: createCourseUnitRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/institution/admin`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const read = (actor: string) =>
      fetch(`${base}/course-units?academicYear=2026/2027`, { headers: headers(actor) });
    const set = (actor: string, course: string, unitId: string | null) =>
      fetch(`${base}/courses/${course}/unit`, {
        method: "PUT",
        headers: headers(actor),
        body: JSON.stringify({ unitId, runByUniversity: unitId === null }),
      });
    const trail = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit.course_unit_event"))
        .rows[0]!.n;

    // (1)
    expect((await read(VESNA)).status).toBe(403);
    expect((await set(VESNA, K1, "alfa-test")).status).toBe(403);

    // (2)
    const undecided = { unitId: null, runByUniversity: false, changeable: true };
    const before = await read(IVA);
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      academicYear: "2026/2027",
      units: [
        { unitId: "alfa-test", name: "Fakultet Alfa (test)" },
        { unitId: "beta-test", name: "Fakultet Beta (test)" },
      ],
      universityMayRun: true,
      courses: [
        { courseId: K1, name: "K1", ...undecided },
        { courseId: K2, name: "K2", ...undecided },
      ],
    });

    // (3)
    for (let call = 0; call < 2; call += 1) {
      const done = await set(IVA, K1.toUpperCase(), "alfa-test");
      expect(done.status).toBe(200);
      expect(await done.json()).toEqual({
        courseId: K1,
        unitId: "alfa-test",
        runByUniversity: false,
      });
    }
    expect((await set(IVA, K2, null)).status).toBe(200);
    expect(await trail()).toBe(2);
    expect(await (await read(IVA)).json()).toMatchObject({
      courses: [
        { courseId: K1, unitId: "alfa-test", runByUniversity: false, changeable: true },
        { courseId: K2, unitId: null, runByUniversity: true, changeable: true },
      ],
    });

    // (4)
    expect((await set(IVA, K1, "gama-test")).status).toBe(422);
    expect((await set(IVA, K3, "alfa-test")).status).toBe(404);
    expect(await trail()).toBe(2);
  } finally {
    await server?.close();
    await db.close();
  }
});
