import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: an official record sent twice at once is written once. pgTAP (db/main/tests/451) runs in
// one transaction and cannot race two calls, so here two real connections do: the second request
// arrives while the first is still open and waits. The eight actions stand on the shared key. Every
// person, course and text is invented; random ids of one random institution, removed afterwards.
// Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The records key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_records_key_${suffix}`;
const admin = new pg.Pool({
  application_name: `${applicationName}-admin`,
  connectionString: SAFE_ADMIN_URL,
  max: 2,
});
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const mentorshipId = randomUUID();
const documentId = `doc-ana-${suffix}`;
/** What the actions stand on, made through the actions themselves before the tests. */
const made = { placement: "", questionnaire: "", question: "", incident: "" };
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = {
  vesna: person(),
  marko: person(),
  ana: person(),
  iva: person(),
  lea: person(),
  // Two more administrators: the last one of an institution cannot be removed.
  jura: person(),
  petra: person(),
  // A second teacher of the course: each of the two loses it in a test of their own.
  nora: person(),
};
type Name = keyof typeof people;

type Write = {
  from: Name;
  call: string;
  sql: string;
  values: () => unknown[];
  table: string;
  /** Defaults to `id`. */
  id?: string;
  /** The journal of the platform belongs to its operator, every other table to the institution. */
  owner?: "operator_id";
};
/** What stays the same in a repeat: `replayed` tells the two apart and is left out. */
const INCIDENT = "concat_ws(' ', incident_id, state, public_message, opened_at, operator_id)";
/** $1 is the key and $2 the text, which stands for the content; `answer` is what the caller gets. */
const WRITES: Write[] = [
  {
    from: "iva",
    call: "place_legal_hold_with_key",
    sql: "SELECT app.place_legal_hold_with_key($1, 'work', $3, $2)::text AS answer",
    values: () => [documentId],
    table: "evidence.legal_hold",
  },
  {
    from: "iva",
    call: "publish_thesis_form_with_key",
    sql: "SELECT f::text AS answer FROM app.publish_thesis_form_with_key($1, 'prijava-teme', $2, '{master_thesis}', true) f",
    values: () => [],
    table: "institution.thesis_form",
    id: "version",
  },
  {
    from: "marko",
    call: "open_practice_placement_with_key",
    sql: "SELECT app.open_practice_placement_with_key($3, $1, $2, current_date - 5, current_date + 5)::text AS answer",
    values: () => [mentorshipId],
    table: "institution.practice_placement",
  },
  {
    from: "ana",
    call: "add_practice_entry_with_key",
    sql: "SELECT app.add_practice_entry_with_key($3, $1, current_date - 1, 4, $2, NULL)::text AS answer",
    values: () => [made.placement],
    table: "institution.practice_entry",
  },
  {
    from: "vesna",
    call: "manual_questionnaire_response_with_key",
    sql: `SELECT 'entered' || app.manual_questionnaire_response_with_key(
            $3, $1, jsonb_build_array(jsonb_build_object('questionId', $4::text, 'value', $2::text)))::text AS answer`,
    values: () => [made.questionnaire, made.question],
    table: "institution.questionnaire_response",
  },
  {
    from: "vesna",
    call: "add_peer_review_calibration_sample_with_key",
    sql: `SELECT app.add_peer_review_calibration_sample_with_key(
            $3, $1, $2, 'Tekst uzorka.', '{"r1": 4}')::text AS answer`,
    values: () => [assignmentId],
    table: "institution.peer_review_calibration_sample",
  },
  {
    from: "lea",
    call: "operator_ops_incident_open_with_key",
    sql: `SELECT ${INCIDENT} AS answer
            FROM app.operator_ops_incident_open_with_key($1, $3, NULL, 'investigating', $2, NULL)`,
    values: () => [institutionId],
    table: "identity.ops_incident",
  },
  {
    from: "lea",
    call: "operator_ops_incident_update_with_key",
    sql: `SELECT ${INCIDENT} AS answer
            FROM app.operator_ops_incident_update_with_key($3, $1, 'monitoring', $2, NULL)`,
    values: () => [made.incident],
    table: "audit.ops_journal",
    owner: "operator_id",
  },
];

