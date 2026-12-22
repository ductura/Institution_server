// ARH-S9a: GET /api/v1/mentorship-assignments/{assignmentId} over real PostgreSQL with
// RLS, a ductus_app login and the real createWithActor, through the mounted route. The
// course route, mounted beside it, must answer 404 for the same assignment: it has no
// course. Every person, token and text is invented; random ids of one random institution,
// removed afterwards.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import {
  createAssignmentCurrentVersionRouteFor,
  createDatabases,
  createLayers,
  createMentorshipAssignmentRouteFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";
import { SESSION_COOKIE_NAME } from "../../server/session/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The mentorship assignment test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 2,
  application_name: `it_mentorship_assignment_${suffix}`,
});

const institutionId = randomUUID();
const mentorshipId = randomUUID();
const assignmentId = randomUUID();
// Mira mentors Ana; Petra is a teacher with no relation to that mentorship; Zora is the
// teacher Mira proposes as the substitute and Dado the account on its decision (a teacher:
// only the operator appoints an administrator).
const names = ["mira", "petra", "ana", "zora", "dado"] as const;
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
let server: Running;

const get = (name: Name, id = assignmentId, path = "mentorship-assignments") =>
  fetch(`http://127.0.0.1:${server.port}/api/v1/${path}/${id}`, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${people[name].token}` },
  });

beforeAll(async () => {
  const client = await admin.connect();
  try {
    const q = (text: string, values: unknown[] = []) => client.query(text, values);
    await q("BEGIN");
    await q("SET CONSTRAINTS ALL DEFERRED");
    await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-ment-${suffix}`,
    ]);
    for (const name of names) {
      const { id, token } = people[name];
      await q(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, institutionId, `https://issuer-${suffix}.test`, name, `${name}@${suffix}.example`],
      );
      await q(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    for (const [name, role] of [
      ["mira", "teacher"],
      ["petra", "teacher"],
      ["zora", "teacher"],
      ["dado", "teacher"],
    ] as const)
      await q(
        "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, $3, now())",
        [institutionId, people[name].id, role],
      );
    await q(
      `INSERT INTO institution.faculty_work_rule (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed)
       VALUES ($1, 'master_thesis', 'prohibited', '{}', 'basic', false)`,
      [institutionId],
    );
    await q(
      `INSERT INTO institution.faculty_rule_version
         (institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin)
       VALUES ($1, 'master_thesis', 1, 'prohibited', '{}', 'basic', false, 'operator')`,
      [institutionId],
    );
    await q(
      `INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at)
       VALUES ($1, $2, $3, $4, 'master_thesis', now() - interval '30 days')`,
      [mentorshipId, institutionId, people.mira.id, people.ana.id],
    );
    await q(
      "INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
      [assignmentId, mentorshipId, institutionId, people.mira.id],
    );
    await q(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmišljeni diplomski rad', 'Upute za izmišljeni mentorski rad.', 'master_thesis',
               now() - interval '1 day', now() + interval '365 days', 'prohibited', ARRAY[]::text[], 'basic', false, $2)`,
      [assignmentId, people.mira.id],
    );
    await q("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createAssignmentCurrentVersionRouteFor({ withActor: createWithActor(app) }),
      createMentorshipAssignmentRouteFor({ withActor: createWithActor(app) }),
    ],
  });
});

afterAll(async () => {
  await server?.close();
  await app.end();
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "audit.access_log",
      "institution.assignment",
      "institution.mentor_substitution",
      "institution.mentorship",
      "institution.faculty_work_rule",
      "institution.faculty_rule_version",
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
});

it("gives the mentor the current version, with no course", async () => {
  const response = await get("mira");
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({
    assignmentId,
    versionNo: 1,
    title: "Izmišljeni diplomski rad",
    workType: "master_thesis",
  });
  expect(body).not.toHaveProperty("courseId");
});

it("answers one 404 to everyone else, for an unknown id and on the course route (C-23)", async () => {
  const answers = new Set<string>();
  for (const response of [
    await get("ana"),
    await get("petra"),
    await get("dado"),
    await get("mira", randomUUID()),
    await get("mira", assignmentId, "institution/assignments"),
  ]) {
    expect(response.status).toBe(404);
    const { requestId, ...rest } = (await response.json()) as Record<string, unknown>;
    expect(requestId).toEqual(expect.any(String));
    answers.add(JSON.stringify(rest));
  }
  expect(answers.size).toBe(1);
});

it("gives the substitute the version only while the substitution is confirmed, in its period and not ended", async () => {
  const propose = async (startsIn: string, endsIn: string) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO institution.mentor_substitution
         (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, now() + $5::interval, now() + $6::interval) RETURNING id`,
      [institutionId, mentorshipId, people.mira.id, people.zora.id, startsIn, endsIn],
    );
    return rows[0]!.id;
  };
  const decide = (id: string, decision: "confirmed" | "declined") =>
    admin.query(
      `UPDATE institution.mentor_substitution
          SET decision = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
      [id, decision, people.dado.id],
    );
  const status = async () => (await get("zora")).status;

  expect(await status()).toBe(404);
  await decide(await propose("-2 days", "-1 day"), "confirmed"); // over
  await decide(await propose("1 day", "2 days"), "confirmed"); // not yet begun
  await decide(await propose("-1 day", "1 day"), "declined");
  const live = await propose("-1 day", "1 day");
  expect(await status()).toBe(404); // the live one is still undecided
  await decide(live, "confirmed");
  const response = await get("zora");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ assignmentId, versionNo: 1 });
  expect((await get("mira")).status).toBe(200);
  await admin.query("UPDATE institution.mentor_substitution SET ended_at = now() WHERE id = $1", [
    live,
  ]);
  expect(await status()).toBe(404);
});

it("answers 404 to the mentor once the mentorship has ended", async () => {
  await admin.query("UPDATE institution.mentorship SET ended_at = now() WHERE id = $1", [
    mentorshipId,
  ]);
  expect((await get("mira")).status).toBe(404);
});
