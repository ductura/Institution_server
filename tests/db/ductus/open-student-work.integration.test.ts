import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REVISION_ZERO_V4_SHA256 } from "../../../server/domain/document/revision-zero.ts";
import { createWithActor, type WithActor } from "../../../server/database/with-actor.ts";
import { createActorReader, createWorkOpener } from "../../../server/database/index.ts";
import { createEvidenceOpenRoute } from "../../../server/http/index.ts";

import { postTestRoute, startTestRoute } from "./http-route.ts";
import { requireLoopbackDatabaseUrl } from "../loopback-database-url.ts";

// B-8 step 2 / DAN-83 (docs/BACKEND.md 4.13, pgTAP rows): pgTAP runs in one
// transaction and cannot race two first calls. Here two app connections open
// the same student's work on the same assignment at once, as two tabs would:
// the lookup in app.open_student_work cannot see the other's uncommitted
// project, so only the unique key decides. The second call must wait for the
// first and return the same work, never a second project or an error. Runs
// against the compose stack the Local stack CI job migrates; loopback only;
// one random login and random synthetic rows, removed afterwards.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The open-work race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const login = `it_open_work_${suffix}`;
const applicationName = `it_open_work_${suffix}`;
const password = randomBytes(24).toString("hex");
const token = randomBytes(32).toString("base64url");
const institutionId = randomUUID();
const teacherId = randomUUID();
const studentId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
// DAN-331 (F-137): a second assignment whose work only the start request makes.
const startAssignmentId = randomUUID();
const raceAssignmentId = randomUUID();
const domainId = randomUUID();
const ORIGIN = "http://localhost:3000";

const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 1 });
let appPool: pg.Pool;
let withActor: WithActor;
let server: Awaited<ReturnType<typeof startTestRoute>>;
let fixtureReady = false;

type OpenRow = {
  outcome: string;
  document_id: string | null;
  current_revision: string | null;
  document_hash: string | null;
};
const openSql =
  "SELECT outcome, document_id, current_revision, document_hash FROM app.open_student_work($1)";

function applicationUrl() {
  const url = new URL(SAFE_ADMIN_URL);
  url.username = login;
  url.password = password;
  url.searchParams.set("application_name", applicationName);
  return url.href;
}

async function waitForBlockedOpen(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.usename = $1 AND a.application_name = $2 AND a.state = 'active'
            AND a.query ILIKE '%open_student_work%'
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [login, applicationName],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The second call did not reach PostgreSQL and wait on the first transaction.");
}

