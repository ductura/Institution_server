import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// FAK-15-SRV, part 2: the unit of a course is corrected only until the first submission. pgTAP
// (db/main/tests/496) runs in one transaction and cannot race the two, so here two real connections
// do, in both orders. A correction that comes while the first submission is not yet committed waits
// for it and is refused; a submission that comes while a correction is not yet committed waits for it
// and is recorded in the corrected course. RITAM-ROK-SRV, part C2 (Ductus#2084, 6.3b and 6.5b): the
// retention rule bound at the click is the whole rule of one moment, whatever changes meanwhile. R-155:
// so are the thresholds of origin; each rule below sets one of them to its number of years. Every person, course, text and unit is invented; random
// ids of one random institution, removed afterwards. Loopback only.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The course unit race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_course_unit_${suffix}`;
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const homeOrg = `it-${suffix}.example`;
const units = { alfa: `it-alfa-${suffix}`, beta: `it-beta-${suffix}` };
const institutionId = randomUUID();
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { iva: person(), vesna: person(), ana: person() };
/** One course, assignment and work of Ana per order. */
const race = (known = true) => ({
  known,
  course: randomUUID(),
  assignment: randomUUID(),
  document: `doc-${randomUUID()}`,
});
const races = {
  submissionFirst: race(),
  correctionFirst: race(),
  ruleUncommitted: race(),
  ruleDuringClick: race(),
  clickUncommitted: race(),
  unitUncommitted: race(false),
  unitAfterClick: race(false),
};
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");

const submit = (document: string) => async (tx: ActorTransaction) => {
  const requested = await tx.query<{ id: string }>(
    "SELECT submission_request_id AS id FROM app.request_submission($1, 1)",
    [document],
  );
  const recorded = await tx.query<{ outcome: string }>(
    "SELECT outcome FROM app.record_submission($1, $2)",
    [requested.rows[0]!.id, HASH],
  );
  return recorded.rows[0]!.outcome;
};
const correct = (course: string) => async (tx: ActorTransaction) => {
  await tx.query("SELECT institution.admin_set_course_unit($1, $2, false)", [course, units.beta]);
  return "corrected";
};
/** Every field of the rule names the same moment, so a mixture would show. */
const rule = (years: number, starts: "created" | "closed") => ({
  years,
  starts,
  listName: `Popis ${years} (test)`,
  listMark: `${years}.1`,
});
const OLD = rule(5, "closed");
const NEW = rule(1, "created");
const putRule = (value: typeof OLD, unit: string) => async (tx: ActorTransaction) => {
  await tx.query(
    "SELECT institution.admin_set_retention_rule($1, 'essay', 'years', $2, $3, $4, $5)",
    [unit, value.years, value.starts, value.listName, value.listMark],
  );
  await tx.query("SELECT app.origin_threshold_put('pasted_unknown', $1, 'hard')", [value.years]);
  return "written";
};
const firstUnit = (course: string) => async (tx: ActorTransaction) => {
  await tx.query("SELECT institution.admin_set_course_unit($1, $2, false)", [course, units.alfa]);
  return "written";
};
const bound = async (assignment: string) =>
  (
    await admin.query<typeof OLD>(
      `SELECT r.years, r.starts, r.list_name AS "listName", r.list_mark AS "listMark"
         FROM evidence.submission_request q JOIN evidence.submission_request_retention r ON r.request_id = q.id
        WHERE q.assignment_id = $1`,
      [assignment],
    )
  ).rows;
const boundPercents = async (assignment: string) =>
  (
    await admin.query<{ percent: number }>(
      `SELECT t.percent::integer AS percent
         FROM evidence.submission_request q
         JOIN evidence.submission_request_origin_rules r ON r.request_id = q.id
        CROSS JOIN LATERAL jsonb_to_recordset(r.thresholds) AS t(percent numeric)
        WHERE q.assignment_id = $1`,
      [assignment],
    )
  ).rows.map((row) => row.percent);
const settle = (promise: Promise<string>) =>
  promise.catch((error: { code?: string }) => error.code ?? "no code");

