// SRV-ED-VERZIJA-TOCKA on the real database: the owner names the revision her
// work is at (app.record_revision_point), and the one statement of the
// versions read (app.read_work_versions joined with app.read_work_version_points)
// carries the name to the owner and the teacher; another student reads
// not_found and names nothing. Every person, document and text is invented
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createRevisionPoint,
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

it("names the saved point of the owner and shows it to the owner and the teacher only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const withActor = actingIn(db);
    const point = createRevisionPoint(withActor);
    const list = createWorkVersionsReader(withActor);

    expect(await point("ana", "doc-a", "Prije prve rečenice")).toEqual({
      status: "ok",
      outcome: "no_saved_revision",
    });
    await commit(db, 1, "a", "d", "b");
    await commit(db, 2, "d", "e", "c");
    expect(await point("ana", "doc-a", "Prije preslagivanja Analize")).toEqual({
      status: "ok",
      outcome: "saved",
      revision: 2,
    });
    expect(await point("ana", "doc-a", "Drugi naziv")).toEqual({
      status: "ok",
      outcome: "already_saved",
      revision: 2,
    });
    for (const actor of ["vesna", "dora", "tomo"]) {
      expect(await point(actor, "doc-a", "Tuđa točka")).toEqual({ status: "not_found" });
    }
    expect(await point("anon", "doc-a", "Točka")).toEqual({ status: "unauthenticated" });

    // ARH-S9b: the key answers for the name it was sent with, and only for that one.
    const key = "0f0f0f0f-0000-4000-8000-0000000000ab";
    const kept = { status: "ok", outcome: "already_saved", revision: 2 };
    expect(await point("ana", "doc-a", "Drugi naziv", key)).toEqual(kept);
    expect(await point("ana", "doc-a", "Drugi naziv", key)).toEqual(kept);
    expect(await point("vesna", "doc-a", "Drugi naziv", key)).toEqual({ status: "not_found" });

    const owner = await list("ana", "doc-a", null);
    expect(owner).toMatchObject({
      status: "found",
      versions: [
        { kind: "checkpoint", revision: 2, name: "Prije preslagivanja Analize" },
        { kind: "checkpoint", revision: 1 },
      ],
      nextBeforeRevision: null,
    });
    expect(owner.status === "found" && "name" in owner.versions[1]!).toBe(false);
    expect(await list("vesna", "doc-a", null)).toEqual({
      status: "found",
      versions: [],
      nextBeforeRevision: null,
    });
    expect(
      (
        await db.query<{ outcome: string }>(
          `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$) AS outcome`,
        )
      ).rows[0]?.outcome,
    ).toBe("requested");
    expect(
      (
        await db.query<{ outcome: string }>(
          `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
          (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 2),
          (SELECT content_hash FROM evidence.document_revision WHERE document_id = 'doc-a' AND revision = 2))) AS outcome`,
        )
      ).rows[0]?.outcome,
    ).toBe("recorded");
    const published = await list("ana", "doc-a", null);
    expect(published).toMatchObject({
      status: "found",
      versions: [
        { kind: "submission", revision: 2 },
        { kind: "checkpoint", revision: 2, name: "Prije preslagivanja Analize" },
        { kind: "checkpoint", revision: 1 },
      ],
    });
    expect(await list("vesna", "doc-a", null)).toEqual(published);
    expect(await list("dora", "doc-a", null)).toEqual({ status: "not_found" });
    expect(await list("ana", "doc-a", 2)).toEqual({
      status: "found",
      versions: [{ kind: "checkpoint", revision: 1, savedMinute: expect.any(String) }],
      nextBeforeRevision: null,
    });
  } finally {
    await db.close();
  }
});
