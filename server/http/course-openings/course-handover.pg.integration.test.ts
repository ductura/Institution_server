// ARH-D4 (plan ARHITEKTURA-ULOGA, O8; decision of the owner, 21. 12. 2026.) acceptance over HTTP on
// hand_over_course in PostgreSQL: (1) a teacher of the course and another institution's
// administrator cannot hand it over (403 and 404, nothing written); (2) a student, a teacher of
// another institution and an unknown person are the same 422; (3) the administrator hands K1 from
// Vesna to Marko, who was never on its team: he reads the work Ana started before, Vesna reads it
// no more, and the trail has one row; (4) the same page sent again is 409, and the present holder
// shown as such is 200 with handedOver false, with no second row; (5) handed back, Vesna reads the
// work again and Marko does not. No membership is written here by hand. The people and K1 are
// those of the shared pgTAP fixture; nothing here is real.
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
const MARKO = "B"; // teacher of K2 only
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const PETRA_ID = "00000000-0000-4000-8000-000000000109"; // teacher in fak-b
const NOBODY_ID = "00000000-0000-4000-8000-00000000dead";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const WORK = "doc-ana-z1";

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
    // Vesna names herself the first holder. Ana started her work on Z1 an hour ago.
    await asActor(VESNA.repeat(43), () =>
      db.query(
        "SELECT institution.set_course_holder($1, (SELECT id FROM person WHERE name = 'vesna'))",
        [K1],
      ),
    );
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id, created_at)
      VALUES ('project-${WORK}', '${FAK_A}', '${Z1}', '${ANA_ID}', now() - interval '1 hour');
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('${WORK}', '${FAK_A}', 'project-${WORK}', '${ANA_ID}', repeat('a', 64));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      VALUES ('${WORK}', '${FAK_A}', 0, '${ANA_ID}', repeat('a', 64));
      SET CONSTRAINTS ALL IMMEDIATE;
      UPDATE institution.course_member SET member_from = member_from - interval '2 hours';`);
    const reads = async (actor: string) =>
      (
        await asActor(actor.repeat(43), () =>
          db.query<{ can: boolean }>("SELECT institution.can('read', $1) AS can", [WORK]),
        )
      ).rows[0]!.can;
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createCourseOpeningRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const handOver = (
      actor: string,
      courseId: string,
      holderId: string,
      expectedHolderId: string | null,
    ) =>
      fetch(`${base}/institution/admin/courses/${courseId}/handover`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ holderId, expectedHolderId }),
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
    expect(await reads(VESNA)).toBe(true);
    expect(await reads(MARKO)).toBe(false);
    expect((await handOver(VESNA, K1, MARKO_ID, VESNA_ID)).status).toBe(403);
    expect((await handOver(LEA, K1, MARKO_ID, VESNA_ID)).status).toBe(404);

    // (2) No teacher of the institution, whoever it is.
    const refused = [];
    for (const holderId of [ANA_ID, PETRA_ID, NOBODY_ID]) {
      const answer = await handOver(IVA, K1, holderId, VESNA_ID);
      const { requestId, ...rest } = (await answer.json()) as Record<string, unknown>;
      expect(requestId).toEqual(expect.any(String));
      refused.push([answer.status, rest]);
    }
    expect(refused[0]![0]).toBe(422);
    expect(refused).toEqual([refused[0], refused[0], refused[0]]);
    expect(await trail()).toBe(0);

    // (3) Iva hands K1 to Marko.
    const done = await handOver(IVA, K1.toUpperCase(), MARKO_ID, VESNA_ID.toUpperCase());
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ courseId: K1, holderId: MARKO_ID, handedOver: true });
    expect(await team()).toEqual(["marko"]);
    expect(await reads(MARKO)).toBe(true);
    expect(await reads(VESNA)).toBe(false);
    expect(await reads(IVA)).toBe(false);
    expect(await trail()).toBe(1);

    // (4) The old page again, then the new one.
    expect((await handOver(IVA, K1, MARKO_ID, VESNA_ID)).status).toBe(409);
    expect((await handOver(IVA, K1, VESNA_ID, null)).status).toBe(409);
    const again = await handOver(IVA, K1, MARKO_ID, MARKO_ID);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ courseId: K1, holderId: MARKO_ID, handedOver: false });
    expect(await trail()).toBe(1);

    // (5) And back.
    expect((await handOver(IVA, K1, VESNA_ID, MARKO_ID)).status).toBe(200);
    expect(await team()).toEqual(["vesna"]);
    expect(await reads(VESNA)).toBe(true);
    expect(await reads(MARKO)).toBe(false);
    expect(await trail()).toBe(2);
  } finally {
    await server?.close();
    await db.close();
  }
});
