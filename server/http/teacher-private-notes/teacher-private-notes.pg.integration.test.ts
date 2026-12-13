// The mentor's private notes beside a paragraph over HTTP on PostgreSQL
// (SRV-PREDANO-1): the routes, the port and the RPCs of 20261223470000
// together. A teacher sets, replaces and clears their own note; a second
// teacher of the same work reads only their own; the student of the work,
// another student and a person of another institution get the same 404 on
// both routes and never see a note. The rules themselves are pgTAP's,
// db/main/tests/357-teacher-private-note.sql. All values are invented.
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
const PARAGRAPH = "aaaaaaaa-0000-4000-8000-000000000001";
const SECOND = "aaaaaaaa-0000-4000-8000-000000000002";

it("keeps a private note beside a paragraph its author's alone, over HTTP on PostgreSQL", async () => {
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
      const url = `http://127.0.0.1:${server.port}/api/v1/teacher/works/${WORK}/private-notes`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const list = (token: string) => fetch(url, { headers: { cookie: cookie(token) } });
      const texts = async (token: string) =>
        (
          (await (await list(token)).json()) as { notes: { paragraphId: string; text: string }[] }
        ).notes.map((n) => [n.paragraphId, n.text]);
      const set = (token: string, body: unknown) =>
        fetch(url, {
          method: "PUT",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });

      expect(await (await list(TEACHER)).json()).toEqual({ notes: [] });
      const first = await set(TEACHER, { paragraphId: PARAGRAPH, text: "Bilješka uz odlomak." });
      expect(first.status).toBe(200);
      const saved = (await first.json()) as { paragraphId: string; updatedAt: string };
      expect(saved.paragraphId).toBe(PARAGRAPH);
      expect(saved.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
      expect((await set(TEACHER, { paragraphId: PARAGRAPH, text: "Zamijenjena." })).status).toBe(
        200,
      );
      expect((await set(TEACHER, { paragraphId: SECOND, text: "Druga." })).status).toBe(200);
      expect(await texts(TEACHER)).toEqual([
        [PARAGRAPH, "Zamijenjena."],
        [SECOND, "Druga."],
      ]);

      // A second teacher of the same work reads only their own notes.
      expect(await (await list(OTHER_TEACHER)).json()).toEqual({ notes: [] });
      expect((await set(OTHER_TEACHER, { paragraphId: PARAGRAPH, text: "Moja." })).status).toBe(
        200,
      );
      expect(await texts(OTHER_TEACHER)).toEqual([[PARAGRAPH, "Moja."]]);
      expect(await texts(TEACHER)).toEqual([
        [PARAGRAPH, "Zamijenjena."],
        [SECOND, "Druga."],
      ]);

      // The student and everyone else: the same 404 on both routes, nothing written.
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        const read = await list(token);
        expect(read.status).toBe(404);
        expect(await read.text()).not.toContain("Zamijenjena");
        expect(
          (await set(token, { paragraphId: PARAGRAPH, text: "Provjeriti navod." })).status,
        ).toBe(404);
        expect((await set(token, { paragraphId: PARAGRAPH, text: null })).status).toBe(404);
      }
      expect(await texts(TEACHER)).toHaveLength(2);

      // Clearing removes the note; clearing again is the same answer.
      const cleared = await set(TEACHER, { paragraphId: PARAGRAPH, text: null });
      expect(await cleared.json()).toEqual({ paragraphId: PARAGRAPH, text: null, updatedAt: null });
      expect((await set(TEACHER, { paragraphId: PARAGRAPH, text: null })).status).toBe(200);
      expect(await texts(TEACHER)).toEqual([[SECOND, "Druga."]]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
