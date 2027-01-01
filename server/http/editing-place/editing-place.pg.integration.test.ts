// ED-POB-10.a on the real database: the place of the last edit reads back for
// the same work and person, and nobody else reads or changes it. Every person,
// document and block is invented (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createEditingPlaces, type WithActor } from "../../database/index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");

async function setup(db: TestDatabase) {
  await db.exec(
    fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
      fixture("institution"),
    ),
  );
  await db.exec("SET CONSTRAINTS ALL DEFERRED");
}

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

it("reads the kept place back for the same work and person, and for nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const places = createEditingPlaces(actingIn(db));
    const nothing = { status: "ok", place: null, savedAt: null };
    const place = { block: "izmisljeni-odlomak", offset: 12 };

    expect(await places.read("ana", "doc-a")).toEqual(nothing);
    const kept = await places.keep("ana", "doc-a", place);
    expect(kept).toEqual({
      status: "ok",
      place,
      savedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
    expect(await places.read("ana", "doc-a")).toEqual(kept);

    for (const actor of ["vesna", "dora", "tomo"]) {
      expect(await places.read(actor, "doc-a")).toEqual({ status: "not_found" });
      expect(await places.keep(actor, "doc-a", null)).toEqual({ status: "not_found" });
    }
    expect(await places.read("anon", "doc-a")).toEqual({ status: "unauthenticated" });
    expect(await places.read("ana", "nepoznat")).toEqual({ status: "not_found" });
    expect(await places.keep("ana", "doc-a", { block: "a b", offset: 0 })).toEqual({
      status: "invalid",
    });
    expect(await places.read("ana", "doc-a")).toEqual(kept);

    expect(await places.keep("ana", "doc-a", null)).toEqual(nothing);
    expect(await places.read("ana", "doc-a")).toEqual(nothing);
  } finally {
    await db.close();
  }
});
