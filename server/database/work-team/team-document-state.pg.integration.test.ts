// ARH-SRV-7 (docs/contracts/work-team-v1.md, "Zajednički dokument"): the work
// state a member of a team with a shared document reads, in both readers of it
// (student.my-assignments.get and student.assignment-work.get), agrees with
// what opening the work without a start answers. Every person and id is
// invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createMyAssignmentsReader,
  createMyAssignmentWorkReader,
  type WithActor,
} from "../index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);

type Actor = "ana" | "dora";
const TOKENS: Record<Actor, string> = { ana: "D".repeat(43), dora: "E".repeat(43) };

/** Ana has an unsubmitted work of her own on Z1, Dora has none; Z1 has teams with a shared document. */
async function setUp() {
  const db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  await db.exec(`
    INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
      FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić')) AS n (who, given, family);
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    SELECT pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a')
     WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment
                        WHERE assignment_id = pg_temp.id('z1') AND version_no = 2 AND student_id = pg_temp.id('dora'));
    SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.assignment_team_setting
      (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
    RESET ROLE;
  `);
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
  const list = createMyAssignmentsReader(withActor);
  const work = createMyAssignmentWorkReader(withActor);
  const ask = async (actor: Actor, sql: string) => {
    const { rows } = await db.query<{ answer: string | null }>(
      "SELECT pg_temp.ask($1, $2) AS answer",
      [actor, sql],
    );
    return rows[0]?.answer ?? null;
  };
  return {
    close: () => db.close(),
    ask,
    open: (actor: Actor, start: boolean) =>
      ask(actor, `SELECT outcome FROM app.open_student_work({z1}, ${start})`),
    /** The state of Z1 in each of the two readers. */
    async states(actor: Actor) {
      const listed = await list(TOKENS[actor]);
      const read = await work.read(TOKENS[actor]);
      return [
        listed.status === "ok" ? listed.assignments.map((a) => a.workState) : listed.status,
        read.ok ? read.value.map((a) => a.workState) : read.error.code,
      ];
    },
    async team() {
      expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
      const { rows } = await db.query<{ team: string }>(
        "SELECT team_id::text AS team FROM institution.work_team_members_now(pg_temp.id('z1'))",
      );
      expect(
        await ask("dora", `SELECT 'ok' FROM app.team_action({z1}, 'join', '${rows[0]!.team}')`),
      ).toBe("ok");
    },
    async request() {
      const { rows } = await db.query<{ outcome: string }>(
        `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
           repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`,
      );
      expect(rows[0]?.outcome).toBe("reserved");
      expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
        "requested",
      );
    },
    async record() {
      expect(
        await ask(
          "ana",
          `SELECT outcome FROM app.record_submission(
             (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))`,
        ),
      ).toBe("recorded");
    },
  };
}
const both = (state: string) => [[state], [state]];

it("own work reads not_started in a team until a member starts the team's document", async () => {
  const t = await setUp();
  try {
    expect(await t.states("ana")).toEqual(both("in_progress"));
    expect(await t.open("ana", false)).toBe("opened");

    await t.team();
    for (const actor of ["ana", "dora"] as const) {
      expect(await t.open(actor, false)).toBe("not_started");
      expect(await t.states(actor)).toEqual(both("not_started"));
    }

    expect(await t.open("ana", true)).toBe("opened");
    for (const actor of ["ana", "dora"] as const) {
      expect(await t.open(actor, false)).toBe("opened");
    }
    expect(await t.states("ana")).toEqual(both("in_progress"));
  } finally {
    await t.close();
  }
});

it("a member who leaves before the start reads the state of the own work again", async () => {
  const t = await setUp();
  try {
    await t.team();
    expect(await t.states("ana")).toEqual(both("not_started"));
    expect(await t.ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL)")).toBe("ok");
    expect(await t.open("ana", false)).toBe("opened");
    expect(await t.states("ana")).toEqual(both("in_progress"));
  } finally {
    await t.close();
  }
});

it("a recorded submission stays submitted in a team without a document", async () => {
  const t = await setUp();
  try {
    await t.request();
    await t.record();
    expect(await t.states("ana")).toEqual(both("submitted"));
    await t.team();
    expect(await t.states("ana")).toEqual(both("submitted"));
    expect(await t.states("dora")).toEqual(both("not_started"));
  } finally {
    await t.close();
  }
});
