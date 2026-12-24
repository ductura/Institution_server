// RITAM-ROK-SRV acceptance over HTTP on the real functions in PostgreSQL (migration 20261227496000):
// (1) a teacher is 403; (2) the administrator reads the units, all on, the row without a unit last;
// (3) switches one off, also twice, with one row in the trail, and reads who and when; (4) the teacher
// of a course of that unit then reads offByFaculty, also after switching the course on; (5) on again gives the teacher's switch back; (6) a unit of another
// institution is 422. Everything is invented; the people and the courses are those of the shared
// pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createInputRhythmRoutesFor } from "../input-rhythm/index.ts";

import { createRhythmUnitRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const IVA = "C"; // administrator of fak-a
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const K1 = "00000000-0000-4000-8000-0000000000c1"; // run by alfa-test below

it("the administrator switches the rhythm of typing off for one faculty", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`
      INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
        ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
        ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
        ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
      UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = '${FAK_A}';
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
        VALUES (pg_temp.id('iva'), '${FAK_A}', 'Iva', 'Primjer');
      UPDATE institution.course SET unit_id = 'alfa-test' WHERE id = '${K1}';`);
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
      routes: [
        ...createRhythmUnitRoutesFor({ withActor }),
        ...createInputRhythmRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const read = (actor: string, path: string) =>
      fetch(`${base}${path}`, { headers: headers(actor) });
    const put = (actor: string, path: string, body: object) =>
      fetch(`${base}${path}`, {
        method: "PUT",
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    const UNITS = "/institution/admin/input-rhythm";
    const COURSE = `/teacher/courses/${K1}/input-rhythm`;
    const trail = async () =>
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM audit.input_rhythm_unit_event",
        )
      ).rows[0]!.n;

    // (1)
    expect((await read(VESNA, UNITS)).status).toBe(403);
    expect((await put(VESNA, UNITS, { unitId: "alfa-test", enabled: false })).status).toBe(403);

    // (2)
    const on = { enabled: true, changedByName: null, changedAt: null };
    const before = await read(IVA, UNITS);
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      units: [
        { unitId: "alfa-test", name: "Fakultet Alfa (test)", ...on },
        { unitId: "beta-test", name: "Fakultet Beta (test)", ...on },
        { unitId: null, name: null, ...on },
      ],
    });
    expect(await (await read(VESNA, COURSE)).json()).toMatchObject({
      enabled: true,
      source: "default",
    });

    // (3)
    for (let call = 0; call < 2; call += 1) {
      const done = await put(IVA, UNITS, { unitId: "alfa-test", enabled: false });
      expect(done.status).toBe(200);
      expect(await done.json()).toEqual({ unitId: "alfa-test", enabled: false });
    }
    expect(await trail()).toBe(1);
    const after = (await (await read(IVA, UNITS)).json()) as {
      units: { enabled: boolean; changedByName: string | null; changedAt: string | null }[];
    };
    expect(after.units.map((unit) => unit.enabled)).toEqual([false, true, true]);
    expect(after.units[0]!.changedByName).toBe("Iva Primjer");

    // (4)
    const off = {
      enabled: false,
      offByFaculty: true,
      changedBy: null,
      changedAt: after.units[0]!.changedAt,
    };
    expect(await (await read(VESNA, COURSE)).json()).toEqual(off);
    const teachers = await put(VESNA, COURSE, { enabled: true });
    expect(teachers.status).toBe(200);
    expect(await teachers.json()).toEqual(off);

    // (5)
    expect((await put(IVA, UNITS, { unitId: "alfa-test", enabled: true })).status).toBe(200);
    expect(await trail()).toBe(2);
    expect(await (await read(VESNA, COURSE)).json()).toMatchObject({
      enabled: true,
      source: "course",
      changedBy: { role: "teacher" },
    });

    // (6)
    expect((await put(IVA, UNITS, { unitId: "gama-test", enabled: false })).status).toBe(422);
    expect(await trail()).toBe(2);
  } finally {
    await server?.close();
    await db.close();
  }
});
