// ARH-SRV-7 (docs/contracts/work-team-v1.md, "Zajednički dokument"): the work
// state a student reads after leaving a team with a shared document agrees in
// every reader of it (student.my-assignments.get,
// student.assignment-work.get, student.assignment-submissions.get). Every
// person and id is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createMyAssignmentSubmissionsReader,
  createMyAssignmentsReader,
  createMyAssignmentWorkReader,
  createStudentWorksReader,
  type WithActor,
} from "../index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);

type Student = "ana" | "dora" | "nina";
const TOKENS: Record<Student, string> = {
  ana: "D".repeat(43),
  dora: "E".repeat(43),
  nina: "G".repeat(43),
};

/** Ana, Dora and Nina study in the course of Z1, which has teams with a shared document; Ana has a work on it. */
async function setUp() {
  const db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  await db.exec(`
    INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
      FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('nina', 'Nina', 'Kovač'))
           AS n (who, given, family);
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'student'
     WHERE NOT EXISTS (SELECT 1 FROM institution.course_member
                        WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('nina'));
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
      FROM (VALUES ('dora'), ('nina')) AS s (who)
     WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment
                        WHERE assignment_id = pg_temp.id('z1') AND version_no = 2 AND student_id = pg_temp.id(s.who));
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
  const submissions = createMyAssignmentSubmissionsReader(withActor);
  const works = createStudentWorksReader(withActor);
  const ask = async (actor: Student | "vesna", sql: string) => {
    const { rows } = await db.query<{ answer: string | null }>(
      "SELECT pg_temp.ask($1, $2) AS answer",
      [actor, sql],
    );
    return rows[0]?.answer ?? null;
  };
  const teamOf = async (student: Student) => {
    const { rows } = await db.query<{ team: string }>(
      `SELECT team_id::text AS team FROM institution.work_team_members_now(pg_temp.id('z1'))
        WHERE student_id = pg_temp.id($1)`,
      [student],
    );
    return rows[0]!.team;
  };
  const create = async (student: Student) =>
    expect(await ask(student, "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
  const join = async (student: Student, of: Student) =>
    expect(
      await ask(student, `SELECT 'ok' FROM app.team_action({z1}, 'join', '${await teamOf(of)}')`),
    ).toBe("ok");
  return {
    db,
    close: () => db.close(),
    ask,
    works,
    create,
    join,
    start: async (actor: Student) =>
      expect(await ask(actor, "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
        "opened",
      ),
    /** What each reader says about Z1: the list, the work, the submission, "Moji radovi". */
    async states(actor: Student) {
      const listed = await list(TOKENS[actor]);
      const read = await work.read(TOKENS[actor]);
      const stored = await submissions.read(TOKENS[actor]);
      const own = await works.works(TOKENS[actor]).then(
        (rows) => rows.length,
        (error: unknown) => String(error),
      );
      return [
        listed.status === "ok" ? listed.assignments.map((a) => a.workState).join() : listed.status,
        read.ok ? read.value.map((a) => a.workState).join() : read.error.code,
        stored.ok ? stored.value.map((a) => a.stored.state).join() : stored.error.code,
        own,
      ];
    },
    /** Ana's team with Dora; its shared document is Ana's work. */
    async team() {
      await create("ana");
      await join("dora", "ana");
      expect(await ask("ana", "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
        "opened",
      );
    },
    leave: async (student: Student) =>
      expect(await ask(student, "SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL)")).toBe(
        "ok",
      ),
    remove: async (student: Student) =>
      expect(
        await ask(
          "vesna",
          `SELECT 'ok' FROM app.teacher_team_member({z1}, '${await teamOf(student)}', {${student}}, 'remove')`,
        ),
      ).toBe("ok"),
    /** Ana's first revision of the shared document. */
    async write() {
      const { rows } = await db.query<{ outcome: string }>(
        `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
           repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`,
      );
      expect(rows[0]?.outcome).toBe("reserved");
    },
    /** The given member submits revision 1 of the shared document. */
    async submit(actor: Student) {
      expect(await ask(actor, "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
        "requested",
      );
      const { rows } = await db.query<{ id: string }>(
        "SELECT id::text AS id FROM evidence.submission_request WHERE document_id = 'doc-a'",
      );
      expect(
        await ask(
          actor,
          `SELECT outcome FROM app.record_submission('${rows[0]?.id}'::uuid, pg_temp.h('d'))`,
        ),
      ).toBe("recorded");
    },
    /** Vesna returns the recorded submission for revision. */
    giveBack: () =>
      db.exec(`INSERT INTO evidence.submission_return
          (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
        SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', pg_temp.id('vesna'), 'Izmišljeni komentar.'
          FROM evidence.submission s WHERE s.assignment_id = pg_temp.id('z1')`),
    /** Vesna switches teams on Z1 off. */
    teamsOff: async () =>
      expect(
        await ask(
          "vesna",
          "SELECT enabled::text FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document')",
        ),
      ).toBe("false"),
  };
}
type Case = Awaited<ReturnType<typeof setUp>>;
type States = [list: string, work: string, submission: string, works: number];

const NOTHING: States = ["not_started", "not_started", "none", 0];
/** Every member has the document they open among "Moji radovi", its holder and the others alike. */
const working = (works: number): States => ["in_progress", "in_progress", "none", works];
const returned = (works: number): States => ["returned", "in_progress", "none", works];
const submitted = (works: number): States => ["submitted", "submitted", "ceka", works];

const sent = async (t: Case) => {
  await t.team();
  await t.write();
  await t.submit("ana");
};
const back = async (t: Case) => {
  await sent(t);
  await t.giveBack();
};
/** [what happened, how, the states of Ana, who holds the document, and of Dora]. */
const CASES: [string, (t: Case) => Promise<void>, States, States][] = [
  ["the team works", (t) => t.team(), working(1), working(1)],
  ["the team submitted", sent, submitted(1), submitted(1)],
  ["the submission was returned", back, returned(1), returned(1)],
  [
    "the holder left",
    async (t) => {
      await t.team();
      await t.leave("ana");
    },
    NOTHING,
    working(1),
  ],
  [
    "the teacher removed the holder",
    async (t) => {
      await t.team();
      await t.remove("ana");
    },
    NOTHING,
    working(1),
  ],
  [
    "the holder left after a return",
    async (t) => {
      await back(t);
      await t.leave("ana");
    },
    NOTHING,
    returned(1),
  ],
  [
    "the holder left and the team submitted",
    async (t) => {
      await t.team();
      await t.write();
      await t.leave("ana");
      await t.submit("dora");
    },
    NOTHING,
    submitted(1),
  ],
  [
    "the holder left and joined again",
    async (t) => {
      await t.team();
      await t.leave("ana");
      await t.join("ana", "dora");
    },
    working(1),
    working(1),
  ],
  [
    "the holder is in a new team without a document",
    async (t) => {
      await t.team();
      await t.leave("ana");
      await t.create("ana");
      await t.join("nina", "ana");
    },
    NOTHING,
    working(1),
  ],
  [
    "the holder is in a new team with a document of another member",
    async (t) => {
      await t.team();
      await t.leave("ana");
      await t.create("ana");
      await t.join("nina", "ana");
      await t.start("nina");
    },
    working(1),
    working(1),
  ],
  [
    "another member left",
    async (t) => {
      await t.team();
      await t.leave("dora");
    },
    working(1),
    NOTHING,
  ],
  [
    "another member left after a return",
    async (t) => {
      await back(t);
      await t.leave("dora");
    },
    returned(1),
    NOTHING,
  ],
  [
    "teams are off while the team works",
    async (t) => {
      await t.team();
      await t.teamsOff();
    },
    working(0),
    NOTHING,
  ],
  [
    "teams are off after the submission",
    async (t) => {
      await sent(t);
      await t.teamsOff();
    },
    submitted(0),
    NOTHING,
  ],
  [
    "teams are off after a return",
    async (t) => {
      await back(t);
      await t.teamsOff();
    },
    returned(0),
    NOTHING,
  ],
];

it.each(CASES)("every reader agrees when %s", async (_name, run, ana, dora) => {
  const t = await setUp();
  try {
    await run(t);
    expect(await t.states("ana"), "ana").toEqual(ana);
    expect(await t.states("dora"), "dora").toEqual(dora);
  } finally {
    await t.close();
  }
});

it("names the published grade of a shared document to the student who holds it only", async () => {
  const t = await setUp();
  try {
    await t.team();
    const [held] = await t.works.works(TOKENS.ana);
    const [shared] = await t.works.works(TOKENS.dora);
    expect(shared!.workId).toBe(held!.workId);
    expect(held).toMatchObject({ publishedGrade: null });
    // student.work-grade.get refuses her too; here the field is left out and the list stays whole.
    expect(shared).not.toHaveProperty("publishedGrade");
  } finally {
    await t.close();
  }
});
