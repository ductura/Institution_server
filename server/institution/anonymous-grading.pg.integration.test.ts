// ANON-OCJENJIVANJE-SRV: anonymous grading on the real migrations (PostgreSQL). Vesna turns it
// on for Z1 before the invented student Ana submits; while it is on the teacher's reads of Z1
// (status export of the assignment and of the course, overview, works for download, the header
// of the work the teacher opens) have no names and the named course roster leaves Z1 out; the reveal waits for a published grade and
// then every read has the names again. Every person, text and id is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import {
  createAnonymousGrading,
  createAssignmentStatusExportReader,
  createCourseStatusExportReader,
  createSubmittedWorksReader,
  createTeacherWork,
  type WithActor,
} from "../database/index.ts";

import { readAssignmentOverview, readTeacherRoster } from "./index.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const ANA = "00000000-0000-4000-8000-000000000104";
const DOCUMENT = '{"nodes":[],"schemaVersion":2}';
const HASH = createHash("sha256").update(DOCUMENT).digest("hex");
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const ANA_TOKEN = "D".repeat(43);

type Named = { readonly givenName: string | null; readonly familyName: string | null };
const names = (rows: readonly Named[]) => rows.map((r) => `${r.givenName}|${r.familyName}`);

it("hides the names of Z1 until the course teacher reveals them", async () => {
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
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT p.id, p.institution_id, n.given, n.family
        FROM (VALUES ('ana', 'Ana', 'Šimić'), ('dora', 'Dora', 'Anić')) AS n (name, given, family)
        JOIN person p ON p.name = n.name
      ON CONFLICT (user_id) DO UPDATE SET given_name = excluded.given_name, family_name = excluded.family_name;
      RESET ROLE;
    `);
    const ask = async (actor: string, sql: string) =>
      (await db.query<{ value: string }>("SELECT pg_temp.ask($1, $2) AS value", [actor, sql]))
        .rows[0]?.value;
    const withActor: WithActor = async (token, run) => {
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
    const store = createAnonymousGrading(withActor);
    const exportOf = createAssignmentStatusExportReader(withActor);
    const courseExportOf = createCourseStatusExportReader(withActor);
    const worksOf = createSubmittedWorksReader(withActor);
    const workHeader = createTeacherWork(withActor);
    const workForMasking = createTeacherWork(withActor, { anonymousGrading: "keep" });

    /** What the course teacher is shown as the work doc-a and its author. */
    const shownAs = async (): Promise<{ readonly work: string; readonly student: string }> => {
      const { rows } = await db.query<{ work: string; student: string }>(
        `SELECT pg_temp.ask('vesna',
             $$SELECT shown_id FROM collaboration.shown_work_refs(ARRAY['doc-a'])$$) AS work,
           pg_temp.ask('vesna',
             $$SELECT shown_id::text FROM collaboration.shown_student_refs('${Z1}', ARRAY['${ANA}'::uuid])$$)
             AS student`,
      );
      return rows[0]!;
    };

    // Before any submission the course teacher turns it on; another teacher may not.
    expect(await store.read(VESNA, Z1)).toMatchObject({
      status: "ok",
      view: { state: "off", changedAt: null, changedByName: null, ungradedCount: 0 },
    });
    expect(await store.put(MARKO, Z1, true)).toEqual({ status: "not_found" });
    expect(await store.put(ANA_TOKEN, Z1, true)).toEqual({ status: "not_found" });
    expect(await store.put(VESNA, Z1, true)).toEqual({ status: "ok", changed: true });
    expect(await store.put(VESNA, Z1, true)).toEqual({ status: "ok", changed: false });
    // The second read says also whether a work has started, to the same teachers.
    expect(await store.readSecond(VESNA, Z1)).toMatchObject({
      status: "ok",
      view: { state: "hidden", ungradedCount: 0, worksStarted: true },
    });
    expect(await store.readSecond(ANA_TOKEN, Z1)).toEqual({ status: "not_found" });

    // Ana submits doc-a.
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
    expect(await store.put(VESNA, Z1, false)).toEqual({ status: "conflict" });

    // While hidden: no name in any read of Z1, and the file is ordered by the student id.
    const hiddenExport = await exportOf(VESNA, Z1, "csv");
    expect(hiddenExport.status).toBe("ok");
    const exported = hiddenExport.status === "ok" ? hiddenExport.rows : [];
    expect(exported.length).toBeGreaterThanOrEqual(2);
    expect(new Set(names(exported))).toEqual(new Set(["null|null"]));
    expect(exported.map((r) => r.studentId)).toEqual(exported.map((r) => r.studentId).sort());
    const hiddenCourse = await courseExportOf(VESNA, K1, "csv");
    expect(hiddenCourse.status === "ok" ? new Set(names(hiddenCourse.rows)) : null).toEqual(
      new Set(["null|null"]),
    );
    const overview = await readAssignmentOverview(VESNA, withActor, Z1);
    expect(overview.kind).toBe("ok");
    expect(overview.kind === "ok" ? new Set(names(overview.students)) : null).toEqual(
      new Set(["null|null"]),
    );
    const works = await worksOf(VESNA, Z1);
    expect(works.status).toBe("read");
    expect(works.status === "read" ? new Set(names(works.students)) : null).toEqual(
      new Set(["null|null"]),
    );
    // The header of the work the teacher opens to grade it (teacher.work.get) opens by the label
    // of the work and has no name; only the assistant's masking of names still reads it, to hide
    // it from the provider. The real id answers like an id that names nothing.
    const label = await shownAs();
    expect(label.work).not.toBe("doc-a");
    expect(label.student).not.toBe(ANA);
    expect(await workHeader.get(VESNA, label.work)).toMatchObject({
      status: "ok",
      work: { documentId: label.work, studentId: label.student, studentName: null },
    });
    for (const reader of [workHeader, workForMasking]) {
      expect(await reader.get(VESNA, "doc-a")).toEqual({ status: "not_found" });
      expect(await reader.get(VESNA, "doc-none")).toEqual({ status: "not_found" });
    }
    expect(await workForMasking.get(VESNA, label.work)).toMatchObject({
      status: "ok",
      work: { studentName: "Ana Šimić" },
    });
    const roster = await readTeacherRoster(VESNA, withActor, K1);
    expect(roster.kind).toBe("ok");
    const rosterStudents = roster.kind === "ok" ? roster.students : [];
    expect(rosterStudents.find((s) => s.studentId === ANA)).toMatchObject({
      givenName: "Ana",
      familyName: "Šimić",
      assignments: [],
    });

    // The reveal waits for a published grade, then is recorded with who and when.
    expect(await store.reveal(VESNA, Z1)).toEqual({ status: "conflict" });
    expect(await store.read(VESNA, Z1)).toMatchObject({ view: { ungradedCount: 1 } });
    expect(
      await ask(
        "vesna",
        `SELECT created::text FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.')`,
      ),
    ).toBe("true");
    expect(
      await ask("vesna", "SELECT collaboration.put_work_grade('doc-a', '4', NULL, true)::text"),
    ).toBe("true");
    expect(await store.reveal(MARKO, Z1)).toEqual({ status: "not_found" });
    expect(await store.reveal(VESNA, Z1)).toEqual({ status: "ok", changed: true });
    expect(await store.reveal(VESNA, Z1)).toEqual({ status: "ok", changed: false });
    const revealed = await store.read(VESNA, Z1);
    expect(revealed).toMatchObject({ status: "ok", view: { state: "revealed", ungradedCount: 0 } });
    expect(revealed.status === "ok" ? revealed.view.changedAt : null).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
    );

    // After the reveal the names are back everywhere.
    const shownExport = await exportOf(VESNA, Z1, "csv");
    expect(shownExport.status === "ok" ? names(shownExport.rows) : null).toContain("Ana|Šimić");
    const shownOverview = await readAssignmentOverview(VESNA, withActor, Z1);
    expect(shownOverview.kind === "ok" ? names(shownOverview.students) : null).toContain(
      "Ana|Šimić",
    );
    const shownWorks = await worksOf(VESNA, Z1);
    expect(shownWorks.status === "read" ? names(shownWorks.students) : null).toContain("Ana|Šimić");
    // The text of the submission comes with its minute and its citation style (DAN-1678).
    const anaWork =
      shownWorks.status === "read" ? shownWorks.students.find((s) => s.studentId === ANA) : null;
    expect(anaWork?.work).toMatchObject({
      submitted: true,
      submission: { requestedMinute: expect.any(String), citationStyle: "fpzg" },
    });
    expect(await workHeader.get(VESNA, "doc-a")).toMatchObject({
      status: "ok",
      work: { studentName: "Ana Šimić" },
    });
    const shownRoster = await readTeacherRoster(VESNA, withActor, K1);
    const anaEntry =
      shownRoster.kind === "ok" ? shownRoster.students.find((s) => s.studentId === ANA) : undefined;
    expect(anaEntry?.assignments.map((a) => a.assignmentId)).toContain(Z1);
  } finally {
    await db.close();
  }
});
