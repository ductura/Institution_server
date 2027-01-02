// R-205 on the real database: the student records through the port that a saved
// revision put back a paragraph, and the student and the teacher of the work
// read it with its step; a text the revision does not hold is refused and
// everyone else gets an unknown work. The saved revisions are the ones of
// db/main/tests/589-paragraph-restore.sql, where every rule of the record is.
import { readdirSync, readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createParagraphRestores, type WithActor } from "../../database/index.ts";

const tests = new URL("../../../db/main/tests/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}.inc`, tests), "utf8");
const pgtap = readFileSync(
  new URL(
    readdirSync(tests).find((name) => name.startsWith("589-"))!,
    tests,
  ),
  "utf8",
);
/** The helpers of the pgTAP file: from its first function to its first check. */
const helpers = pgtap.slice(
  pgtap.indexOf("CREATE FUNCTION pg_temp.block"),
  pgtap.indexOf("CREATE FUNCTION pg_temp.restore"),
);
const block = (letter: string) =>
  `00000000-0000-4000-8000-0000000000${letter.charCodeAt(0).toString(16)}`;

function actingIn(db: TestDatabase): WithActor {
  return async (actor, run) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
      return await run({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, parameters && [...parameters]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      // The test database has already rolled a failed call back.
      await db.exec("RESET ROLE");
    }
  };
}

it("records a restored paragraph and names it in the replay", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    await db.exec("SET CONSTRAINTS ALL DEFERRED");
    await db.exec(helpers);
    await db.exec("SELECT pg_temp.commit(1); SELECT pg_temp.commit(2); SELECT pg_temp.commit(3)");
    const { record, read } = createParagraphRestores(actingIn(db));
    const asked = { fromRevision: 1, revision: 3, blockId: block("b") };

    const unsigned = await record("ana", "doc-a", asked);
    expect(unsigned).toEqual({ status: "ok", outcome: "no_matching_revision" });
    await db.exec("SELECT pg_temp.sign(3)");
    for (const actor of ["vesna", "marko", "dora", "tomo"]) {
      expect(await record(actor, "doc-a", asked)).toEqual({ status: "not_found" });
    }
    expect(await read("ana", "doc-a")).toEqual({ status: "ok", restores: [] });
    const recorded = { status: "ok", outcome: "recorded", revision: 3 };
    expect(await record("ana", "doc-a", asked)).toEqual(recorded);
    expect(await record("ana", "doc-a", asked)).toEqual({
      ...recorded,
      outcome: "already_recorded",
    });
    for (const refused of [
      { ...asked, fromRevision: 2 },
      { ...asked, blockId: block("x") },
    ]) {
      expect(await record("ana", "doc-a", refused)).toEqual(unsigned);
    }
    expect(await record("ana", "doc-a", { ...asked, revision: 1 })).toEqual({ status: "invalid" });
    expect(await record("anon", "doc-a", asked)).toEqual({ status: "unauthenticated" });

    expect(await read("vesna", "doc-a")).toEqual({ status: "not_found" });
    expect(
      (
        await db.query<{ outcome: string }>(
          `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$) AS outcome`,
        )
      ).rows[0]?.outcome,
    ).toBe("requested");
    expect(
      (
        await db.query<{ outcome: string }>(
          `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
          (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 3),
          (SELECT content_hash FROM evidence.document_revision WHERE document_id = 'doc-a' AND revision = 3))) AS outcome`,
        )
      ).rows[0]?.outcome,
    ).toBe("recorded");
    for (const actor of ["ana", "vesna"]) {
      expect(await read(actor, "doc-a")).toEqual({
        status: "ok",
        restores: [
          {
            segmentHash: "7".repeat(64),
            revision: 3,
            blockId: block("b"),
            restoredFromRevision: 1,
          },
        ],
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
