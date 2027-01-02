// OC-60 on the real database: the teacher of the work links a change between
// two versions to a criterion, replaces and removes the link and reads it back
// for exactly that pair; the student, a teacher of another course and another
// student get not_found, and the versions list stays as it was. Every person,
// document and text is invented (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createChangeCriteria,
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

it("keeps the teacher's links between changes and criteria for her alone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const withActor = actingIn(db);
    const versions = createWorkVersionsReader(withActor);
    const criteria = createChangeCriteria(withActor);
    const link = (
      blockId: string,
      criterionId: string | null,
      fromRevision = 1,
      toRevision = 2,
    ) => ({
      fromRevision,
      toRevision,
      blockId,
      criterionId,
    });
    const page = (...found: [string, string][]) => ({
      status: "ok",
      documentId: "doc-a",
      rubricVersion: 0,
      links: found.map(([blockId, criterionId]) => ({ blockId, criterionId })),
    });
    const kept = { status: "ok", rubricVersion: 0 };

    await commit(db, 1, "a", "d", "b");
    await commit(db, 2, "d", "e", "c");
    await commit(db, 3, "e", "f", "f");
    expect(await criteria.list("vesna", "doc-a", 1, 2)).toEqual({ status: "not_found" });
    expect(await criteria.set("vesna", "doc-a", link("blok-1", "sources"))).toEqual({
      status: "not_found",
    });
    const requested = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$)
         AS outcome`,
    );
    expect(requested.rows[0]?.outcome).toBe("requested");
    const recorded = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
                id, content_hash)) AS outcome
         FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 3`,
    );
    expect(recorded.rows[0]?.outcome).toBe("recorded");
    const seen = await versions("vesna", "doc-a", null);

    expect(await criteria.list("vesna", "doc-a", 1, 2)).toEqual(page());
    expect(await criteria.set("vesna", "doc-a", link("blok-2", "method"))).toEqual(kept);
    expect(await criteria.set("vesna", "doc-a", link("blok-1", "sources"))).toEqual(kept);
    expect(await criteria.list("vesna", "doc-a", 1, 2)).toEqual(
      page(["blok-1", "sources"], ["blok-2", "method"]),
    );
    // Another pair has no links, and a block keeps one criterion.
    expect(await criteria.list("vesna", "doc-a", 1, 3)).toEqual(page());
    expect(await criteria.set("vesna", "doc-a", link("blok-1", "language"))).toEqual(kept);
    expect(await criteria.set("vesna", "doc-a", link("blok-2", null))).toEqual(kept);
    expect(await criteria.list("vesna", "doc-a", 1, 2)).toEqual(page(["blok-1", "language"]));

    for (const [from, to] of [
      [2, 2],
      [2, 1],
    ] as const) {
      expect(await criteria.list("vesna", "doc-a", from, to)).toEqual({ status: "invalid" });
      expect(await criteria.set("vesna", "doc-a", link("blok-1", "sources", from, to))).toEqual({
        status: "invalid",
      });
    }
    // A version that does not exist and a criterion outside the rubric are one not_found.
    expect(await criteria.list("vesna", "doc-a", 1, 9)).toEqual({ status: "not_found" });
    expect(await criteria.set("vesna", "doc-a", link("blok-1", "sources", 1, 9))).toEqual({
      status: "not_found",
    });
    expect(await criteria.set("vesna", "doc-a", link("blok-1", "ocjena"))).toEqual({
      status: "not_found",
    });

    for (const [actor, status] of [
      ["ana", "not_found"],
      ["dora", "not_found"],
      ["tomo", "not_found"],
      ["anon", "unauthenticated"],
    ] as const) {
      expect(await criteria.list(actor, "doc-a", 1, 2)).toEqual({ status });
      for (const criterionId of ["sources", null]) {
        expect(await criteria.set(actor, "doc-a", link("blok-1", criterionId))).toEqual({ status });
      }
    }
    expect(await criteria.list("vesna", "doc-nema", 1, 2)).toEqual({ status: "not_found" });
    expect(await criteria.list("vesna", "doc-a", 1, 2)).toEqual(page(["blok-1", "language"]));
    expect(await versions("vesna", "doc-a", null)).toEqual(seen);
  } finally {
    await db.close();
  }
});
