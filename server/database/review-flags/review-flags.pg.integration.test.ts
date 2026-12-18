// The facts of the review flags against the migrated catalogue of the main database
// (IDE-F3-SRV-ZASTAVICE-PRAGOVI): the teacher of the course reads the work's facts, the
// faculty's threshold of pasted_unknown and one entry per student of the assignment; the
// owner, a teacher of another course and another institution read not_found; no session
// is unauthenticated; nothing is written to the access log. Every person is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";

import type { WithActor } from "../index.ts";
import { createReviewFlagsReader } from "./index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", fixtures), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", fixtures), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);

// Tokens of the shared fixture: one letter per person in the order of their ids.
const TOKEN = { vesna: "A", marko: "B", iva: "C", ana: "D", petra: "I" } as const;
const token = (name: keyof typeof TOKEN) => TOKEN[name].repeat(43);

it("reads the facts of a work and of its class for the teacher only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec(evidence);
    const withActor: WithActor = async (sessionToken, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [sessionToken]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const read = createReviewFlagsReader(withActor);

    // Ana records 900 typed and 100 pasted characters and one burst of rhythm.
    for (const [kind, characters] of [
      ["typed", 900],
      ["pasted_unknown", 100],
    ] as const) {
      await withActor(token("ana"), (tx) =>
        tx.query("SELECT app.work_origin_record('doc-a', $1, $2)", [kind, characters]),
      );
    }
    await withActor(token("ana"), (tx) =>
      tx.query("SELECT app.input_rhythm_record('doc-a', $1::integer[])", [[100, 200, 300]]),
    );

    await expect(read(token("vesna"), "doc-a")).resolves.toEqual({
      status: "ok",
      own: { pastedPercent: 10, medianGapMs: 200, changes: 2 },
      pastedThresholdPercent: null,
      classmates: [{ pastedPercent: 10, medianGapMs: 200, changes: 2 }],
    });
    for (const name of ["ana", "marko", "petra"] as const) {
      await expect(read(token(name), "doc-a")).resolves.toEqual({ status: "not_found" });
    }
    await expect(read(token("vesna"), "nepoznati-rad")).resolves.toEqual({ status: "not_found" });
    await expect(read("X".repeat(43), "doc-a")).resolves.toEqual({ status: "unauthenticated" });

    // The administrator sets the faculty's threshold of pasted_unknown.
    await withActor(token("iva"), (tx) =>
      tx.query("SELECT app.origin_threshold_put('pasted_unknown', 5, 'soft')"),
    );
    // Four more invented students of K1, each with a work of Z1; three record text.
    await db.exec(`
      CREATE TEMP TABLE extra AS
      SELECT n, ('00000000-0000-4000-8000-0000000002' || lpad(n::text, 2, '0'))::uuid AS id
        FROM generate_series(1, 4) n;
      INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
      SELECT id, pg_temp.id('fak_a'), 'https://issuer.test', 'demo-flags-' || n, 'demo-flags-' || n || '@fak-a.example'
        FROM extra;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), id, 'student' FROM extra;
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      SELECT 'project-flags-' || n, pg_temp.id('fak_a'), pg_temp.id('z1'), id FROM extra;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      SELECT 'doc-flags-' || n, pg_temp.id('fak_a'), 'project-flags-' || n, id, pg_temp.h('a') FROM extra;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT 'doc-flags-' || n, pg_temp.id('fak_a'), 0, id, pg_temp.h('a') FROM extra;
      SET CONSTRAINTS ALL IMMEDIATE;
      INSERT INTO evidence.origin_change (institution_id, assignment_id, student_id, kind, characters)
      SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), id, 'typed', 100 * n FROM extra WHERE n <= 3;
    `);
    const result = await read(token("vesna"), "doc-a");
    expect(result).toMatchObject({ status: "ok", pastedThresholdPercent: 5 });
    if (result.status !== "ok") throw new Error("not ok");
    // Ana and the four: the student without text has no measure but is still listed.
    expect(result.classmates).toHaveLength(5);
    expect(result.classmates.filter((c) => c.changes === 1)).toHaveLength(3);
    expect(result.classmates.filter((c) => c.changes === null)).toHaveLength(1);

    const logged = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit.access_log WHERE document_id LIKE 'doc-%'",
    );
    expect(logged.rows[0]!.n).toBe(0);
  } finally {
    await db.close();
  }
});
