// R-8 on the real database: a student checks a source of a course work through the
// port, the teacher of the course reads the check, a teacher cannot add one, and everyone
// else gets an unknown work. The full matrix is in db/main/tests/577-source-check.sql.
// Every person, document and source is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createSourceChecks, type WithActor } from "../../database/index.ts";

const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");

// The handle wraps each query in a savepoint of its rollback-only transaction, so a
// refused call leaves the next one usable.
function actingIn(db: TestDatabase): WithActor {
  return async (actor, read) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await read({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, [...(parameters ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

it("records a check of the student's source and shows it to the teacher", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    const record = {
      id: SOURCE,
      type: "book",
      year: 2026,
      title: "Izmišljeni priručnik",
      place: "Zagreb",
      publisher: "Naklada Zeleni oblak",
      authors: [{ kind: "organization", name: "Izmišljeno društvo" }],
    };
    const { rows } = await db.query<{ saved: string }>(
      `SELECT pg_temp.ask('ana', format($$ SELECT 'ok' FROM institution.save_work_source({z1}, %L::jsonb) $$,
         $1::text)) AS saved`,
      [JSON.stringify(record)],
    );
    expect(rows[0]?.saved).toBe("ok");
    const checks = createSourceChecks(actingIn(db));
    expect(await checks.subject("ana", "doc-a", SOURCE)).toEqual({
      status: "ok",
      record,
      doi: null,
    });
    const recorded = await checks.record("ana", "doc-a", SOURCE, "found", "concern");
    expect(recorded).toMatchObject({ status: "ok", check: { outcome: "found" } });
    if (recorded.status !== "ok") return;
    const listed = { status: "ok", documentId: "doc-a", checks: [recorded.check] };
    for (const actor of ["ana", "vesna"]) expect(await checks.list(actor, "doc-a")).toEqual(listed);
    for (const actor of ["marko", "dora", "tomo"]) {
      expect(await checks.list(actor, "doc-a")).toEqual({ status: "not_found" });
    }
    expect(await checks.record("vesna", "doc-a", SOURCE, "weak", null)).toEqual({
      status: "not_found",
    });
    expect(await checks.record("ana", "doc-a", SOURCE, "weak", "concern")).toEqual({
      status: "invalid_input",
    });
    expect(await checks.list("anon", "doc-a")).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
});
