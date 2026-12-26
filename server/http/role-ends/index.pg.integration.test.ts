// NAS-ROK-1-SRV: the three reads about the end of a role on a real server over the real
// app.role_expiry, app.role_expiries and app.work_without_role. Vesna, a teacher, reads none (403);
// Iva, an administrator, reads the end of Vesna's role but not that of a teacher of another
// institution (404), the roles that end within the days asked, and, once Vesna's role is revoked,
// Vesna with the course they still teach. Lea, the administrator of the other institution, sees
// neither. A read is recorded without the people. The people are those of the shared pgTAP fixture;
// every name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createRoleEndsRoutesFor } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const NOBODY = "z";
const DAY = 86_400_000;

it("only an administrator of the institution reads the end of its roles and the work left", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const records: unknown[] = [];
  const record: ActionRecorder = (entry) => {
    records.push(entry);
    return { ok: true, value: entry as never };
  };
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    const sql = <Row>(text: string, values: unknown[] = []) =>
      exclusive(db, async () => (await db.query<Row>(text, values)).rows);
    const people = await sql<{ name: string; id: string }>("SELECT name, id FROM pg_temp.person");
    const id = (name: string) => people.find((row) => row.name === name)!.id;
    const ends = new Date(Date.now() + 10 * DAY).toISOString();
    await sql(
      `UPDATE institution.institution_role SET expires_at = $2, grant_reason = 'Zamjena'
        WHERE user_id = $1 AND role = 'teacher'`,
      [id("vesna"), ends],
    );
    // One caller at a time: the route records session activity without waiting for it.
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createRoleEndsRoutesFor({ withActor }, { record }),
    });
    const call = async (actor: string, path: string, site = "same-origin") => {
      const got = await fetch(`http://127.0.0.1:${server!.port}/api/v1/institution/admin/${path}`, {
        headers: { cookie: `__Host-ductus_session=${actor.repeat(43)}`, "sec-fetch-site": site },
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const refused = async (...input: Parameters<typeof call>) => {
      const got = await call(...input);
      return [got.status, got.body.code];
    };
    const expiry = (name: string, role = "teacher") => `people/${id(name)}/roles/${role}/expiry`;

    for (const path of [expiry("vesna"), "role-expiries", "work-without-role"]) {
      expect(await refused(VESNA, path)).toEqual([403, "forbidden"]);
      expect(await refused(NOBODY, path)).toEqual([401, "unauthorized"]);
      expect(await refused(IVA, path, "cross-site")).toEqual([403, "forbidden"]);
    }
    for (const path of [
      "people/nije-uuid/roles/teacher/expiry",
      expiry("vesna", "student"),
      "role-expiries?days=0",
      "role-expiries?days=367",
      "role-expiries?days=7&days=8",
      "role-expiries?page=0",
      "work-without-role?page=x",
      "work-without-role?days=7",
    ]) {
      expect(await refused(IVA, path)).toEqual([422, "invalid_input"]);
    }
    // No such role here, a student, and a teacher of another institution are one 404.
    for (const path of [expiry("vesna", "admin"), expiry("ana"), expiry("petra")]) {
      expect(await refused(IVA, path)).toEqual([404, "not_found"]);
    }
    expect(records).toEqual([]);

    expect(await call(IVA, expiry("vesna"))).toEqual({
      status: 200,
      body: { expiresAt: ends, reason: "Zamjena" },
    });
    expect(await call(IVA, expiry("iva", "admin"))).toEqual({
      status: 200,
      body: { expiresAt: null, reason: null },
    });
    const vesna = { personId: id("vesna"), name: null };
    expect(await call(IVA, "role-expiries")).toEqual({
      status: 200,
      body: { roles: [{ ...vesna, role: "teacher", expiresAt: ends }], page: 1, total: 1 },
    });
    expect((await call(IVA, "role-expiries?days=9")).body).toEqual({
      roles: [],
      page: 1,
      total: 0,
    });
    expect((await call(IVA, "role-expiries?page=2")).body).toEqual({
      roles: [],
      page: 2,
      total: 1,
    });

    const listed = async () =>
      ((await call(IVA, "work-without-role")).body.people as { personId: string }[]).filter(
        (person) => person.personId === id("vesna"),
      );
    expect(await listed()).toEqual([]);
    await sql(
      "UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = $1 AND role = 'teacher'",
      [id("vesna")],
    );
    expect(await listed()).toEqual([{ ...vesna, mentorships: 0, committees: 0, courses: 1 }]);
    expect(await refused(IVA, expiry("vesna"))).toEqual([404, "not_found"]);

    expect(records).toHaveLength(7);
    expect(records[0]).toMatchObject({
      action: "log_read",
      actorId: id("iva"),
      subjectKind: "institution",
    });
    expect(JSON.stringify(records)).not.toContain(id("vesna"));
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
