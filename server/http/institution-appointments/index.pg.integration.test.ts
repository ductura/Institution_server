// ARH-D1: the appointment routes on a real server over the real RPCs of D-297. Iva, an
// administrator of fak-a, appoints Boris a network engineer and Marko an administrator; each
// writes one audit event. Vesna (a teacher), Ana (a student) and Boris (now a network engineer)
// are refused (403); Lea of fak-b and a person who does not exist are 404 for Iva (C-23), and so
// is Iva herself; none of these writes anything. Iva then revokes Boris, and the list holds only
// the administrators of fak-a. Vesna, once offboarded, is 404 for both appointments. The people are those of the shared pgTAP fixture; every name is
// invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createInstitutionAppointmentRoutesFor } from "./index.ts";

const FIXTURE = new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const ANA = "D"; // student of fak-a
const BORIS = "F"; // student of fak-a in no course; appointed a network engineer below
const LEA = "H"; // administrator of fak-b
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const IVA_ID = "00000000-0000-4000-8000-000000000103";
const BORIS_ID = "00000000-0000-4000-8000-000000000106";
const LEA_ID = "00000000-0000-4000-8000-000000000108";
const NOBODY_ID = "00000000-0000-4000-8000-0000000001ff";

it("only an administrator of the institution appoints and revokes, and every change is audited", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    // One caller at a time: the routes record session activity without waiting for it.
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
      routes: createInstitutionAppointmentRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/institution/admin`;
    const post = async (actor: string, userId: string, action: string) => {
      const got = await fetch(`${base}/people/${userId}/${action}`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const list = async (actor: string) => {
      const got = await fetch(`${base}/appointments`, {
        headers: { cookie: `__Host-ductus_session=${actor.repeat(43)}` },
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    /** Audit events and open offices: what a refused call must leave as it was. */
    const state = async () =>
      (
        await exclusive(db, () =>
          db.query<Record<string, number>>(
            `SELECT (SELECT count(*)::int FROM audit.institution_admin_event) AS "adminEvents",
                    (SELECT count(*)::int FROM audit.network_engineer_event) AS "engineerEvents",
                    (SELECT count(*)::int FROM institution.institution_role
                      WHERE role = 'admin' AND revoked_at IS NULL) AS admins,
                    (SELECT count(*)::int FROM identity.network_engineer_appointment
                      WHERE revoked_at IS NULL) AS engineers`,
          ),
        )
      ).rows[0]!;
    const start = await state();

    const appointed = await post(IVA, BORIS_ID, "network-engineer-appointment");
    expect([appointed.status, appointed.body]).toEqual([200, { appointed: true }]);
    const again = await post(IVA, BORIS_ID, "network-engineer-appointment");
    expect([again.status, again.body]).toEqual([200, { appointed: false }]);
    const afterAppointment = await state();
    expect(afterAppointment).toEqual({
      ...start,
      engineerEvents: start.engineerEvents! + 1,
      engineers: start.engineers! + 1,
    });

    // O3: a network engineer is no administrator, not even of the own institution.
    for (const [who, actor] of [
      ["teacher", VESNA],
      ["student", ANA],
      ["network engineer", BORIS],
    ] as const) {
      for (const action of [
        "admin-appointment",
        "network-engineer-appointment",
        "network-engineer-revocation",
      ]) {
        const refused = await post(actor, MARKO_ID, action);
        expect([who, action, refused.status, refused.body.code]).toEqual([
          who,
          action,
          403,
          "forbidden",
        ]);
      }
      expect([who, (await list(actor)).status]).toEqual([who, 403]);
    }
    // C-23: another institution's person, nobody and oneself look the same.
    for (const id of [LEA_ID, NOBODY_ID, IVA_ID]) {
      for (const action of ["admin-appointment", "network-engineer-appointment"]) {
        const hidden = await post(IVA, id, action);
        expect([id, action, hidden.status, hidden.body.code]).toEqual([
          id,
          action,
          404,
          "not_found",
        ]);
      }
    }
    for (const id of [LEA_ID, NOBODY_ID]) {
      const hidden = await post(IVA, id, "network-engineer-revocation");
      expect([id, hidden.status, hidden.body.code]).toEqual([id, 404, "not_found"]);
    }
    // Lea, an administrator of fak-b, does not reach Boris of fak-a.
    const foreign = await post(LEA, BORIS_ID, "network-engineer-revocation");
    expect([foreign.status, foreign.body.code]).toEqual([404, "not_found"]);
    expect(await state()).toEqual(afterAppointment);

    const before = await list(IVA);
    expect(before.status).toBe(200);
    expect(before.body.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ personId: IVA_ID, role: "admin" }),
        expect.objectContaining({
          personId: BORIS_ID,
          role: "network_engineer",
          grantedBy: expect.objectContaining({ personId: IVA_ID }),
        }),
      ]),
    );
    const roles = (before.body.entries as { role: string }[]).map((e) => e.role);
    expect(roles.every((role) => role === "admin" || role === "network_engineer")).toBe(true);
    expect((before.body.entries as { personId: string }[]).map((e) => e.personId)).not.toContain(
      LEA_ID,
    );

    const admin = await post(IVA, MARKO_ID, "admin-appointment");
    expect([admin.status, admin.body]).toEqual([200, { appointed: true }]);
    const revoked = await post(IVA, BORIS_ID, "network-engineer-revocation");
    expect([revoked.status, revoked.body]).toEqual([200, { revoked: true }]);
    const twice = await post(IVA, BORIS_ID, "network-engineer-revocation");
    expect([twice.status, twice.body]).toEqual([200, { revoked: false }]);
    expect(await state()).toEqual({
      adminEvents: start.adminEvents! + 1,
      engineerEvents: start.engineerEvents! + 2,
      admins: start.admins! + 1,
      engineers: start.engineers!,
    });
    const events = await exclusive(db, () =>
      db.query<{ kind: string; actor: string; subject: string }>(
        `SELECT kind, actor, subject FROM (
           SELECT kind, actor_id::text AS actor, engineer_id::text AS subject
             FROM audit.network_engineer_event WHERE engineer_id = $2
           UNION ALL
           SELECT kind, actor_id::text, admin_id::text
             FROM audit.institution_admin_event WHERE admin_id = $1
         ) AS event ORDER BY subject, kind`,
        [MARKO_ID, BORIS_ID],
      ),
    );
    // One test transaction: every event has the same time, so they are sorted by person.
    expect(events.rows).toEqual([
      { kind: "appointed", actor: IVA_ID, subject: MARKO_ID },
      { kind: "appointed", actor: IVA_ID, subject: BORIS_ID },
      { kind: "revoked", actor: IVA_ID, subject: BORIS_ID },
    ]);

    // Vesna leaves the faculty: neither office is given to her, and she looks like nobody.
    await withActor(IVA.repeat(43), (tx) =>
      tx.query("SELECT * FROM app.offboard_person($1, 'Izmisljeni odlazak')", [VESNA_ID]),
    );
    const afterLeaving = await state();
    for (const action of ["admin-appointment", "network-engineer-appointment"]) {
      const left = await post(IVA, VESNA_ID, action);
      expect([action, left.status, left.body.code]).toEqual([action, 404, "not_found"]);
    }
    expect(await state()).toEqual(afterLeaving);
  } finally {
    await server?.close();
    await settled(db);
    await db.close();
  }
});
