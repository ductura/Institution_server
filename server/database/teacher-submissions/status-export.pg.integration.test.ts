// NF-N-IZVOZ-SRV: the export readers on the real migrations (PostgreSQL), with a
// recorded submission of the invented student Ana on Z1, before and after an
// approved extension of her deadline. Who may export, what one row says and
// that every allowed export, and only it, writes a trail row.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import {
  createAssignmentStatusExportReader,
  createCourseStatusExportReader,
  type StatusExportFormat,
} from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z2 = "00000000-0000-4000-8000-0000000000a2";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const ANA = "00000000-0000-4000-8000-000000000104";
const DOCUMENT = '{"nodes":[],"schemaVersion":2}';
const HASH = createHash("sha256").update(DOCUMENT).digest("hex");
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const IVA = "C".repeat(43);
const ANA_TOKEN = "D".repeat(43);

function actorOf(db: Awaited<ReturnType<typeof createTestDatabase>>): WithActor {
  return async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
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
}

it.each([false, true])("exports Z1 and K1 with extension=%s", async (extended) => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_version (
        assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
        ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
      ) VALUES (pg_temp.id('z1'), 3, 'Izmišljeni esej', 'Izmisljeni zadatak.', 'essay', now() - interval '2 days',
                clock_timestamp() - interval '1 minute', 'partially_allowed', '{proofreading}',
                'extended', true, pg_temp.id('vesna'));
      UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      VALUES (pg_temp.id('z1'), 3, pg_temp.id('ana'), pg_temp.id('fak_a'));
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'Ana', 'Šimić');
      RESET ROLE;
    `);
    const ask = async (actor: string, sql: string) =>
      (await db.query<{ value: string }>("SELECT pg_temp.ask($1, $2) AS value", [actor, sql]))
        .rows[0]?.value;
    if (extended) {
      expect(
        await ask(
          "vesna",
          `SELECT earlier_submissions::text FROM institution.extend_assignment_deadline(
            {z1}, {ana}, clock_timestamp() + interval '1 day', 'justified')`,
        ),
      ).toBe("false");
    }
    const { rows } = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call(
        'ana', 'pkg-a', 'demo-request', pg_temp.descriptor(), 0, repeat('a', 64), $1, repeat('b', 64)
      ) AS outcome`,
      [DOCUMENT],
    );
    expect(rows[0]?.outcome).toBe("reserved");
    expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
      "requested",
    );
    expect(
      await ask(
        "ana",
        `SELECT submission_id::text FROM app.record_submission(
          (SELECT id FROM evidence.submission_request), '${HASH}')`,
      ),
    ).toMatch(/^[0-9a-f-]{36}$/);

    const withActor = actorOf(db);
    const trail = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit.status_export_event"))
        .rows[0]?.n;
    const assignment = createAssignmentStatusExportReader(withActor);
    const course = createCourseStatusExportReader(withActor);

    const read = await assignment(VESNA, Z1, "csv");
    expect(read.status).toBe("ok");
    const ana = read.status === "ok" ? read.rows.find((r) => r.studentId === ANA) : undefined;
    expect(ana).toMatchObject({
      assignmentTitle: null,
      givenName: "Ana",
      familyName: "Šimić",
      workState: "submitted",
      afterDeadline: !extended,
    });
    expect(ana?.submittedMinute).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
    expect(ana?.extendedDueAt === null).toBe(!extended);
    expect(await trail()).toBe(1);

    // The relation decides; another teacher, the administrator and a student
    // are forbidden, which is not the same as not_found. None writes a row.
    for (const token of [MARKO, IVA, ANA_TOKEN]) {
      expect(await assignment(token, Z1, "xlsx")).toEqual({ status: "forbidden" });
      expect(await course(token, K1, "xlsx")).toEqual({ status: "forbidden" });
    }
    expect(await assignment(VESNA, Z3, "csv")).toEqual({ status: "not_found" });
    expect(await assignment(VESNA, "00000000-0000-4000-8000-0000000009ff", "csv")).toEqual({
      status: "not_found",
    });
    expect(await assignment(VESNA, "nije-id", "csv")).toEqual({ status: "not_found" });
    expect(await assignment(VESNA, Z1, "pdf" as StatusExportFormat)).toEqual({
      status: "invalid_input",
    });
    expect(await assignment("Z".repeat(43), Z1, "csv")).toEqual({ status: "unauthenticated" });
    expect(await trail()).toBe(1);

    // Marko's Z2 has no student: an empty export, not a refusal.
    expect(await assignment(MARKO, Z2, "csv")).toEqual({ status: "ok", rows: [] });
    expect(await trail()).toBe(2);

    const whole = await course(VESNA, K1.toUpperCase(), "xlsx");
    expect(whole.status).toBe("ok");
    if (whole.status === "ok") {
      expect(new Set(whole.rows.map((r) => r.assignmentTitle))).toEqual(
        new Set(["Izmišljeni esej"]),
      );
      expect(whole.rows.find((r) => r.studentId === ANA)?.workState).toBe("submitted");
    }
    expect(await trail()).toBe(3);
    expect(
      (
        await db.query<{ v: string }>(
          `SELECT string_agg(format || '|' || (assignment_id IS NULL), ',' ORDER BY occurred_at, format) AS v
             FROM audit.status_export_event`,
        )
      ).rows[0]?.v,
    ).toBe("csv|false,csv|false,xlsx|true");
  } finally {
    await db.close();
  }
});

