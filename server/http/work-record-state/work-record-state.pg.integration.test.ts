// R-203 on the real database: the student and the teacher of the work read the
// state of its record through the port, everyone else an unknown work. Every
// state is in db/main/tests/592-work-record-state.sql. All data is invented
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createWorkRecordState, type WithActor } from "../../database/index.ts";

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

it("gives the state of the record to who reads the work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    await db.exec("SET CONSTRAINTS ALL DEFERRED");
    const read = createWorkRecordState(actingIn(db));
    for (const actor of ["ana", "vesna"]) {
      expect(await read(actor, "doc-a")).toEqual({
        status: "ok",
        state: "not_submitted",
        affected: null,
      });
    }
    for (const actor of ["marko", "dora", "tomo"]) {
      expect(await read(actor, "doc-a")).toEqual({ status: "not_found" });
    }
    expect(await read("anon", "doc-a")).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
});
