import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createStudentArchiveRouteFor } from "./student-archive.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const z1 = "00000000-0000-4000-8000-0000000000a1";
const z3 = "00000000-0000-4000-8000-0000000000a3";
const origin = "https://ductura.example.invalid";

it("answers only the caller's own works, also of a course left, until the work is gone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    const { rows: actors } = await db.query<{ name: string; token: string }>(
      "SELECT name, token FROM tok",
    );
    const tokens = new Map(actors.map(({ name, token }) => [name, token]));
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: origin }),
      databases: createDatabases(),
      routes: [createStudentArchiveRouteFor({ withActor })],
    });
    const read = async (actor: string) => {
      const response = await fetch(`http://127.0.0.1:${server!.port}/api/v1/student/archive`, {
        headers: tokens.get(actor)
          ? {
              cookie: `__Host-ductus_session=${tokens.get(actor)}`,
              "sec-fetch-site": "same-origin",
            }
          : {},
      });
      return { status: response.status, text: await response.text() };
    };

    const ana = await read("ana");
    expect(ana.status).toBe(200);
    const works = (JSON.parse(ana.text) as { works: Record<string, unknown>[] }).works;
    expect(works).toEqual([
      expect.objectContaining({
        workId: "doc-a",
        workKind: "text",
        assignmentId: z1,
        academicYear: "2026/2027",
        submissions: [],
        deletesOn: null,
      }),
    ]);
    // Nothing of a teacher and no other person in the answer.
    for (const key of Object.keys(works[0]!)) {
      expect(["grade", "note", "teacherNote", "feedback", "studentId"]).not.toContain(key);
    }
    // Tomo of fak-b reads only his own work on Z3.
    expect(JSON.parse((await read("tomo")).text)).toEqual({
      works: [expect.objectContaining({ workId: "doc-b", assignmentId: z3 })],
    });
    // Teachers and a member of no course have no own work: an empty list, never Ana's.
    for (const other of ["vesna", "marko", "boris", "dora"]) {
      const answer = await read(other);
      expect(answer.status).toBe(200);
      expect(answer.text).not.toContain("doc-a");
    }
    for (const actor of ["anon", "expired", "closed", "unknown"]) {
      expect((await read(actor)).status).toBe(401);
    }

    // Ana leaves the course: the work stays in her archive.
    await db.exec(
      `UPDATE institution.course_member SET member_to = now()
        WHERE user_id = pg_temp.id('ana') AND role = 'student'`,
    );
    expect(JSON.parse((await read("ana")).text)).toEqual({
      works: [expect.objectContaining({ workId: "doc-a", assignmentId: z1 })],
    });

    // A work no longer kept is gone from the archive.
    await db.exec("SET session_replication_role = replica");
    await db.exec("DELETE FROM evidence.document_revision WHERE document_id = 'doc-a'");
    await db.exec("DELETE FROM evidence.document WHERE id = 'doc-a'");
    await db.exec("SET session_replication_role = DEFAULT");
    expect(JSON.parse((await read("ana")).text)).toEqual({ works: [] });
  } finally {
    await server?.close();
    await db.close();
  }
});
