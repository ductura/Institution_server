import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: an agreement, a guide, a material, a questionnaire or a report sent twice at once is
// written once. pgTAP (db/main/tests/480) runs in one transaction and cannot race two calls, so here two real
// connections do: the second request with the key arrives while the first is still open and waits.
// Every person, course and text is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The teaching and support key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_teaching_key_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const documentId = `doc-ana-${suffix}`;
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { vesna: person(), ana: person() };
type Name = keyof typeof people;

type Write = {
  from: Name;
  call: string;
  sql: string;
  values: unknown[];
  table: string;
  /** The column the action answers with, when it is not the row id. */
  column?: string;
};
/** Every action answers the id of what it wrote; $1 is the key and $2 the text. */
const WRITES: Write[] = [
  {
    from: "vesna",
    call: "create_work_agreement_with_key",
    sql: `SELECT id FROM collaboration.create_work_agreement_with_key($3, $1, $2,
      '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}'::jsonb, NULL)`,
    values: [documentId],
    table: "collaboration.work_agreement",
  },
  {
    from: "vesna",
    call: "publish_group_guide_with_key",
    sql: `SELECT collaboration.publish_group_guide_with_key($3, $1, $2, 'Grupa A', 'Izmisljeni uvod.', '["Prvi"]'::jsonb) AS id`,
    values: [assignmentId],
    table: "collaboration.group_guide",
  },
  {
    from: "vesna",
    call: "add_course_week_material_with_key",
    sql: `SELECT id FROM institution.add_course_week_material_with_key($3, $1, 5, 'literature', $2,
      NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/clanak')`,
    values: [courseId],
    table: "institution.course_week_material",
  },
  {
    from: "vesna",
    call: "create_questionnaire_with_key",
    sql: `SELECT app.create_questionnaire_with_key($3, $1, $2, '[{"kind":"number","text":"Koliko sati tjedno?"}]'::jsonb) AS id`,
    values: [courseId],
    table: "institution.questionnaire",
  },
  {
    from: "ana",
    call: "submit_support_problem_report_with_key",
    sql: "SELECT identity.submit_support_problem_report_with_key($1, 'technical', $2, NULL, '1.4.0', 'firefox', 140, NULL) AS id",
    values: [],
    table: "identity.problem_report",
    column: "reference",
  },
  {
    // Another person than above: an account sends at most five reports an hour.
    from: "vesna",
    call: "submit_problem_report_with_key",
    sql: "SELECT identity.submit_problem_report_with_key($1, $3, 'technical', $2, NULL, '1.4.0', 'firefox', 140, NULL) AS id",
    values: [courseId],
    table: "identity.problem_report",
    column: "reference",
  },
  {
    from: "ana",
    call: "add_work_event_dispute_with_key",
    sql: "SELECT id FROM app.add_work_event_dispute_with_key($3, $1, 'dispute', 'pastes/0', $2)",
    values: [documentId],
    table: "evidence.event_dispute",
  },
];
/** Anonymous: it answers nothing, and its table names neither a person nor an institution. */
const LEKTA: Write = {
  from: "ana",
  call: "submit_lekta_faculty_request_with_key",
  sql: "SELECT NULL AS id FROM institution.submit_lekta_faculty_request_with_key($1, $3, $2)",
  values: [`Izmisljeni fakultet ${suffix}`],
  table: "institution.lekta_faculty_request",
};
const lektaNames = async () =>
  (
    await admin.query<{ name: string }>(
      `SELECT study_name AS name FROM ${LEKTA.table} WHERE faculty_name = $1`,
      LEKTA.values,
    )
  ).rows.map((row) => row.name);

const send = (write: Write, key: string, text: string) => async (tx: ActorTransaction) =>
  (await tx.query<{ id: string }>(write.sql, [key, text, ...write.values])).rows[0]!.id;
const written = async ({ table, column = "id" }: Write) =>
  (
    await admin.query<{ id: string }>(
      `SELECT ${column} AS id FROM ${table} WHERE institution_id = $1`,
      [institutionId],
    )
  ).rows.map(({ id }) => id);

