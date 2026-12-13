// The notes beside a passage of a submitted revision over HTTP on PostgreSQL
// (SRV-PREDANO-5): the routes, the port and the RPCs of 20261223510000
// together. A teacher lists and changes their own notes with the rev; a stale
// rev is 409; the student of the work reads only the confirmed notes of a
// feedback kind, never a personal note or a draft; another student, another
// teacher and a person of another institution get 404. A new note on a work
// that was never submitted is 404 before anything is written. The rules
// themselves are pgTAP's, db/main/tests/361-teacher-text-note.sql. All values
// are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createTeacherPrivateNotesRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const ANCHOR = {
  nodeId: "aaaaaaaa-0000-4000-8000-000000000001",
  quote: "Izvor",
  prefix: "",
  suffix: " je",
  startHint: 0,
  endHint: 5,
};

it("keeps personal notes and drafts from the student, over HTTP on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000000a',
              '00000000-0000-4000-8000-000000000102', 'teacher', now() - interval '1 day')`);
    // Three notes of Vesna on revision 1, written as create_text_note would after the quote check.
    await db.exec(`
      INSERT INTO collaboration.teacher_text_note
        (institution_id, document_id, assignment_id, owner_id, author_id, revision, kind, state, anchor, body, created_at)
      SELECT a.institution_id, 'doc-a', a.id, d.principal_id, '00000000-0000-4000-8000-000000000101', 1, k, s,
             '${JSON.stringify(ANCHOR)}'::jsonb, b, now() + n * interval '1 second'
        FROM (VALUES ('personal', 'confirmed', 'Izmišljeno osobno.', 1),
                     ('must', 'draft', 'Izmišljeni nacrt.', 2),
                     ('sugg', 'confirmed', 'Izmišljeni prijedlog.', 3)) AS v (k, s, b, n)
       CROSS JOIN LATERAL collaboration.document_scope('doc-a') d
        JOIN institution.assignment a ON a.id = d.assignment_id AND a.institution_id = d.institution_id
       ORDER BY n`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(sql: string, args?: readonly unknown[]) {
              const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createTeacherPrivateNotesRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const write = (token: string) => ({
        cookie: cookie(token),
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      });
      const teacherList = (token: string, revision = 1) =>
        fetch(`${base}/teacher/works/${WORK}/revisions/${revision}/text-notes`, {
          headers: { cookie: cookie(token) },
        });
      const studentList = (token: string, revision = 1) =>
        fetch(`${base}/student/works/${WORK}/revisions/${revision}/text-notes`, {
          headers: { cookie: cookie(token) },
        });
      type Note = { id: string; kind: string; state: string; text: string; rev: number };
      const notesOf = async (response: Response) =>
        ((await response.json()) as { notes: Note[] }).notes;

      const mine = await notesOf(await teacherList(TEACHER));
      expect(mine.map((n) => [n.kind, n.state, n.rev])).toEqual([
        ["personal", "confirmed", 1],
        ["must", "draft", 1],
        ["sugg", "confirmed", 1],
      ]);
      expect(await notesOf(await teacherList(OTHER_TEACHER))).toEqual([]);
      expect(await notesOf(await teacherList(TEACHER, 2))).toEqual([]);

      // The student: the confirmed suggestion only, no state and no author.
      const shown = await studentList(STUDENT);
      expect(shown.status).toBe(200);
      const studentNotes = await notesOf(shown);
      expect(studentNotes.map((n) => n.text)).toEqual(["Izmišljeni prijedlog."]);
      expect(Object.keys(studentNotes[0]!).sort()).toEqual([
        "anchor",
        "id",
        "kind",
        "text",
        "updatedAt",
      ]);

      // Confirming the draft with its rev; the same rev again is a conflict.
      const draft = mine[1]!;
      const patch = (token: string, body: unknown) =>
        fetch(`${base}/teacher/works/${WORK}/text-notes/${draft.id}`, {
          method: "PATCH",
          headers: write(token),
          body: JSON.stringify(body),
        });
      const confirmed = await patch(TEACHER, { rev: 1, state: "confirmed" });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ state: "confirmed", rev: 2 });
      expect((await patch(TEACHER, { rev: 1, text: "Druga kartica." })).status).toBe(409);
      // Oldest first: the confirmed draft was written before the suggestion.
      expect((await notesOf(await studentList(STUDENT))).map((n) => n.text)).toEqual([
        "Izmišljeni nacrt.",
        "Izmišljeni prijedlog.",
      ]);

      // Everyone else: 404 on every route, nothing changed.
      for (const token of [OTHER_TEACHER, STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await patch(token, { rev: 2, text: "Tuđe." })).status).toBe(404);
        const removed = await fetch(`${base}/teacher/works/${WORK}/text-notes/${draft.id}`, {
          method: "DELETE",
          headers: write(token),
        });
        expect(removed.status).toBe(404);
      }
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await teacherList(token)).status).toBe(404);
      }
      for (const token of [TEACHER, OTHER_TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await studentList(token)).status).toBe(404);
      }

      // A work that was never submitted takes no new note.
      const created = await fetch(`${base}/teacher/works/${WORK}/revisions/1/text-notes`, {
        method: "POST",
        headers: write(TEACHER),
        body: JSON.stringify({ kind: "must", state: "draft", anchor: ANCHOR, text: "Izmišljeno." }),
      });
      expect(created.status).toBe(404);
      expect(await notesOf(await teacherList(TEACHER))).toHaveLength(3);

      // The author deletes; the note is gone for the student too.
      const removed = await fetch(`${base}/teacher/works/${WORK}/text-notes/${draft.id}`, {
        method: "DELETE",
        headers: write(TEACHER),
      });
      expect(removed.status).toBe(204);
      expect((await notesOf(await studentList(STUDENT))).map((n) => n.text)).toEqual([
        "Izmišljeni prijedlog.",
      ]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
