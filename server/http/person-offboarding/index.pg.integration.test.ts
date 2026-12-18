// PRISTUP-ODLAZAK-SRV: POST /api/v1/institution/admin/people/{userId}/offboarding on a real
// server over the real app.offboard_person. Vesna, a teacher, may not offboard anyone (403); Iva,
// an administrator, may not offboard herself (403) nor Lea of another institution (404), nor with
// a blank reason (422), and none of these writes anything. Iva then offboards Vesna: her teacher
// role ends, her live session closes so her old cookie is refused (401), and she stays a member of
// course k1. The people are those of the shared pgTAP fixture; every name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases } from "../databases.ts";
import { createLayers } from "../pipeline.ts";
import { type Running, startServer } from "../start.ts";

import { createPersonOffboardingRoutesFor } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a, in course k1
const IVA = "C"; // administrator of fak-a
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const IVA_ID = "00000000-0000-4000-8000-000000000103";
const LEA_ID = "00000000-0000-4000-8000-000000000108";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const REASON = "Izmišljeni odlazak s ustanove, zahtjev 7/2026";

it("only another administrator of the institution offboards a person, who keeps the courses", async () => {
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
      routes: createPersonOffboardingRoutesFor({ withActor }),
    });
    const post = async (actor: string, userId: string, reason: string = REASON) => {
      const got = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/institution/admin/people/${userId}/offboarding`,
        {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ reason }),
        },
      );
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    /** Open roles and live sessions of everyone: what a refused call must leave as it was. */
    const state = async () =>
      (
        await exclusive(db, () =>
          db.query<{ roles: number; sessions: number }>(
            `SELECT (SELECT count(*)::int FROM institution.institution_role WHERE revoked_at IS NULL) AS roles,
                  (SELECT count(*)::int FROM identity.session WHERE closed_at IS NULL) AS sessions`,
          ),
        )
      ).rows[0]!;
    const before = await state();

    const teacher = await post(VESNA, MARKO_ID);
    expect([teacher.status, teacher.body.code]).toEqual([403, "forbidden"]);
    const self = await post(IVA, IVA_ID);
    expect([self.status, self.body.code]).toEqual([403, "forbidden"]);
    const elsewhere = await post(IVA, LEA_ID);
    expect([elsewhere.status, elsewhere.body.code]).toEqual([404, "not_found"]);
    const blank = await post(IVA, VESNA_ID, "   ");
    expect([blank.status, blank.body.code]).toEqual([422, "invalid_input"]);
    expect(await state()).toEqual(before);

    const done = await post(IVA, VESNA_ID);
    expect(done.status).toBe(200);
    expect(done.body.revokedRoles).toBe(1);
    expect(done.body.closedSessions).toBe(1);
    expect(done.body.offboardingId).toMatch(/^[0-9a-f-]{36}$/u);

    const sessions = await exclusive(db, () =>
      db.query<{ closeReason: string | null }>(
        `SELECT close_reason AS "closeReason" FROM identity.session
        WHERE user_id = $1 AND expires_at > now()`,
        [VESNA_ID],
      ),
    );
    expect(sessions.rows).toEqual([{ closeReason: "role_changed" }]);
    const roles = await exclusive(db, () =>
      db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM institution.institution_role
        WHERE user_id = $1 AND revoked_at IS NULL`,
        [VESNA_ID],
      ),
    );
    expect(roles.rows[0]!.n).toBe(0);
    const memberships = await exclusive(db, () =>
      db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM institution.course_member
        WHERE user_id = $1 AND course_id = $2 AND member_to IS NULL`,
        [VESNA_ID, K1],
      ),
    );
    expect(memberships.rows[0]!.n).toBe(1);

    // Her old cookie is refused from now on.
    const old = await post(VESNA, MARKO_ID);
    expect([old.status, old.body.code]).toEqual([401, "unauthorized"]);

    // A retry finds nothing to end and writes nothing.
    const again = await post(IVA, VESNA_ID);
    expect([again.status, again.body]).toEqual([
      200,
      { offboardingId: null, revokedRoles: 0, closedSessions: 0 },
    ]);
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