const send = (write: Write, key: string, text: string) => async (tx: ActorTransaction) =>
  (await tx.query<{ answer: string }>(write.sql, [key, text, ...write.values()])).rows[0]!.answer;
const written = async ({ table, id, owner }: Write) =>
  (
    await admin.query<{ id: string }>(
      `SELECT ${id ?? "id"}::text AS id FROM ${table} WHERE ${owner ?? "institution_id"} = $1`,
      [owner === undefined ? institutionId : people.lea.id],
    )
  ).rows.map((row) => row.id);

/** Waits until a call of `name` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(name: string, application = applicationName, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [application, `%${name}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${name} did not reach PostgreSQL and wait on another transaction.`);
}

const settle = (promise: Promise<string>) =>
  promise.then(
    (answer) => ({ answer: answer as string | null, code: null as string | null }),
    (error: { code?: string }) => ({ answer: null, code: error.code ?? "no code" }),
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
  let answer: string | null = null;
  if (how === "commit") answer = await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return { first: answer, outcome: await repeating };
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-records-key-${suffix}`,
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
    // The operator's confirmation is what admits the administrator row.
    await client.query(
      `WITH appointed AS (
         INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
         VALUES ($1, $2, 'teacher', now()), ($1, $3, 'teacher', now()), ($1, $7, 'teacher', now()),
                ($1, $4, 'admin', now()), ($1, $5, 'admin', now()), ($1, $6, 'admin', now())
         RETURNING id, institution_id, user_id, role
       )
       INSERT INTO audit.teacher_role_event
         (institution_id, role_id, teacher_id, role, kind, actor_id, request_ref, occurred_at)
       SELECT institution_id, id, user_id, role, 'confirmed', NULL, 'Izmisljeni zahtjev', now()
       FROM appointed WHERE role = 'admin'`,
      [
        institutionId,
        people.vesna.id,
        people.marko.id,
        people.iva.id,
        people.jura.id,
        people.petra.id,
        people.nora.id,
      ],
    );
    await client.query(
      "INSERT INTO identity.platform_operator (user_id, institution_id) VALUES ($1, $2)",
      [people.lea.id, institutionId],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student'), ($1, $2, $5, 'teacher')`,
      [courseId, institutionId, people.vesna.id, people.ana.id, people.nora.id],
    );
    await client.query(
      `INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
       VALUES ($1, $2, $3, $4, 'master_thesis')`,
      [mentorshipId, institutionId, people.marko.id, people.ana.id],
    );
    await client.query(
      `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4)`,
      [assignmentId, courseId, institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day', now() + interval '1 day',
               'partially_allowed', ARRAY[]::text[], 'extended', true, $2)`,
      [assignmentId, people.vesna.id],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [`project-${documentId}`, institutionId, assignmentId, people.ana.id],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
       VALUES ($1, $2, $3, $4, 0, $5)`,
      [documentId, institutionId, `project-${documentId}`, people.ana.id, "a".repeat(64)],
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
  const ask = (from: Name, sql: string, values: unknown[]) =>
    withActor(
      people[from].token,
      async (tx) => (await tx.query<{ answer: string }>(sql, values)).rows[0]!.answer,
    );
  await ask(
    "vesna",
    `SELECT r::text AS answer FROM app.set_peer_review_round(
       $1, now() - interval '1 hour', now() + interval '1 day', 2, '[{"key": "r1", "label": "Rubrika"}]') r`,
    [assignmentId],
  );
  made.questionnaire = await ask(
    "vesna",
    `SELECT app.create_questionnaire($1, 'Izmisljeni upitnik', '[{"kind": "text", "text": "Pitanje?"}]')::text AS answer`,
    [courseId],
  );
  await ask("vesna", "SELECT app.set_questionnaire_state($1, 'open')::text AS answer", [
    made.questionnaire,
  ]);
  made.question = (
    await admin.query<{ id: string }>(
      "SELECT id FROM institution.questionnaire_question WHERE questionnaire_id = $1",
      [made.questionnaire],
    )
  ).rows[0]!.id;
  made.placement = await ask(
    "marko",
    "SELECT app.open_practice_placement($1, 'Izmisljena udruga', current_date - 5, current_date + 5)::text AS answer",
    [mentorshipId],
  );
  made.incident = await ask(
    "lea",
    "SELECT incident_id::text AS answer FROM app.operator_ops_incident_open($1, NULL, 'investigating', 'Izmisljena biljeska', NULL)",
    [institutionId],
  );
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
    await client.query("DELETE FROM audit.ops_journal WHERE operator_id = $1", [people.lea.id]);
    for (const table of [
      "institution.request_key",
      "institution.notification",
      "evidence.legal_hold",
      "institution.thesis_form",
      "institution.practice_entry",
      "institution.practice_placement",
      "institution.questionnaire_answer",
      "institution.questionnaire_participation",
      "institution.questionnaire_response",
      "institution.questionnaire_question",
      "institution.questionnaire",
      "institution.peer_review_calibration_sample",
      "institution.peer_review_round",
      "identity.ops_incident",
      "identity.platform_operator",
      "audit.teacher_role_event",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "institution.assignment",
      "institution.mentorship",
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
    expect(outcome).toEqual({ answer: first, code: null });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("refuses another text under the key once the first one is written", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "commit");
    expect(outcome).toEqual({ answer: null, code: "ZD409" });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("writes the second request when the first one is rolled back", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect(await written(write)).toHaveLength(before.length + 1);
  });
});

const LEAVES_COURSE =
  "UPDATE institution.course_member SET member_to = now() WHERE user_id = $1 AND role = 'teacher'";

describe("access that ends while the repeat waits", () => {
  const ends: [string, string, string, string, () => string][] = [
    [
      "open_practice_placement_with_key",
      "a former mentor",
      "ZD404",
      "UPDATE institution.mentorship SET ended_at = now() WHERE id = $1",
      () => mentorshipId,
    ],
    [
      "publish_thesis_form_with_key",
      "a former administrator",
      "ZD403",
      "UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = $1",
      () => people.iva.id,
    ],
    [
      "operator_ops_incident_open_with_key",
      "a former operator",
      "ZD403",
      "UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = $1",
      () => people.lea.id,
    ],
    [
      "manual_questionnaire_response_with_key",
      "a former teacher of the course",
      "ZD404",
      LEAVES_COURSE,
      () => people.vesna.id,
    ],
  ];
  it.each(ends)("%s: refuses %s", async (call, _who, code, sql, id) => {
    const write = WRITES.find((candidate) => candidate.call === call)!;
    const before = await written(write);
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
      await admin.query(sql, [id()]);
    });
    expect(first).not.toBeNull();
    expect(outcome).toEqual({ answer: null, code });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  // The first request leaves no sheet and no key, so the waiting one would be the one that writes.
  it("manual_questionnaire_response_with_key: a former teacher writes nothing after a rollback", async () => {
    const paper = WRITES.find(({ call }) => call === "manual_questionnaire_response_with_key")!;
    const write: Write = { ...paper, from: "nora" };
    const before = await written(write);
    const { outcome } = await race(write, "Izmisljeni tekst.", "rollback", async () => {
      await admin.query(LEAVES_COURSE, [people.nora.id]);
    });
    expect(outcome).toEqual({ answer: null, code: "ZD404" });
    expect(await written(write)).toHaveLength(before.length);
  });

  // Its check locks the role, so the role cannot end under a hold that is being written.
  it("place_legal_hold_with_key: the role ends only after both requests", async () => {
    const write: Write = { ...WRITES[0]!, from: "jura" };
    let removed!: Promise<unknown>;
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
      removed = admin.query(ends[1]![3], [people.jura.id]);
      await waitForBlocked("UPDATE institution.institution_role", `${applicationName}-admin`);
    });
    await removed;
    expect(outcome).toEqual({ answer: first, code: null });
    const late = settle(withActor(people.jura.token, send(write, randomUUID(), "Kasno.")));
    expect(await late).toEqual({ answer: null, code: "ZD403" });
  });
});
