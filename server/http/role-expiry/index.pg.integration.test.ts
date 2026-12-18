// PRISTUP-ROK-SRV: POST /api/v1/institution/admin/people/{userId}/roles/{role}/expiry on a real
// server over the real app.set_role_expiry. Vesna, a teacher, may not give anyone an end date
// (403); Iva, an administrator, may not give her own role one (403), nor Lea's of another
// institution (404), nor a date in the past (422), and none of these writes anything. Iva then
// gives Vesna's teacher role an end date, a repeat changes nothing, and she takes it away again;
// the trail keeps both changes. The people are those of the shared pgTAP fixture; every name is
// invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createRoleExpiryRoutesFor } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const IVA_ID = "00000000-0000-4000-8000-000000000103";
const LEA_ID = "00000000-0000-4000-8000-000000000108";
const REASON = "Izmišljena zamjena do kraja semestra";
const LATER = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
const EARLIER = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

it("only another administrator of the institution gives a role an end date or takes it away", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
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
      routes: createRoleExpiryRoutesFor({ withActor }),
    });
    const post = async (
      actor: string,
      userId: string,
      role: string,
      body: { expiresAt: string | null; reason: string | null },
    ) => {
      const got = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/institution/admin/people/${userId}/roles/${role}/expiry`,
        {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    /** End dates of every role and the size of the trail: what a refused call must leave. */
    const state = async () =>
      (
        await exclusive(db, () =>
          db.query<{ dated: number; trail: number }>(
            `SELECT (SELECT count(*)::int FROM institution.institution_role WHERE expires_at IS NOT NULL) AS dated,
                  (SELECT count(*)::int FROM audit.institution_role_expiry_event) AS trail`,
          ),
        )
      ).rows[0]!;
    const before = await state();
    const set = { expiresAt: LATER, reason: REASON };

    const teacher = await post(VESNA, MARKO_ID, "teacher", set);
    expect([teacher.status, teacher.body.code]).toEqual([403, "forbidden"]);
    const self = await post(IVA, IVA_ID, "admin", set);
    expect([self.status, self.body.code]).toEqual([403, "forbidden"]);
    const elsewhere = await post(IVA, LEA_ID, "admin", set);
    expect([elsewhere.status, elsewhere.body.code]).toEqual([404, "not_found"]);
    const past = await post(IVA, VESNA_ID, "teacher", { expiresAt: EARLIER, reason: REASON });
    expect([past.status, past.body.code]).toEqual([422, "invalid_input"]);
    const student = await post(IVA, VESNA_ID, "student", set);
    expect([student.status, student.body.code]).toEqual([422, "invalid_input"]);
    expect(await state()).toEqual(before);

    expect(await post(IVA, VESNA_ID, "teacher", set)).toEqual({
      status: 200,
      body: { changed: true },
    });
    expect(await post(IVA, VESNA_ID, "teacher", set)).toEqual({
      status: 200,
      body: { changed: false },
    });
    const dated = await exclusive(db, () =>
      db.query<{ expiresAt: string; reason: string }>(
        `SELECT to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
              grant_reason AS reason
         FROM institution.institution_role
        WHERE user_id = $1 AND role = 'teacher' AND revoked_at IS NULL`,
        [VESNA_ID],
      ),
    );
    expect(dated.rows).toEqual([{ expiresAt: LATER, reason: REASON }]);

    const cleared = await post(IVA, VESNA_ID, "teacher", { expiresAt: null, reason: null });
    expect(cleared).toEqual({ status: 200, body: { changed: true } });
    expect(await state()).toEqual({ dated: before.dated, trail: before.trail + 2 });
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
