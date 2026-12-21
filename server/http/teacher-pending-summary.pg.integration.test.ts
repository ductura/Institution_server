// NTE-PLO-1-SRV: what waits for a teacher over the migrated PostgreSQL and the
// live database roles (ductus_app with a session token), through the port's own
// reader. Personas of db/main/tests/fixtures: Vesna teaches K1 (Ana, Dora),
// Marko K2 and mentors Ana's thesis. Who reads which row is pinned in
// db/main/tests/428-teacher-pending-summary.sql; here the statements of the
// port and the shape of its answer. All data invented.
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import { PendingSummaryBody } from "../contracts/index.ts";
import { createPendingSummaryReader, type WithActor } from "../database/index.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const TOKEN = { vesna: "A", marko: "B", ana: "D" } as const;
const Z1 = "00000000-0000-4000-8000-0000000000a1";

const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");

it("gives the teacher the waiting question and request, and nobody else them", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(fixture("institution.inc"));
    await db.exec(fixture("mentorship.inc"));
    await db.exec(fixture("evidence-acceptance.inc"));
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
    const reader = createPendingSummaryReader(withActor);
    const read = (who: keyof typeof TOKEN) => reader(TOKEN[who].repeat(43));
    const none = { total: 0, items: [] };
    const empty = {
      works: { ...none, late: 0 },
      deadlineRequests: none,
      mentorshipRequests: none,
      questions: none,
    };
    expect(await read("vesna")).toEqual({ status: "ok", summary: empty });

    await db.query(
      `SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM
         collaboration.create_work_message('doc-a', 'Izmišljeno pitanje?') $$)`,
    );
    await db.query(
      `INSERT INTO institution.deadline_request
         (institution_id, assignment_id, student_id, kind, proposed_at, reason)
       VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'extension',
               now() + interval '40 days', 'Izmišljeni razlog.')`,
    );
    const answer = await read("vesna");
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(Value.Check(PendingSummaryBody, answer.summary)).toBe(true);
    expect(answer.summary.questions).toMatchObject({
      total: 1,
      items: [{ assignmentId: Z1, documentId: "doc-a", title: "Z1" }],
    });
    expect(answer.summary.deadlineRequests).toMatchObject({
      total: 1,
      items: [{ assignmentId: Z1, kind: "extension" }],
    });
    // No text of the message or the request, and no account id of a student.
    expect(JSON.stringify(answer.summary)).not.toMatch(/pitanje|razlog|studentId/iu);

    expect(await read("marko")).toEqual({ status: "ok", summary: empty });
    expect(await read("ana")).toEqual({ status: "forbidden" });
    expect(await reader("Z".repeat(43))).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
}, 120_000);
