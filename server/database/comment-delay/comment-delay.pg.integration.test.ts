import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createCommentDelay } from "./comment-delay.ts";

// V11-RUNDA-PREDANE: the review state names the submitted revisions of the
// work against the migrated database, not a mock: the real get_work_review,
// app.teacher_work_get and app.teacher_submission_history decide. Ana (student
// of K1) submits doc-a at revision 1, Vesna (teacher of K1) reviews it, and Ana's
// text then moves on to revision 3 without a new submission: the submitted
// revisions stay [1], so a round never reaches the text written after it. Every
// person and text is invented.
const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");
const document =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmišljeni tekst.","type":"text"}],"id":"a0000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';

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

it("names the submitted revisions to the teacher and not the text written after the submission", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    const committed = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'zahtjev-a', pg_temp.descriptor(), 0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
      [document],
    );
    expect(committed.rows[0]?.outcome).toBe("reserved");
    const recorded = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
         'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
         '00000000-0000-4000-8000-0000000000d1', 'pkg-a', repeat('b', 64), $1::text)) AS outcome`,
      [document],
    );
    expect(recorded.rows[0]?.outcome).toBe("recorded");

    const delay = createCommentDelay(actingIn(db));
    // Written, not submitted: no submitted revision yet.
    expect(await delay.reviewState("vesna", "doc-a")).toEqual({
      status: "ok",
      reviewedRevision: null,
      reviewedAt: null,
      currentRevision: 1,
      submittedRevisions: [],
    });

    const requested = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', 'SELECT outcome FROM app.request_submission(''doc-a'', 1)') AS outcome`,
    );
    expect(requested.rows[0]?.outcome).toBe("requested");
    const submitted = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
        (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha($1))) AS outcome`,
      [document],
    );
    expect(submitted.rows[0]?.outcome).toBe("recorded");
    const marked = await delay.markReviewed("vesna", "doc-a");
    expect(marked).toMatchObject({ status: "ok", reviewedRevision: 1 });
    const reviewedAt = marked.status === "ok" ? marked.reviewedAt : "none";

    // The live text moves on past the submission (revisions 2 and 3), none submitted.
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      SELECT 'doc-a', institution_id, r, r - 1, principal_id, current_content_hash
        FROM evidence.document, generate_series(2, 3) r WHERE id = 'doc-a';
      UPDATE evidence.document SET current_revision = 3 WHERE id = 'doc-a';
      RESET ROLE;`);
    expect(await delay.reviewState("vesna", "doc-a")).toEqual({
      status: "ok",
      reviewedRevision: 1,
      // SRV-V21-REVIEWEDAT: the instant read back is the one the mark stored.
      reviewedAt,
      currentRevision: 3,
      submittedRevisions: [1],
    });

    // ARH-C1: the seen revision is marked, never a newer one, and the mark never goes back.
    expect(await delay.markReviewed("vesna", "doc-a", 2)).toMatchObject({ reviewedRevision: 2 });
    expect(await delay.markReviewed("vesna", "doc-a", 1)).toMatchObject({ reviewedRevision: 2 });
    expect(await delay.markReviewed("vesna", "doc-a", 4)).toEqual({ status: "conflict" });

    // Nobody but a teacher of the work learns anything (one not_found, C-23).
    for (const actor of ["ana", "marko", "petra", "tomo"]) {
      expect(await delay.reviewState(actor, "doc-a")).toEqual({ status: "not_found" });
      expect(await delay.markReviewed(actor, "doc-a", 1)).toEqual({ status: "not_found" });
    }
    expect(await delay.reviewState("vesna", "doc-nepostojeci")).toEqual({ status: "not_found" });
    expect(await delay.reviewState("anon", "doc-a")).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
});
