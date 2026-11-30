// FUN-ASISTENT-POVRATNA-SRV2 (Daniel 29. 11. 2026., FUN2-P4): the routes
// teacher.practice-feedback.get and .put as the real caller of the real RPCs of
// migration 20261221150000 on PostgreSQL. The fixture institution of
// db/main/tests: Vesna teacher of K1, Marko teacher of K2, Ana a student of K1,
// Tomo a student of K3 at fak-b. P1 is an invented practice assignment of K1,
// Z1 a regular one. One rollback-only transaction; every person is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createPracticeFeedbackSwitchRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const ANA = "D".repeat(43);
const TOMO = "J".repeat(43);
const P1 = "00000000-0000-4000-8000-0000000304e1";

it("only the course teacher reads and switches the feedback, only on a practice assignment", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(institution);
    await db.exec(`
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
      SELECT '${P1}'::uuid, c.id, c.institution_id, 1, pg_temp.id('vesna'), true
      FROM institution.course c WHERE c.id = pg_temp.id('k1');
      INSERT INTO institution.assignment_version (
        assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
        evidence_profile, import_allowed, created_by
      ) VALUES ('${P1}', 1, 'Izmišljena vježba', 'Upute za izmišljenu vježbu.', 'essay', now(),
                now() + interval '30 days', 'partially_allowed', '{}', 'basic', true, pg_temp.id('vesna'));
    `);
    const z1 = (await db.query<{ id: string }>("SELECT pg_temp.id('z1')::text AS id")).rows[0]!.id;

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
      routes: createPracticeFeedbackSwitchRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/teacher/assignments`;
    const call = async (token: string, assignment: string, enabled?: boolean) => {
      const got = await fetch(`${base}/${assignment}/practice-feedback`, {
        method: enabled === undefined ? "GET" : "PUT",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          cookie: `__Host-ductus_session=${token}`,
          ...(enabled === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(enabled === undefined ? {} : { body: JSON.stringify({ enabled }) }),
      });
      const body = (await got.json()) as Record<string, unknown>;
      return got.status === 200
        ? { status: 200, ...body }
        : { status: got.status, code: body["code"] };
    };
    const trail = async () =>
      (
        await db.query<{ v: string }>(
          // One transaction: every row has the same now(), so the order is by value.
          `SELECT coalesce(string_agg(enabled::text, ',' ORDER BY enabled DESC), 'none') AS v
             FROM audit.assistant_practice_feedback_event WHERE assignment_id = $1::uuid`,
          [P1],
        )
      ).rows[0]!.v;
    const column = async () =>
      (
        await db.query<{ v: boolean }>(
          "SELECT practice_feedback_enabled AS v FROM institution.assignment WHERE id = $1::uuid",
          [P1],
        )
      ).rows[0]!.v;

    // Off by default.
    expect(await call(VESNA, P1)).toEqual({ status: 200, enabled: false });
    // Nobody but the course teacher reads or sets it: the same 404 as an unknown id.
    for (const token of [MARKO, ANA, TOMO]) {
      expect(await call(token, P1)).toEqual({ status: 404, code: "not_found" });
      expect(await call(token, P1, true)).toEqual({ status: 404, code: "not_found" });
    }
    expect(await call(VESNA, "00000000-0000-4000-8000-0000000304ef")).toEqual({
      status: 404,
      code: "not_found",
    });
    expect(await column()).toBe(false);
    expect(await trail()).toBe("none");
    // A regular assignment of the same teacher is 422 on both routes.
    expect(await call(VESNA, z1)).toEqual({ status: 422, code: "invalid_input" });
    expect(await call(VESNA, z1, true)).toEqual({ status: 422, code: "invalid_input" });
    // On, the same again writes nothing, then off; each change is in the trail.
    expect(await call(VESNA, P1.toUpperCase(), true)).toEqual({ status: 200, enabled: true });
    expect(await trail()).toBe("true");
    expect(await call(VESNA, P1, true)).toEqual({ status: 200, enabled: true });
    expect(await trail()).toBe("true");
    expect(await call(VESNA, P1)).toEqual({ status: 200, enabled: true });
    expect(await column()).toBe(true);
    expect(await call(VESNA, P1, false)).toEqual({ status: 200, enabled: false });
    expect(await trail()).toBe("true,false");
    // No session is 401.
    expect(await call("x".repeat(43), P1)).toEqual({ status: 401, code: "unauthorized" });
  } finally {
    await server?.close();
    await db.close();
  }
});
