import pg from "pg";
import { expect, it } from "vitest";

import { createRevisionPoint, createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import { inOneTransaction, insertWorld, newWorld, removeWorld } from "./work-ref-fixture.ts";

const ADMIN_URL = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The revision point rollback test runs only against a loopback database.",
);

it("rolls back a point on the wrong revision and keeps the current revision available to its owner", async () => {
  const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
  const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });
  const point = createRevisionPoint(createWithActor(app));
  const world = newWorld();
  const work = world.scene("point-rollback");

  const advance = (revision: number, hash: string) =>
    inOneTransaction(admin, async (client) => {
      await client.query("SET LOCAL ROLE ductus_evidence");
      await client.query(
        `INSERT INTO evidence.document_revision
           (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, $3::bigint, $3::bigint - 1, $4, $5)`,
        [work.document, world.institution, revision, world.student.id, hash],
      );
      await client.query(
        `UPDATE evidence.document SET current_revision = $3, current_content_hash = $4
          WHERE id = $1 AND institution_id = $2`,
        [work.document, world.institution, revision, hash],
      );
    });
  const savedPoints = async () =>
    (
      await admin.query<{ revision: string; name: string }>(
        `SELECT revision::text AS revision, name FROM evidence.revision_point
          WHERE document_id = $1 AND institution_id = $2 ORDER BY revision`,
        [work.document, world.institution],
      )
    ).rows;

  try {
    await insertWorld(admin, world, [work]);
    await advance(1, "b".repeat(64));
    const first = { revision: "1", name: "Prije prve dorade" };
    const second = { revision: "2", name: "Prije sljedeće dorade" };
    expect(await point(world.student.token, work.document, first.name, undefined, 1)).toEqual({
      status: "ok",
      outcome: "saved",
      revision: 1,
    });

    await advance(2, "c".repeat(64));
    expect(
      await point(world.student.token, work.document, "Zastarjela točka", undefined, 1),
    ).toEqual({
      status: "invalid",
    });
    expect(await savedPoints()).toEqual([first]);

    for (const expectedRevision of [1, 2]) {
      expect(
        await point(world.teacher.token, work.document, "Tuđa točka", undefined, expectedRevision),
      ).toEqual({
        status: "not_found",
      });
    }
    expect(await point(world.student.token, work.document, second.name, undefined, 2)).toEqual({
      status: "ok",
      outcome: "saved",
      revision: 2,
    });
    expect(await point(world.student.token, work.document, "Drugi naziv", undefined, 2)).toEqual({
      status: "ok",
      outcome: "already_saved",
      revision: 2,
    });
    expect(await savedPoints()).toEqual([first, second]);
  } finally {
    try {
      await app.end();
      await removeWorld(admin, world, [work]);
    } finally {
      await admin.end();
    }
  }
});
