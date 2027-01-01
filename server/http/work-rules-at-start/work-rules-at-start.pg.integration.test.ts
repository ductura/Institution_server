// R-155 on the real database: after the teacher moves the running assignment to another
// evidence profile, the student and the teacher still read the one it started under through
// the port; everyone else an unknown work. The full matrix is in
// db/main/tests/575-work-rules-at-start.sql. Every person, document and text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createWorkRulesAtStart, type WithActor } from "../../database/index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");

function actingIn(db: TestDatabase): WithActor {
  return async (actor, read) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
      return await read({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(
            sql,
            parameters === undefined ? undefined : [...parameters],
          );
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

it("keeps the profile the assignment started under", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    const read = createWorkRulesAtStart(actingIn(db));
    const start = {
      status: "ok",
      documentId: "doc-a",
      rulesVersion: null,
      evidenceProfile: "extended",
    };
    expect(await read("ana", "doc-a")).toEqual(start);
    const { rows } = await db.query<{ version: string }>(
      `SELECT pg_temp.ask('vesna', $$ SELECT institution.publish_assignment_version({z1}, 2, 'Esej', 'Nove upute.',
         'essay', now(), now() + interval '30 days', 'partially_allowed', '{proofreading}'::text[], 'basic', true,
         NULL::integer, NULL::integer) $$) AS version`,
    );
    expect(rows[0]!.version).toBe("3");
    for (const actor of ["ana", "vesna"]) expect(await read(actor, "doc-a")).toEqual(start);
    for (const actor of ["marko", "dora", "tomo"]) {
      expect(await read(actor, "doc-a")).toEqual({ status: "not_found" });
    }
    expect(await read("anon", "doc-a")).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
});
