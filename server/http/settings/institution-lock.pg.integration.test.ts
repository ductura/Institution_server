// POST-SRV-USTANOVA-ZADANO (Daniel 12. 12. 2026., settings and sounds): the
// institution's administrator locks a personal key for every person of the
// institution with PUT /api/v1/settings/values at the institution level, and
// a person's PATCH /api/v1/settings/personal of that key then gets 409 and
// changes nothing. A teacher or a student cannot set the lock, a lock on a
// value other than the catalogue's default never reaches the database (422),
// and another institution is outside the lock. Personas of institution.inc
// (A Vesna teacher, C Iva administrator, D Ana student of fak-a; H Lea
// administrator, J Tomo student of fak-b); every person and value is invented.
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

type Shown = { key: string; value: unknown; source: string; bound: { locked?: true } | null };

it("gives 409 to a person writing a key the institution locked, and only there", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(FIXTURE);
    // Ana's sound row before any lock.
    await db.query(
      `INSERT INTO settings.value (level, institution_id, user_id, key, value)
       VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'sound.enabled', 'true')`,
    );
    // Fixture, writes and reads share the rollback-only test transaction.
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
    // The trail's own record is tested with the route; here it only runs the write.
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
    const lock = (letter: string, key: string, value: unknown, locked = true) =>
      send(letter, "PUT", "values", {
        level: "institution",
        course: null,
        key,
        value,
        locked,
        min: null,
        max: null,
      });
    const patch = (letter: string, key: string, value: unknown) =>
      send(letter, "PATCH", "personal", { values: [{ key, value }] });
    const shown = async (letter: string, key: string) => {
      const response = await fetch(`${base}/personal`, {
        headers: { cookie: `__Host-ductus_session=${letter.repeat(43)}` },
      });
      expect(response.status).toBe(200);
      const { values } = (await response.json()) as { values: Shown[] };
      const found = values.find((setting) => setting.key === key);
      if (found === undefined) return undefined;
      const { value, source, bound } = found;
      if (bound !== null) expect(bound).toEqual({ locked: true });
      return `${String(value)} ${source}${bound === null ? "" : " locked"}`;
    };
    try {
      expect(await shown("D", "sound.enabled")).toBe("true personal");

      // A teacher and a student set no lock; the database refuses the level.
      for (const letter of ["A", "D"]) {
        const refused = await lock(letter, "sound.enabled", false);
        expect(refused.status, letter).toBe(404);
      }
      expect(await shown("D", "sound.enabled")).toBe("true personal");

      // A lock on a value other than the default would hold for nobody: 422.
      expect((await lock("C", "sound.enabled", true)).status).toBe(422);
      expect((await lock("C", "display.theme", "dark")).status).toBe(422);
      expect((await lock("C", "sound.enabled", false, false)).status).toBe(422);

      // Iva locks sound off for fak-a; Ana's own row breaks the lock and goes.
      const locked = await lock("C", "sound.enabled", false);
      expect(locked.status).toBe(200);
      expect(await locked.json()).toMatchObject({
        key: "sound.enabled",
        value: false,
        bound: { locked: true },
      });
      expect(await shown("D", "sound.enabled")).toBe("false institution locked");

      // Under the lock every person of fak-a gets 409, even for the locked value.
      for (const [letter, value] of [
        ["D", true],
        ["D", false],
        ["A", true],
        ["C", true],
      ] as const) {
        const crossed = await patch(letter, "sound.enabled", value);
        expect(crossed.status, `${letter} ${value}`).toBe(409);
      }
      expect(await shown("D", "sound.enabled")).toBe("false institution locked");
      // Removing the own row is still allowed (nothing to remove).
      expect((await patch("D", "sound.enabled", null)).status).toBe(200);

      // fak-b is outside the lock.
      expect((await patch("J", "sound.enabled", true)).status).toBe(200);
      expect(await shown("J", "sound.enabled")).toBe("true personal");

      // Removing the lock lets Ana turn sound on again.
      expect((await lock("C", "sound.enabled", null, false)).status).toBe(200);
      expect((await patch("D", "sound.enabled", true)).status).toBe(200);
      expect(await shown("D", "sound.enabled")).toBe("true personal");

      // ARH-E5: the theme locked on the system's; a person of fak-a sees the lock before any
      // write, a person of fak-b does not, and removing it opens the choice again.
      expect((await patch("D", "display.theme", "dark")).status).toBe(200);
      expect(await shown("D", "display.theme")).toBe("dark personal");
      expect((await lock("C", "display.theme", "system")).status).toBe(200);
      for (const letter of ["A", "C", "D"])
        expect(await shown(letter, "display.theme"), letter).toBe("system institution locked");
      expect(await shown("J", "display.theme")).toBe("system default");
      expect((await patch("D", "display.theme", "dark")).status).toBe(409);
      // The answer of a write of another key says the same.
      const other = await patch("D", "display.reduced_motion", true);
      expect(((await other.json()) as { values: Shown[] }).values).toContainEqual({
        key: "display.theme",
        value: "system",
        source: "institution",
        bound: { locked: true },
        updatedAt: null,
      });
      expect((await lock("C", "display.theme", null, false)).status).toBe(200);
      expect(await shown("D", "display.theme")).toBe("system default");
      expect((await patch("D", "display.theme", "dark")).status).toBe(200);

      // ARH-SRV-10: messages.allow_from locked on the default of before O7. A person of fak-a
      // sees the value that holds, a person of fak-b the default; the lock still answers 409.
      expect(await shown("D", "messages.allow_from")).toBe("courses_and_mentors default");
      await db.query(
        `INSERT INTO settings.value (level, institution_id, key, value, bound)
         VALUES ('institution', pg_temp.id('fak_a'), 'messages.allow_from', '"institution"',
                 '{"locked": true}')`,
      );
      expect(await shown("D", "messages.allow_from")).toBe("institution institution locked");
      expect(await shown("A", "messages.allow_from")).toBe("institution institution locked");
      expect(await shown("J", "messages.allow_from")).toBe("courses_and_mentors default");
      expect((await patch("D", "messages.allow_from", "staff")).status).toBe(409);
      // Removing it brings the default back, and an own value is shown again.
      expect((await lock("C", "messages.allow_from", null, false)).status).toBe(200);
      expect(await shown("D", "messages.allow_from")).toBe("courses_and_mentors default");
      expect((await patch("D", "messages.allow_from", "staff")).status).toBe(200);
      expect(await shown("D", "messages.allow_from")).toBe("staff personal");
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
