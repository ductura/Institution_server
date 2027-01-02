// R-13-SRV on the real database: the student and the teacher of the work read the
// same place of a comment through the port, everyone else an unknown work. The
// full matrix is in db/main/tests/540-replay-moments.sql. Every person, document
// and text is invented (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createReplayMoments, type WithActor } from "../../database/index.ts";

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

it("gives the place of a comment to who reads the replay", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    await db.exec("SET CONSTRAINTS ALL DEFERRED");
    const read = createReplayMoments(actingIn(db));
    expect(await read("ana", "doc-a")).toEqual({ status: "ok", comments: [], declarations: [] });
    const saved = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(),
                           0, repeat('a',64), repeat('d',64), repeat('b',64)) AS outcome`,
    );
    expect(saved.rows[0]?.outcome).toBe("reserved");
    const comment = () =>
      db.query<{ id: string }>(
        `SELECT pg_temp.ask('vesna', $$ SELECT collaboration.create_revision_comment('doc-a', 'Izmišljeni komentar.',
         '{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "quote": "a", "prefix": "", "suffix": "", "startHint": 0, "endHint": 1}'::jsonb, 1) $$) AS id`,
      );
    expect((await comment()).rows[0]?.id).toBe("ZD422: invalid input");
    expect(await read("vesna", "doc-a")).toEqual({ status: "ok", comments: [], declarations: [] });
    const requested = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$) AS outcome`,
    );
    expect(requested.rows[0]?.outcome).toBe("requested");
    const submission = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
           id, content_hash)) AS outcome FROM evidence.submission_request WHERE document_id = 'doc-a'`,
    );
    expect(submission.rows[0]?.outcome).toBe("recorded");
    const { rows } = await comment();
    expect(rows[0]!.id).toMatch(/^[0-9a-f-]{36}$/u);
    const seen = await read("ana", "doc-a");
    expect(seen).toMatchObject({
      status: "ok",
      comments: [{ threadId: rows[0]!.id, revision: 1 }],
      declarations: [],
    });
    expect(await read("vesna", "doc-a")).toEqual(seen);
    for (const actor of ["marko", "dora", "tomo"]) {
      expect(await read(actor, "doc-a")).toEqual({ status: "not_found" });
    }
    expect(await read("anon", "doc-a")).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
});
