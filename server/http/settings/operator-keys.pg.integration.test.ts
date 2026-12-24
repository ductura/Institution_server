// POST-SRV-OPERATER-OSOBNO (Daniel 12. 12. 2026., settings and sounds): only a
// caller whose network engineer appointment is in force writes an operator.*
// key, over both routes that write a personal value, on real PostgreSQL with
// RLS. PUT /api/v1/settings/values answers everyone else 403; the contract of
// PATCH /api/v1/settings/personal has no 403 for a role (contracts:breaking),
// so it answers its 422 and writes nothing of the set. Personas of
// institution.inc (A Vesna teacher, C Iva administrator, D Ana student, F Boris
// and G Nina of fak-a); every person and value is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createAppAdminReader,
  createMyAccountReader,
  createSettingsWriter,
  createTeacherAccessReader,
  type WithActor,
} from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  createPersonalSettingsRoutes,
  createSettingsValuesPutRoute,
  type OperatorTrail,
  startServer,
} from "../index.ts";

const FIXTURE = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";

it("lets only a network engineer in force write operator.* keys, over both routes", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(FIXTURE);
    // Boris is a network engineer in force; Nina's appointment was revoked.
    await db.query(
      `INSERT INTO identity.network_engineer_appointment
         (institution_id, user_id, appointed_by, appointed_at, revoked_at)
       VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), pg_temp.id('iva'), now() - interval '2 days', NULL),
              (pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('iva'), now() - interval '2 days',
               now() - interval '1 day')`,
    );
    // Fixture, writes and reads share the rollback-only test transaction.
    const withActor: WithActor = async (token, run) => {
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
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
    const trail: OperatorTrail = async (_token, _response, _who, run) => ({ ran: await run() });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [
        createSettingsValuesPutRoute({
          writer: createSettingsWriter(withActor),
          trail,
          appAdmin: createAppAdminReader(withActor),
          teacherAccess: createTeacherAccessReader(withActor),
          readAccount: createMyAccountReader(withActor),
        }),
        ...createPersonalSettingsRoutes({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/settings`;
    const send = (letter: string, method: string, path: string, body: unknown) =>
      fetch(`${base}/${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${letter.repeat(43)}`,
          "content-type": "application/json",
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify(body),
      });
    const put = (letter: string, key: string, value: unknown) =>
      send(letter, "PUT", "values", {
        level: "personal",
        course: null,
        key,
        value,
        locked: false,
        min: null,
        max: null,
      });
    const patch = (letter: string, values: { key: string; value: unknown }[]) =>
      send(letter, "PATCH", "personal", { values });
    const codeOf = async (response: Response) =>
      `${response.status} ${((await response.json()) as { code: string }).code}`;
    const stored = async () =>
      (
        await db.query<{ name: string; key: string; value: unknown }>(
          `SELECT p.name, v.key, v.value FROM settings.value v JOIN person p ON p.id = v.user_id
            WHERE v.level = 'personal' ORDER BY p.name, v.key`,
        )
      ).rows;
    try {
      const before = await stored();
      // Teacher, administrator, student, engineer no longer in force.
      for (const letter of ["A", "C", "D", "G"]) {
        for (const value of [30, null])
          expect(await codeOf(await put(letter, "operator.refresh_seconds", value)), letter).toBe(
            "403 forbidden",
          );
        expect(
          await codeOf(
            await patch(letter, [
              { key: "display.reduced_motion", value: true },
              { key: "operator.default_view", value: "sesije" },
            ]),
          ),
          letter,
        ).toBe("422 invalid_input");
      }
      expect(await codeOf(await put("Z", "operator.refresh_seconds", 30))).toBe("401 unauthorized");
      expect(await stored()).toEqual(before);

      // The same people still write their other personal keys.
      expect((await put("D", "display.reduced_motion", true)).status).toBe(200);

      expect((await put("F", "operator.refresh_seconds", 30)).status).toBe(200);
      const saved = await patch("F", [
        { key: "operator.alert_levels", value: "kriticno" },
        { key: "operator.default_view", value: "sesije" },
      ]);
      expect(saved.status).toBe(200);
      const { values } = (await saved.json()) as {
        values: { key: string; value: unknown; source: string }[];
      };
      expect(
        values
          .filter(({ key }) => key.startsWith("operator."))
          .map(({ key, value, source }) => `${key}=${String(value)} ${source}`),
      ).toEqual([
        "operator.alert_levels=kriticno personal",
        "operator.refresh_seconds=30 personal",
        "operator.default_view=sesije personal",
      ]);
      // Outside the limits is the catalogue's refusal also for the engineer.
      expect(await codeOf(await put("F", "operator.refresh_seconds", 9))).toBe("422 invalid_input");

      // Once the appointment is revoked, the next write is refused.
      await db.query(
        `UPDATE identity.network_engineer_appointment SET revoked_at = now()
          WHERE user_id = pg_temp.id('boris')`,
      );
      expect(await codeOf(await put("F", "operator.refresh_seconds", 60))).toBe("403 forbidden");
      expect((await stored()).filter(({ name }) => name === "boris")).toHaveLength(3);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