/** Runs `first` and keeps its transaction open until `release` is called. */
function hold(token: string, first: (tx: ActorTransaction) => Promise<string>) {
  let started!: (value: string) => void;
  let failed!: (error: unknown) => void;
  let release!: () => void;
  const answered = new Promise<string>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = withActor(token, async (tx) => {
    const value = await first(tx);
    started(value);
    await held;
    return value;
  });
  void done.catch(failed);
  return { answered, release, done };
}

/** Waits until a call is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked() {
  await expect
    .poll(
      async () =>
        (
          await admin.query(
            `SELECT 1 FROM pg_stat_activity a WHERE a.application_name = $1 AND a.wait_event_type = 'Lock'
               AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0`,
            [applicationName],
          )
        ).rowCount,
      { timeout: 5_000, interval: 20 },
    )
    .toBe(1);
}
const state = async ({ course, assignment }: ReturnType<typeof race>) =>
  (
    await admin.query<{ unit: string; events: number; submissions: number }>(
      `SELECT unit_id AS unit,
              (SELECT count(*)::int FROM audit.course_unit_event WHERE course_id = $1) AS events,
              (SELECT count(*)::int FROM evidence.submission WHERE assignment_id = $2) AS submissions
         FROM institution.course WHERE id = $1`,
      [course, assignment],
    )
  ).rows[0];

async function inOneTransaction(run: (client: pg.PoolClient) => Promise<void>) {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await run(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(() =>
  inOneTransaction(async (client) => {
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query(
      `INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org)
       VALUES ($1, 'Fakultet Alfa (test)', $3, true), ($2, 'Fakultet Beta (test)', $3, true)`,
      [units.alfa, units.beta, homeOrg],
    );
    await client.query(
      "INSERT INTO identity.institution (id, slug, aai_home_org) VALUES ($1, $2, $3)",
      [institutionId, `it-course-unit-${suffix}`, homeOrg],
    );
    for (const [name, { id, token }] of Object.entries(people)) {
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, institutionId, `https://issuer-${suffix}.test`, `sub-${name}`, `${name}@${homeOrg}`],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    await client.query("SELECT institution.appoint_institution_admin($1, $2)", [
      people.iva.id,
      `Zahtjev ${suffix}/2026`,
    ]);
    await client.query(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      [institutionId, people.vesna.id],
    );
    for (const { course, assignment, document, known } of Object.values(races)) {
      await client.query(
        `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by, unit_id)
         VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4, $5)`,
        [
          course,
          institutionId,
          `Kolegij ${course.slice(0, 8)}`,
          people.vesna.id,
          known ? units.alfa : null,
        ],
      );
      await client.query(
        `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
         VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student')`,
        [course, institutionId, people.vesna.id, people.ana.id],
      );
      await client.query(
        "INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
        [assignment, course, institutionId, people.vesna.id],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, created_by)
         VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day',
                 now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
        [assignment, people.vesna.id],
      );
      await client.query(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignment, people.ana.id, institutionId],
      );
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [`project-${document}`, institutionId, assignment, people.ana.id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [document, institutionId, `project-${document}`, people.ana.id, HASH],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
        [document, institutionId, people.ana.id, "a".repeat(64), HASH],
      );
      await client.query(
        "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 1, $3)",
        [document, institutionId, TEXT],
      );
    }
  }),
);

afterAll(async () => {
  try {
    await app.end();
    await inOneTransaction(async (client) => {
      // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "DELETE FROM institution.assignment_version WHERE assignment_id = ANY ($1::uuid[])",
        [Object.values(races).map((r) => r.assignment)],
      );
      for (const table of [
        "audit.course_unit_event",
        "audit.retention_rule_event",
        "audit.access_log",
        "institution.retention_rule",
        "audit.origin_threshold_event",
        "institution.origin_threshold",
        "evidence.submission_request_retention",
        "evidence.submission_request_origin_rules",
        "evidence.submission",
        "evidence.submission_request",
        "evidence.document_checkpoint",
        "evidence.document_revision",
        "evidence.document",
        "evidence.project",
        "institution.notice_acknowledgment",
        "institution.assignment",
        "institution.course_member",
        "institution.course",
        "institution.institution_role",
        "identity.session",
        "identity.user_account",
      ]) {
        await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
      }
      await client.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
      await client.query("DELETE FROM institution.faculty_unit WHERE home_org = $1", [homeOrg]);
    });
  } finally {
    await admin.end();
  }
});

it("a correction waits for the first submission and is then refused", async () => {
  const first = hold(people.ana.token, submit(races.submissionFirst.document));
  expect(await first.answered).toBe("recorded");
  const correction = settle(withActor(people.iva.token, correct(races.submissionFirst.course)));
  try {
    await waitForBlocked();
  } finally {
    first.release();
  }
  await first.done;
  expect(await correction).toBe("ZD409");
  expect(await state(races.submissionFirst)).toEqual({
    unit: units.alfa,
    events: 0,
    submissions: 1,
  });
});

it("a submission waits for a correction and is then recorded in the corrected course", async () => {
  const first = hold(people.iva.token, correct(races.correctionFirst.course));
  expect(await first.answered).toBe("corrected");
  const submission = settle(withActor(people.ana.token, submit(races.correctionFirst.document)));
  try {
    await waitForBlocked();
  } finally {
    first.release();
  }
  await first.done;
  expect(await submission).toBe("recorded");
  expect(await state(races.correctionFirst)).toEqual({
    unit: units.beta,
    events: 1,
    submissions: 1,
  });
});

it("a click while a change of the rule is not yet confirmed binds the whole old rule", async () => {
  await withActor(people.iva.token, putRule(OLD, units.alfa));
  const change = hold(people.iva.token, putRule(NEW, units.alfa));
  expect(await change.answered).toBe("written");
  try {
    expect(await withActor(people.ana.token, submit(races.ruleUncommitted.document))).toBe(
      "recorded",
    );
  } finally {
    change.release();
  }
  await change.done;
  expect(await bound(races.ruleUncommitted.assignment)).toEqual([OLD]);
  expect(await boundPercents(races.ruleUncommitted.assignment)).toEqual([OLD.years]);
});

it("a click that began before the change and writes after it binds the whole new rule", async () => {
  await withActor(people.iva.token, putRule(OLD, units.alfa));
  const blocker = await admin.connect();
  let click: Promise<string>;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [
      races.ruleDuringClick.document,
    ]);
    click = settle(withActor(people.ana.token, submit(races.ruleDuringClick.document)));
    await waitForBlocked();
    await withActor(people.iva.token, putRule(NEW, units.alfa));
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  expect(await click).toBe("recorded");
  expect(await bound(races.ruleDuringClick.assignment)).toEqual([NEW]);
  expect(await boundPercents(races.ruleDuringClick.assignment)).toEqual([NEW.years]);
});

it("a change after the click, before it is confirmed, does not reach it", async () => {
  await withActor(people.iva.token, putRule(OLD, units.alfa));
  const click = hold(people.ana.token, submit(races.clickUncommitted.document));
  expect(await click.answered).toBe("recorded");
  try {
    await withActor(people.iva.token, putRule(NEW, units.alfa));
  } finally {
    click.release();
  }
  await click.done;
  expect(await bound(races.clickUncommitted.assignment)).toEqual([OLD]);
  expect(await boundPercents(races.clickUncommitted.assignment)).toEqual([OLD.years]);
});

it("the first faculty of a course does not reach a click made before it is confirmed", async () => {
  await withActor(people.iva.token, putRule(OLD, units.alfa));
  const unit = hold(people.iva.token, firstUnit(races.unitUncommitted.course));
  expect(await unit.answered).toBe("written");
  try {
    expect(await withActor(people.ana.token, submit(races.unitUncommitted.document))).toBe(
      "recorded",
    );
  } finally {
    unit.release();
  }
  await unit.done;
  expect((await state(races.unitUncommitted))?.unit).toBe(units.alfa);
  expect(await bound(races.unitUncommitted.assignment)).toEqual([]);
});

it("nor is a rule added to a submission when the faculty is written after the click", async () => {
  await withActor(people.iva.token, putRule(OLD, units.alfa));
  const click = hold(people.ana.token, submit(races.unitAfterClick.document));
  expect(await click.answered).toBe("recorded");
  try {
    await withActor(people.iva.token, firstUnit(races.unitAfterClick.course));
  } finally {
    click.release();
  }
  await click.done;
  expect((await state(races.unitAfterClick))?.unit).toBe(units.alfa);
  expect(await bound(races.unitAfterClick.assignment)).toEqual([]);
});