async function insertFixture() {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-${suffix}`,
    ]);
    for (const [id, name] of [
      [teacherId, "teacher"],
      [studentId, "student"],
    ] as const) {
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
    }
    await client.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token, studentId, institutionId],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Open ${suffix}`, teacherId],
    );
    await client.query(
      `WITH m AS (INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'student')
       RETURNING user_id, institution_id, role)
       -- F4S-V4-STUDENT: every student's last login released the student affiliation.
       INSERT INTO identity.student_affiliation (user_id, institution_id)
       SELECT user_id, institution_id FROM m WHERE role = 'student' ON CONFLICT (user_id) DO NOTHING`,
      [courseId, institutionId, studentId],
    );
    for (const id of [assignmentId, startAssignmentId, raceAssignmentId]) {
      await client.query(
        `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, 1, $4)`,
        [id, courseId, institutionId, teacherId],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, created_by)
         VALUES ($1, 1, 'Synthetic race', 'Synthetic concurrency fixture.', 'essay',
                 now() - interval '1 day', now() + interval '1 day', 'partially_allowed',
                 ARRAY[]::text[], 'extended', false, $2)`,
        [id, teacherId],
      );
      await client.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 1, $2, $3)`,
        [id, studentId, institutionId],
      );
    }
    await client.query(
      "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
      [domainId, institutionId],
    );
    await client.query("COMMIT");
    fixtureReady = true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function removeFixture() {
  if (!fixtureReady) return;
  await admin.query("BEGIN");
  try {
    // Disposable synthetic rows only; the append-only triggers stay active in
    // normal operation (same teardown as the evidence race test).
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM evidence.package WHERE institution_id = $1", [institutionId]);
    await admin.query("DELETE FROM evidence.document_checkpoint WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM evidence.document_revision WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM evidence.document WHERE institution_id = $1", [institutionId]);
    await admin.query("DELETE FROM evidence.project WHERE institution_id = $1", [institutionId]);
    await admin.query("DELETE FROM evidence.domain WHERE institution_id = $1", [institutionId]);
    const assignments = [assignmentId, startAssignmentId, raceAssignmentId];
    await admin.query(
      "DELETE FROM institution.notice_acknowledgment WHERE assignment_id = ANY ($1)",
      [assignments],
    );
    await admin.query("DELETE FROM institution.assignment_version WHERE assignment_id = ANY ($1)", [
      assignments,
    ]);
    await admin.query("DELETE FROM institution.assignment WHERE id = ANY ($1)", [assignments]);
    await admin.query("DELETE FROM institution.course_member WHERE course_id = $1", [courseId]);
    await admin.query("DELETE FROM institution.course WHERE id = $1", [courseId]);
    await admin.query("DELETE FROM identity.session WHERE user_id = $1", [studentId]);
    await admin.query(
      `DELETE FROM identity.student_affiliation WHERE user_id IN (SELECT id FROM identity.user_account WHERE institution_id = $1)`,
      [institutionId],
    );
    await admin.query("DELETE FROM identity.user_account WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  }
}

beforeAll(async () => {
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await insertFixture();
  appPool = new pg.Pool({ connectionString: applicationUrl(), max: 2 });
  withActor = createWithActor(appPool);
  server = await startTestRoute(
    createEvidenceOpenRoute({
      actorReader: createActorReader(withActor),
      workOpener: createWorkOpener(withActor),
    }),
    ORIGIN,
  );
});

afterAll(async () => {
  await server?.close();
  await appPool?.end();
  let cleanupError: unknown;
  try {
    await removeFixture();
  } catch (error) {
    cleanupError = error;
  }
  try {
    const drop = await admin.query<{ ddl: string }>(
      "SELECT format('DROP ROLE IF EXISTS %I', $1::text) AS ddl",
      [login],
    );
    await admin.query(drop.rows[0]!.ddl);
  } finally {
    await admin.end();
  }
  if (cleanupError) throw cleanupError;
});

describe("opening a student's work concurrently", () => {
  it("creates one work when two tabs open it at once; the second gets the same", async () => {
    let firstResult!: (row: OpenRow) => void;
    let rejectFirst!: (error: unknown) => void;
    let releaseFirst!: () => void;
    const firstQuery = new Promise<OpenRow>((resolve, reject) => {
      firstResult = resolve;
      rejectFirst = reject;
    });
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const firstRun = withActor(token, async (tx) => {
      const row = (await tx.query<OpenRow>(openSql, [assignmentId])).rows[0]!;
      firstResult(row);
      await holdFirst; // Keep the uncommitted work until the second call waits on it.
      return row;
    });
    void firstRun.catch(rejectFirst);
    let firstRow: OpenRow;
    let secondRun: Promise<OpenRow> | undefined;
    let secondAnsweredBeforeRelease: boolean;
    try {
      firstRow = await firstQuery;
      secondRun = withActor(
        token,
        async (tx) => (await tx.query<OpenRow>(openSql, [assignmentId])).rows[0]!,
      );
      secondAnsweredBeforeRelease = await Promise.race([
        secondRun!.then(
          () => true,
          () => true,
        ),
        waitForBlockedOpen().then(() => false),
      ]);
    } finally {
      releaseFirst();
      await Promise.allSettled([firstRun, ...(secondRun ? [secondRun] : [])]);
    }
    const secondRow = await secondRun!;

    expect(secondAnsweredBeforeRelease).toBe(false);
    expect(firstRow).toMatchObject({
      outcome: "opened",
      current_revision: "0",
      // KR-V4-SRV: a new text work is document v4 and records ductus-edit-steps-v4.
      document_hash: REVISION_ZERO_V4_SHA256,
    });
    expect(secondRow).toEqual(firstRow);
    const counts = await admin.query<{
      projects: number;
      documents: number;
      checkpoints: number;
      packages: number;
    }>(
      `SELECT (SELECT count(*)::int FROM evidence.project WHERE institution_id = $1) AS projects,
              (SELECT count(*)::int FROM evidence.document WHERE institution_id = $1) AS documents,
              (SELECT count(*)::int FROM evidence.document_checkpoint WHERE institution_id = $1) AS checkpoints,
              (SELECT count(*)::int FROM evidence.package WHERE institution_id = $1) AS packages`,
      [institutionId],
    );
    expect(counts.rows[0]).toEqual({ projects: 1, documents: 1, checkpoints: 1, packages: 1 });
  });
});

describe("the open route makes a work only when asked to start it (DAN-331, F-137)", () => {
  const open = (body: unknown) =>
    postTestRoute(server, ORIGIN, "/api/v1/evidence/open", token, body);
  // Every evidence and institution row of this file's institution, as text.
  const print = async () =>
    (
      await admin.query<{ rows: string }>(
        `SELECT string_agg(r, '|' ORDER BY r) AS rows FROM (
       SELECT 'j' || row_to_json(x)::text FROM evidence.project x WHERE institution_id = $1 UNION ALL
       SELECT 'd' || row_to_json(x)::text FROM evidence.document x WHERE institution_id = $1 UNION ALL
       SELECT 'r' || row_to_json(x)::text FROM evidence.document_revision x WHERE institution_id = $1 UNION ALL
       SELECT 'k' || row_to_json(x)::text FROM evidence.document_checkpoint x WHERE institution_id = $1 UNION ALL
       SELECT 'p' || row_to_json(x)::text FROM evidence.package x WHERE institution_id = $1 UNION ALL
       SELECT 'm' || row_to_json(x)::text FROM institution.course_member x WHERE institution_id = $1 UNION ALL
       SELECT 'n' || row_to_json(x)::text FROM institution.notice_acknowledgment x WHERE institution_id = $1
     ) AS t (r)`,
        [institutionId],
      )
    ).rows[0]?.rows;
  const works = async (assignment = startAssignmentId) =>
    Number(
      (
        await admin.query(
          "SELECT count(*) FROM evidence.project WHERE institution_id = $1 AND assignment_id = $2",
          [institutionId, assignment],
        )
      ).rows[0]!.count,
    );

  it("answers 409 not_started and writes nothing without start, then makes one work with it", async () => {
    const before = await print();
    for (const body of [
      { assignmentId: startAssignmentId },
      { assignmentId: startAssignmentId, start: false },
    ]) {
      const response = await open(body);
      expect([response.status, await response.json()]).toEqual([409, { status: "not_started" }]);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    for (const start of [null, "true", 1]) {
      expect((await open({ assignmentId: startAssignmentId, start })).status).toBe(422);
    }
    expect(await print()).toEqual(before);
    expect(await works()).toBe(0);

    const started = await open({ assignmentId: startAssignmentId, start: true });
    expect(started.status).toBe(200);
    const body = (await started.json()) as {
      status: string;
      documentId: string;
      currentRevision: number;
    };
    expect(body).toMatchObject({ status: "opened", currentRevision: 0 });
    // Once the work exists, the same answer with or without start.
    for (const again of [
      { assignmentId: startAssignmentId },
      { assignmentId: startAssignmentId, start: true },
    ]) {
      const response = await open(again);
      expect(response.status).toBe(200);
      expect(((await response.json()) as { documentId: string }).documentId).toBe(body.documentId);
    }
    expect(await works()).toBe(1);
  });

  it("two start requests at once make one work", async () => {
    expect(await works(raceAssignmentId)).toBe(0);
    const answers = await Promise.all(
      [1, 2].map(() => open({ assignmentId: raceAssignmentId, start: true })),
    );
    const ids = await Promise.all(
      answers.map(async (answer) => {
        expect(answer.status).toBe(200);
        return ((await answer.json()) as { documentId: string }).documentId;
      }),
    );
    expect(new Set(ids).size).toBe(1);
    expect(await works(raceAssignmentId)).toBe(1);
  });
});
