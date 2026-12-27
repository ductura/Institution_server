// ED-POB-54-SRV on the real database: the owner writes, changes and deletes
// her note on a named version (collaboration.set_version_note) and reads it
// back; the teacher of the assignment, a teacher of another course and another
// student get not_found and change nothing, and the versions list the teacher
// reads stays as it was. After leaving the course she only deletes her note. Every person, document and text is invented
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createRevisionPoint,
  createVersionNotes,
  createWorkVersionsReader,
  type WithActor,
} from "../../database/index.ts";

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

async function commit(db: TestDatabase, revision: number, from: string, to: string, hash: string) {
  const predecessor = revision > 1 ? `repeat('${["b", "c"][revision - 2]}', 64)` : "NULL";
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'request-${revision}',
       pg_temp.descriptor(p_segment => 'segment-a-${revision}', p_sequence_from => ${revision},
                          p_sequence_to => ${revision}, p_hash => repeat('${hash}', 64),
                          p_predecessor => ${predecessor}),
       ${revision - 1}, repeat('${from}', 64), repeat('${to}', 64), repeat('${hash}', 64)) AS outcome`,
  );
  expect(rows[0]?.outcome).toBe("reserved");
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

it("keeps the student's note on a named version for her alone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const withActor = actingIn(db);
    const point = createRevisionPoint(withActor);
    const versions = createWorkVersionsReader(withActor);
    const notes = createVersionNotes(withActor);
    const page = (...found: [number, string][]) => ({
      status: "ok",
      notes: found.map(([revision, note]) => ({ revision, note })),
      nextBeforeRevision: null,
    });

    await commit(db, 1, "a", "d", "b");
    expect(await point("ana", "doc-a", "Prije Analize")).toMatchObject({ revision: 1 });
    await commit(db, 2, "d", "e", "c");
    const seen = await versions("vesna", "doc-a", null);

    // Revision 2 is saved and has no name, so it takes no note.
    expect(await notes.set("ana", "doc-a", 2, "Bez naziva")).toEqual({ status: "not_found" });
    expect(await notes.list("ana", "doc-a", null)).toEqual(page());
    expect(await notes.set("ana", "doc-a", 1, "Prvi red.\nDrugi red.")).toEqual({ status: "ok" });
    expect(await notes.list("ana", "doc-a", null)).toEqual(page([1, "Prvi red.\nDrugi red."]));

    expect(await notes.set("ana", "doc-a", 2, null)).toEqual({ status: "ok" });

    for (const actor of ["vesna", "dora", "tomo"]) {
      expect(await notes.list(actor, "doc-a", null)).toEqual({ status: "not_found" });
      for (const note of ["Tuđa bilješka", null]) {
        expect(await notes.set(actor, "doc-a", 1, note)).toEqual({ status: "not_found" });
      }
    }
    expect(await notes.list("anon", "doc-a", null)).toEqual({ status: "unauthenticated" });
    expect(await notes.set("anon", "doc-a", 1, "Uvod")).toEqual({ status: "unauthenticated" });
    expect(await versions("vesna", "doc-a", null)).toEqual(seen);

    expect(await notes.set("ana", "doc-a", 1, "Novi tekst")).toEqual({ status: "ok" });
    expect(await notes.list("ana", "doc-a", 2)).toEqual(page([1, "Novi tekst"]));
    expect(await notes.list("ana", "doc-a", 1)).toEqual(page());
    for (let i = 0; i < 2; i += 1) {
      expect(await notes.set("ana", "doc-a", 1, null)).toEqual({ status: "ok" });
      expect(await notes.list("ana", "doc-a", null)).toEqual(page());
    }

    expect(await notes.set("ana", "doc-a", 1, "Zadnja")).toEqual({ status: "ok" });
    await db.exec(`UPDATE institution.course_member SET member_to = now()
                    WHERE user_id = pg_temp.id('ana') AND member_to IS NULL`);
    expect(await notes.list("ana", "doc-a", null)).toEqual({ status: "not_found" });
    expect(await notes.set("ana", "doc-a", 1, "Izmjena")).toEqual({ status: "not_found" });
    expect(await notes.set("ana", "doc-a", 2, null)).toEqual({ status: "not_found" });
    expect(await notes.set("ana", "doc-a", 1, null)).toEqual({ status: "ok" });
    const { rows } = await db.query("SELECT 1 FROM collaboration.version_note");
    expect(rows).toEqual([]);
    expect(await notes.set("ana", "doc-a", 1, null)).toEqual({ status: "not_found" });
  } finally {
    await db.close();
  }
});
