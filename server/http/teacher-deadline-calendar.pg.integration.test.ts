// NF-N-KAL-SRV: the teacher's deadline calendar over the migrated PostgreSQL and
// the live database roles (ductus_app with a session token), through the
// port's own reader. Personas of db/main/tests/fixtures: Vesna teaches K1
// (Ana, Dora), Marko K2 and mentors Ana's thesis (zm1), Petra K3 at fak-b. One
// SQL statement per read. All data invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import { createDeadlineCalendarReader, type WithActor } from "../database/index.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const TOKEN = { vesna: "A", marko: "B", ana: "D", dora: "E", petra: "I" } as const;
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ZM1 = "00000000-0000-4000-8000-0000000000b1";
const D1 = "00000000-0000-4000-8000-0000000000d1";

const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");

it("reads only the caller's own calendar, in one SQL statement, without reasons or students", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(fixture("institution.inc"));
    await db.exec(fixture("mentorship.inc"));
    let statements = 0;
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            statements += 1;
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const reader = createDeadlineCalendarReader(withActor);
    const day = async (sql: string) =>
      (
        await db.query<{ d: string }>(
          `SELECT to_char((${sql}) AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD') AS d`,
        )
      ).rows[0]!.d;
    // Everything is anchored on the deadline of Z1 (its latest version).
    const z1 = `(SELECT due_at FROM institution.assignment_version WHERE assignment_id = '${Z1}'
                   ORDER BY version_no DESC LIMIT 1)`;
    const wide = {
      from: await day(`${z1} - interval '1 day'`),
      to: await day(`${z1} + interval '30 days'`),
    };
    const read = async (who: keyof typeof TOKEN, range: { from: string; to: string } = wide) => {
      const before = statements;
      const answer = await reader(TOKEN[who].repeat(43), range);
      expect(statements - before).toBe(1);
      return answer;
    };
    const kinds = (answer: Awaited<ReturnType<typeof read>>) =>
      answer.status === "ok" ? answer.items.map((i) => `${i.kind} ${i.title}`) : answer.status;

    // Vesna teaches K1: its assignment deadlines, nothing of the mentorship she no longer has.
    const before = kinds(await read("vesna"));
    expect(before).toContain("assignment_due Z1");
    expect((before as string[]).every((k) => k.startsWith("assignment_due"))).toBe(true);

    // An extension for Dora with a reason, and a late exception for Ana with one: one item each,
    // never the reason, the person or a count.
    await db.query(
      `SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.extend_assignment_deadline(
         '${Z1}'::uuid, {dora}, (${z1}) + interval '10 days', 'justified') $$)`,
    );
    await db.query(
      `SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.grant_late_submission_exception(
         '${Z1}'::uuid, {ana}, (${z1}) + interval '11 days', 'justified') $$)`,
    );
    const answer = await read("vesna");
    expect(kinds(answer)).toEqual(
      expect.arrayContaining(["assignment_due Z1", "extension Z1", "late_exception Z1"]),
    );
    expect(JSON.stringify(answer)).not.toMatch(/justified|studentId|reason|dora|ana/iu);
    if (answer.status === "ok") {
      for (const item of answer.items) {
        expect(item.day).toBe(await day(`'${item.at}'::timestamptz`));
        expect(Object.keys(item).sort()).toEqual([
          "assignmentId",
          "at",
          "courseId",
          "courseName",
          "day",
          "kind",
          "label",
          "mentorshipId",
          "state",
          "title",
        ]);
      }
    }
    // A range that excludes them is empty of them.
    const narrow = await read("vesna", {
      from: await day(`${z1} + interval '20 days'`),
      to: await day(`${z1} + interval '21 days'`),
    });
    expect(narrow).toEqual({ status: "ok", items: [] });

    // Marko mentors Ana's thesis: its deadline, as a mentorship item without a course.
    const far = {
      from: await day("now() + interval '364 days'"),
      to: await day("now() + interval '366 days'"),
    };
    const marko = await read("marko", far);
    expect(marko).toMatchObject({
      status: "ok",
      items: [
        {
          kind: "mentorship_due",
          assignmentId: ZM1,
          mentorshipId: D1,
          courseId: null,
          courseName: null,
          label: null,
          state: null,
        },
      ],
    });
    // Vesna's ended mentorship and Ana's own thesis give nobody else the item.
    expect(kinds(await read("vesna", far))).toEqual([]);
    expect(kinds(await read("petra", far))).toEqual([]);

    // A student is not a teacher; no session is no one.
    expect(await read("ana")).toEqual({ status: "forbidden" });
    expect(await reader("Z".repeat(43), wide)).toEqual({ status: "unauthenticated" });
    // A range the contract refuses never reaches the database.
    const unread = statements;
    expect(await reader(TOKEN.vesna.repeat(43), { from: wide.to, to: wide.from })).toEqual({
      status: "unavailable",
    });
    expect(statements).toBe(unread);
  } finally {
    await db.close();
  }
});