it("orders the rows of an anonymously graded assignment by the shown label", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    // Ten more invented students of K1, with ids in the order of their names, one with an extension.
    await db.exec(`
      SET LOCAL session_replication_role = replica;
      INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
      SELECT ('00000000-0000-4000-8000-0000000e00' || n)::uuid, pg_temp.id('fak_a'), 'https://oidc.example',
             'export-' || n, 'export-' || n || '@example.hr' FROM generate_series(10, 19) n;
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT ('00000000-0000-4000-8000-0000000e00' || n)::uuid, pg_temp.id('fak_a'), 'Osoba', 'Izmišljena ' || n
        FROM generate_series(10, 19) n;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), ('00000000-0000-4000-8000-0000000e00' || n)::uuid, 'student'
        FROM generate_series(10, 19) n;
      INSERT INTO institution.deadline_extension
        (institution_id, assignment_id, student_id, previous_due_at, due_at, reason_id, created_by)
      SELECT pg_temp.id('fak_a'), a.id, '00000000-0000-4000-8000-0000000e0014', v.due_at,
             v.due_at + interval '9 days', 'justified', pg_temp.id('vesna')
        FROM institution.assignment a
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE a.id = pg_temp.id('z1');
      SET LOCAL session_replication_role = origin;
    `);
    const withActor = actorOf(db);
    const exports = [
      () => createAssignmentStatusExportReader(withActor)(VESNA, Z1, "csv"),
      () => createCourseStatusExportReader(withActor)(VESNA, K1, "csv"),
    ];
    const rowsOf = async (read: (typeof exports)[number]) => {
      const answer = await read();
      return answer.status === "ok" ? answer.rows : [];
    };
    const named = await rowsOf(exports[0] as (typeof exports)[number]);
    const ids = named.map((row) => row.studentId).filter((id) => id.includes("-0000000e00"));
    expect(ids).toHaveLength(10);
    expect(named.some((row) => row.extendedDueAt !== null)).toBe(true);

    await withActor(VESNA, (tx) =>
      tx.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [Z1]),
    );
    const labels = new Map(
      (
        await withActor(VESNA, (tx) =>
          tx.query<{ id: string; label: string }>(
            `SELECT student_id::text AS id, shown_id::text AS label
               FROM collaboration.anonymous_grading_shown_ids($1::uuid, $2::uuid[])`,
            [Z1, named.map((row) => row.studentId)],
          ),
        )
      ).rows.map(({ id, label }) => [id, label]),
    );
    const byLabel = [...labels.values()].sort();
    // The labels do not follow the ids (one chance in 12! that they do).
    expect(byLabel).not.toEqual([...labels.keys()].sort().map((id) => labels.get(id)));
    for (const read of exports) {
      const rows = await rowsOf(read);
      expect(rows.map((row) => row.studentId)).toEqual(byLabel);
      for (const row of rows) {
        expect(row).toMatchObject({
          givenName: null,
          familyName: null,
          submittedMinute: null,
          afterDeadline: null,
          extendedDueAt: null,
        });
      }
    }
  } finally {
    await db.close();
  }
});
