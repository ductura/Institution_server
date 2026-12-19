// UVOZ-SLIKA-SRV: the assignment of a work by its document id, on the real app.student_workspace()
// over the shared pgTAP fixture: the student owner's work gives its assignment; another
// student's, a teacher's and an unknown work give null. All people and documents are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createWorkAttachments } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const STUDENT = "D".repeat(43); // Ana, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora, in the same course
const TEACHER = "A".repeat(43); // Vesna, teacher of the course

it("gives the assignment of the caller's own work and null for every other caller or work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const withActor: WithActor = async (token, run) => {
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
    };
    const expected = await db.query<{ id: string }>(
      `SELECT p.assignment_id::text AS id FROM evidence.document d
         JOIN evidence.project p ON p.id = d.project_id WHERE d.id = 'doc-a'`,
    );
    const assignment = expected.rows[0]?.id;
    expect(assignment).toMatch(/^[0-9a-f-]{36}$/u);
    const port = createWorkAttachments(withActor);
    expect(await port.assignmentOfWork(STUDENT, "doc-a")).toBe(assignment);
    expect(await port.assignmentOfWork(STUDENT, "doc-nepostojeci")).toBeNull();
    expect(await port.assignmentOfWork(OTHER_STUDENT, "doc-a")).toBeNull();
    expect(await port.assignmentOfWork(TEACHER, "doc-a")).toBeNull();
  } finally {
    await db.close();
  }
});
