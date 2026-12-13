// The mentor's questions for the defence over HTTP on PostgreSQL
// (SRV-PREDANO-2): the routes, the port and the RPCs of 20261223460000
// together. A teacher writes and lists their own questions; a second teacher
// of the same work lists nothing; the student of the work, another student and
// a person of another institution get the same 404 on both routes, so the
// student never sees a question. The rules themselves (and a teacher no longer
// of the work) are pgTAP's, db/main/tests/357-teacher-defence-question.sql.
// All values are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createTeacherDefenceQuestionsRoutesFor } from "./index.ts";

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
  quote: "120 studenata",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 13,
};

it("keeps a question for the defence its author's alone, over HTTP on PostgreSQL", async () => {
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
      routes: createTeacherDefenceQuestionsRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/teacher/works`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const list = (token: string, work = WORK) =>
        fetch(`${base}/${work}/defence-questions`, { headers: { cookie: cookie(token) } });
      const write = (token: string, body: unknown, work = WORK) =>
        fetch(`${base}/${work}/defence-questions`, {
          method: "POST",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });

      // The author writes two questions and reads both, oldest first.
      const first = await write(TEACHER, {
        text: "Koga ovakvim odabirom uzorka ne možemo obuhvatiti?",
        anchor: ANCHOR,
      });
      expect(first.status).toBe(201);
      const { id } = (await first.json()) as { id: string };
      expect(id).toMatch(/^[0-9a-f-]{36}$/u);
      const second = await write(TEACHER, {
        text: "Što biste danas napravili drukčije?",
        anchor: null,
      });
      expect(second.status).toBe(201);
      const own = await list(TEACHER);
      expect(own.status).toBe(200);
      expect(own.headers.get("cache-control")).toBe("no-store");
      const listed = (await own.json()) as {
        questions: { id: string; text: string; anchor: unknown }[];
      };
      expect(listed.questions.map((q) => [q.text, q.anchor])).toEqual([
        ["Koga ovakvim odabirom uzorka ne možemo obuhvatiti?", ANCHOR],
        ["Što biste danas napravili drukčije?", null],
      ]);
      expect(listed.questions[0]!.id).toBe(id);

      // The database refuses what only it knows: a blank text.
      expect((await write(TEACHER, { text: " \n ", anchor: null })).status).toBe(422);

      // A second teacher of the same work lists nothing of the first teacher's.
      expect(await (await list(OTHER_TEACHER)).json()).toEqual({ questions: [] });

      // The student of the work and everyone else: the same 404 on both routes.
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        const read = await list(token);
        expect(read.status).toBe(404);
        expect(JSON.stringify(await read.json())).not.toContain("uzorka");
        expect((await write(token, { text: "Izmišljeno.", anchor: null })).status).toBe(404);
      }
      // A work that does not exist reads the same 404 as one that is not yours.
      expect((await list(TEACHER, "doc-nema")).status).toBe(404);

      // Nothing the others tried was written.
      expect(
        ((await (await list(TEACHER)).json()) as { questions: unknown[] }).questions,
      ).toHaveLength(2);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