/** Waits until a call of `name` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(name: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${name}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${name} did not reach PostgreSQL and wait on another transaction.`);
}

const settle = (promise: Promise<string>) =>
  promise.then(
    (id) => ({ id, code: null as string | null }),
    (error: { code?: string }) => ({ id: null, code: error.code ?? "no code" }),
  );
const ROLLED_BACK = new Error("The first request is rolled back on purpose.");
/** Runs `first` and keeps its transaction open until it is committed or rolled back. */
function hold<T>(token: string, first: (tx: ActorTransaction) => Promise<T>) {
  let started!: (value: T) => void;
  let failed!: (error: unknown) => void;
  let end!: (how: "commit" | "rollback") => void;
  const answered = new Promise<T>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  const ending = new Promise<"commit" | "rollback">((resolve) => {
    end = resolve;
  });
  const done = withActor(token, async (tx) => {
    const value = await first(tx);
    started(value);
    if ((await ending) === "rollback") throw ROLLED_BACK;
    return value;
  });
  void done.catch(failed);
  return { answered, end, done };
}

/** The second request arrives while the first is open; `meanwhile` runs while it waits. */
async function race(
  write: Write,
  second: string,
  how: "commit" | "rollback",
  meanwhile = async () => {},
) {
  const { token } = people[write.from];
  const key = randomUUID();
  const first = hold(token, send(write, key, "Izmisljeni tekst."));
  let repeating: ReturnType<typeof settle>;
  try {
    await first.answered;
    repeating = settle(withActor(token, send(write, key, second)));
    await waitForBlocked(write.call);
    await meanwhile();
  } finally {
    first.end(how);
  }
  let id: string | null = null;
  if (how === "commit") id = await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return { first: id, outcome: await repeating };
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-teaching-key-${suffix}`,
    ]);
    for (const [name, { id, token }] of Object.entries(people)) {
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          institutionId,
          `https://issuer-${suffix}.test`,
          `sub-${name}`,
          `${name}@${suffix}.example`,
        ],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student')`,
      [courseId, institutionId, people.vesna.id, people.ana.id],
    );
    await client.query(
      "INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
      [assignmentId, courseId, institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day', now() + interval '1 day',
               'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
      [assignmentId, people.vesna.id],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [`project-${suffix}`, institutionId, assignmentId, people.ana.id],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
       VALUES ($1, $2, $3, $4, 0, $5)`,
      [documentId, institutionId, `project-${suffix}`, people.ana.id, "a".repeat(64)],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4)`,
      [documentId, institutionId, people.ana.id, "a".repeat(64)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

afterAll(async () => {
  try {
    await app.end();
  } finally {
    await cleanUp();
  }
});

async function cleanUp() {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    await client.query(`DELETE FROM ${LEKTA.table} WHERE faculty_name = $1`, LEKTA.values);
    for (const table of [
      "institution.request_key",
      "institution.notification",
      "institution.work_team",
      "institution.assignment_team_setting",
      "collaboration.work_agreement",
      "collaboration.studio_exchange",
      "collaboration.studio_assessment",
      "evidence.event_dispute",
      "collaboration.group_guide",
      "institution.course_week_material",
      "institution.course_week",
      "institution.questionnaire_question",
      "institution.questionnaire",
      "institution.lekta_faculty_request_quota",
      "identity.problem_report_status_event",
      "identity.problem_report",
      "audit.teacher_role_event",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "audit.lti_score_event",
      "institution.lti_resource_link",
      "institution.lti_account_link",
      "institution.assignment",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ])
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    await client.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await admin.end();
  }
}

describe.each(WRITES)("$call over two real connections", (write) => {
  it("writes once when the same request is sent twice at once", async () => {
    const before = await written(write);
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit");
    expect(outcome).toEqual({ id: first, code: null });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("refuses another text under the key once the first one is written", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "commit");
    expect(outcome).toEqual({ id: null, code: "ZD409" });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("writes the second request when the first one is rolled back", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect((await written(write)).filter((id) => !before.includes(id))).toEqual([outcome.id]);
  });
});

describe("submit_lekta_faculty_request_with_key over two real connections", () => {
  it("stores the first names once, whatever the repeat names", async () => {
    const { outcome } = await race(LEKTA, "Drugi tekst.", "commit");
    expect(outcome.code).toBeNull();
    expect(await lektaNames()).toEqual(["Izmisljeni tekst."]);
  });

  it("stores the second request when the first one is rolled back", async () => {
    const { outcome } = await race(LEKTA, "Drugi tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect((await lektaNames()).sort()).toEqual(["Drugi tekst.", "Izmisljeni tekst."]);
  });
});

describe("teacher_create_team_with_key over two real connections", () => {
  const TEAM: Write = {
    from: "vesna",
    call: "teacher_create_team_with_key",
    // A team has no content: the text takes no part in the request.
    sql: "SELECT app.teacher_create_team_with_key($3, $1) AS id WHERE $2::text IS NOT NULL",
    values: [assignmentId],
    table: "institution.work_team",
  };
  beforeAll(async () => {
    await admin.query(
      `INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by)
       VALUES ($1, $2, true, 2, 3, 'teacher_assigned', $3)`,
      [institutionId, assignmentId, people.vesna.id],
    );
  });

  it("creates one team when the same request is sent twice at once", async () => {
    const { first, outcome } = await race(TEAM, "Izmisljeni tekst.", "commit");
    expect(outcome).toEqual({ id: first, code: null });
    expect(await written(TEAM)).toEqual([first]);
  });

  it("creates the team of the second request when the first one is rolled back", async () => {
    const before = await written(TEAM);
    const { outcome } = await race(TEAM, "Izmisljeni tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect((await written(TEAM)).filter((id) => !before.includes(id))).toEqual([outcome.id]);
  });
});

/** The studio answers only that the change is stored: the rows tell what was written. */
const STUDIO: Write[] = [
  {
    from: "ana",
    call: "write_studio_exchange_with_key",
    sql: `SELECT NULL AS id FROM collaboration.write_studio_exchange_with_key($3, 'portfolio',
      jsonb_build_object('op', 'create', 'lane', 'portfolio', 'period', 'Listopad', 'skill', 'Izvori', 'text', $2::text)::text, $1)`,
    values: [documentId],
    table: "collaboration.studio_exchange",
  },
  {
    from: "vesna",
    call: "write_studio_assessment_with_key",
    sql: `SELECT NULL AS id FROM collaboration.write_studio_assessment_with_key($3,
      jsonb_build_object('op', 'open', 'kind', 'rubric', 'nodeId', 'p1', 'topic', $2::text)::text, $1)`,
    values: [documentId],
    table: "collaboration.studio_assessment",
  },
];
describe.each(STUDIO)("$call over two real connections", (write) => {
  it.each([
    ["the same request sent twice at once", "Izmisljeni tekst.", "commit", null],
    ["another text under the key", "Drugi tekst.", "commit", "ZD409"],
    ["the second request after a rollback", "Drugi tekst.", "rollback", null],
  ] as const)("writes once: %s", async (_name, second, how, code) => {
    const before = await written(write);
    const { outcome } = await race(write, second, how);
    expect(outcome.code).toBe(code);
    expect(await written(write)).toHaveLength(before.length + 1);
  });
});

describe("lti_score_begin_with_key over two real connections", () => {
  type Begun =
    | { repeated: false; targets: { eventId: string }[] }
    | { repeated: true; sent: number; confirmed: boolean };
  const begin = (key: string, given: number) => async (tx: ActorTransaction) =>
    (
      await tx.query<{ begun: Begun }>(
        "SELECT app.lti_score_begin_with_key($1, $2, $3, $4, 10, NULL) AS begun",
        [assignmentId, people.ana.id, key, given],
      )
    ).rows[0]!.begun;
  const { token } = people.vesna;
  const events = (begun: Begun) => {
    if (begun.repeated) throw new Error("Expected a new sending.");
    return begun.targets.map(({ eventId }) => eventId);
  };
  /** The recorded sendings: attempt_id and the ids of its records. */
  const attempts = async () =>
    new Map(
      (
        await admin.query<{ attempt: string; ids: string[] }>(
          `SELECT attempt_id AS attempt, array_agg(id::text ORDER BY id) AS ids
             FROM audit.lti_score_event WHERE institution_id = $1 GROUP BY attempt_id`,
          [institutionId],
        )
      ).rows.map(({ attempt, ids }) => [attempt, ids]),
    );
  const NOT_CONFIRMED = { repeated: true, sent: 2, confirmed: false };

  beforeAll(async () => {
    for (const platform of ["a", "b"]) {
      const issuer = `https://${platform}-${suffix}.example.invalid`;
      await admin.query(
        `INSERT INTO institution.lti_resource_link (institution_id, issuer, client_id, deployment_id,
           resource_link_id, assignment_id, lineitem_url, linked_by, linked_at)
         VALUES ($1, $2, 'client', 'd-1', 'r-1', $3, $4, $5, now())`,
        [institutionId, issuer, assignmentId, `${issuer}/lineitems/1`, people.vesna.id],
      );
      await admin.query(
        `INSERT INTO institution.lti_account_link (institution_id, issuer, platform_user_id, user_id)
         VALUES ($1, $2, 'sub-ana', $3)`,
        [institutionId, issuer, people.ana.id],
      );
    }
  });

  it("answers a repeat sent while the first is open or still sending as not confirmed", async () => {
    const before = (await attempts()).size;
    const key = randomUUID();
    const first = hold(token, begin(key, 7));
    let repeating: Promise<Begun>;
    try {
      await first.answered;
      repeating = withActor(token, begin(key, 7));
      void repeating.catch(() => undefined);
      await waitForBlocked("lti_score_begin_with_key");
    } finally {
      first.end("commit");
    }
    const ids = events(await first.done);
    expect(ids).toHaveLength(2);
    expect(await repeating).toEqual(NOT_CONFIRMED);
    // The pending records are committed, and the first request is now calling the platforms.
    expect(await withActor(token, begin(key, 7))).toEqual(NOT_CONFIRMED);
    const record = (id: string) =>
      withActor(token, (tx) => tx.query("SELECT app.lti_score_outcome($1, 'sent')", [id]));
    await record(ids[0]!);
    expect(await withActor(token, begin(key, 7))).toEqual(NOT_CONFIRMED);
    await record(ids[1]!);
    expect(await withActor(token, begin(key, 7))).toEqual({ ...NOT_CONFIRMED, confirmed: true });
    expect((await attempts()).size).toBe(before + 1);
  });

  it("keeps two sendings for one student with different keys apart", async () => {
    const keys = [randomUUID(), randomUUID()] as const;
    // Both are open at once: neither the student nor the assignment tells their records apart.
    const first = hold(token, begin(keys[0], 7));
    const second = hold(token, begin(keys[1], 8));
    try {
      await Promise.all([first.answered, second.answered]);
    } finally {
      first.end("commit");
      second.end("commit");
    }
    const sent = [events(await first.done), events(await second.done)] as const;
    const kept = await attempts();
    for (const ids of sent) expect(kept.get(ids[0]!)).toEqual([...ids].sort());
    // The outcome of one sending says nothing about the other.
    for (const id of sent[0]) {
      await withActor(token, (tx) => tx.query("SELECT app.lti_score_outcome($1, 'sent')", [id]));
    }
    expect(await withActor(token, begin(keys[0], 7))).toEqual({
      ...NOT_CONFIRMED,
      confirmed: true,
    });
    expect(await withActor(token, begin(keys[1], 8))).toEqual(NOT_CONFIRMED);
  });

  it("sends for the second request when the first one is rolled back", async () => {
    const before = (await attempts()).size;
    const key = randomUUID();
    const first = hold(token, begin(key, 7));
    let next: Promise<Begun>;
    try {
      await first.answered;
      next = withActor(token, begin(key, 7));
      void next.catch(() => undefined);
      await waitForBlocked("lti_score_begin_with_key");
    } finally {
      first.end("rollback");
    }
    await expect(first.done).rejects.toBe(ROLLED_BACK);
    expect(events(await next)).toHaveLength(2);
    expect((await attempts()).size).toBe(before + 1);
  });
});

describe("access that ends while the repeat waits", () => {
  it("refuses a report from a course the reporter has left", async () => {
    const course = WRITES.find(({ call }) => call === "submit_problem_report_with_key")!;
    const write: Write = { ...course, from: "ana" };
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
      await admin.query(
        "UPDATE institution.course_member SET member_to = now() WHERE course_id = $1 AND user_id = $2",
        [courseId, people.ana.id],
      );
    });
    expect(first).not.toBeNull();
    // The code the action answers for any course the reporter is not in.
    expect(outcome).toEqual({ id: null, code: "ZD422" });
  });
});
