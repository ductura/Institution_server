// One synthetic course with a teacher, a student and one begun work for each assignment, for the
// tests of work references (ARH-S8c-3b). Every id, name and token is random and invented.
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";

export type Scene = { readonly assignment: string; readonly document: string };

const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });

/** New ids; nothing is written yet. */
export function newWorld() {
  const suffix = randomBytes(4).toString("hex");
  return {
    suffix,
    institution: randomUUID(),
    course: randomUUID(),
    teacher: person(),
    student: person(),
    scene: (name: string): Scene => ({
      assignment: randomUUID(),
      document: `${name}-${suffix}`,
    }),
  };
}

export type World = ReturnType<typeof newWorld>;

export async function inOneTransaction(
  admin: pg.Pool,
  run: (client: pg.PoolClient) => Promise<void>,
): Promise<void> {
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

export function insertWorld(admin: pg.Pool, world: World, scenes: readonly Scene[]): Promise<void> {
  const { suffix, institution, course, teacher, student } = world;
  return inOneTransaction(admin, async (client) => {
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institution,
      `work-ref-${suffix}`,
    ]);
    for (const [name, person] of Object.entries({ teacher, student })) {
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, 'https://idp.example.invalid', $3, $4)`,
        [person.id, institution, `${name}-${suffix}`, `${name}-${suffix}@example.invalid`],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (pg_catalog.sha256(pg_catalog.convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [person.token, person.id, institution],
      );
    }
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institution, teacher.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, 'Izmišljeni kolegij', '2026/2027', 'partially_allowed', $3)`,
      [course, institution, teacher.id],
    );
    await client.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student')`,
      [course, institution, teacher.id, student.id],
    );
    for (const { assignment, document } of scenes) {
      const project = randomUUID();
      await client.query(
        `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, 1, $4)`,
        [assignment, course, institution, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, created_by)
         VALUES ($1, 1, 'Izmišljeni zadatak', 'Izmišljeno.', 'essay', now() - interval '1 day',
                 now() + interval '7 days', 'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
        [assignment, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 1, $2, $3)`,
        [assignment, student.id, institution],
      );
      await client.query("SET LOCAL ROLE ductus_evidence");
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [project, institution, assignment, student.id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
         VALUES ($1, $2, $3, $4, repeat('a', 64))`,
        [document, institution, project, student.id],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
         VALUES ($1, $2, 0, $3, repeat('a', 64))`,
        [document, institution, student.id],
      );
      await client.query("RESET ROLE");
    }
  });
}

/** Deletes every row of the world, also those a test added through the server. */
export function removeWorld(admin: pg.Pool, world: World, scenes: readonly Scene[]): Promise<void> {
  const { institution } = world;
  return inOneTransaction(admin, async (client) => {
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      "DELETE FROM institution.assignment_version WHERE assignment_id = ANY ($1::uuid[])",
      [scenes.map(({ assignment }) => assignment)],
    );
    // The catalogue, not a list by hand: a request through the server also writes rows of logs and
    // quotas, and a later file of the same database counts them.
    const { rows: tables } = await client.query<{ name: string }>(
      `SELECT c.oid::regclass::text AS name
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
       WHERE a.attname = 'institution_id' AND NOT a.attisdropped
         AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relpersistence = 'p'`,
    );
    for (const { name } of tables) {
      await client.query(`DELETE FROM ${name} WHERE institution_id = $1`, [institution]);
    }
    await client.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  });
}

/**
 * Turns the labels off for the whole database, or on again as the migrations leave them; a test
 * that turns them off turns them on again. The files of this project run one after another.
 */
export async function useLabels(admin: pg.Pool, on: boolean): Promise<void> {
  await admin.query(
    `CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
     LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT ${on ? "true" : "false"} $$`,
  );
}

/** The synthetic text of every submitted work. */
export const SUBMITTED_TEXT = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Izmišljeni tekst." }] }],
});

/** Submits the begun work of the scene, as it stands, in a minute that nothing else of the scene has. */
export function submitWork(
  admin: pg.Pool,
  world: World,
  scene: Scene,
  body = SUBMITTED_TEXT,
): Promise<void> {
  return inOneTransaction(admin, async (client) => {
    const hash = createHash("sha256").update(body).digest("hex");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO evidence.document_revision
         (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 1, 0, $3, $4)`,
      [scene.document, world.institution, world.student.id, hash],
    );
    await client.query(
      `INSERT INTO evidence.document_checkpoint
         (document_id, institution_id, revision, body, content_hash, created_at)
       VALUES ($1, $2, 1, $3, $4, now() - interval '1 minute')`,
      [scene.document, world.institution, body, hash],
    );
    await client.query(
      "UPDATE evidence.document SET current_revision = 1, current_content_hash = $2 WHERE id = $1",
      [scene.document, hash],
    );
    const request = randomUUID();
    await client.query(
      `INSERT INTO evidence.submission_request
         (id, institution_id, assignment_id, assignment_version, project_id, document_id,
          principal_id, revision, content_hash, requested_at)
       SELECT $1, institution_id, $2, 1, project_id, id, principal_id, 1, $3, now() - interval '37 minutes'
         FROM evidence.document WHERE id = $4`,
      [request, scene.assignment, hash, scene.document],
    );
    await client.query(
      `INSERT INTO evidence.submission
         (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
          revision, artifact_hash, requested_at, due_at, recorded_at)
       SELECT id, institution_id, principal_id, assignment_id, 1, 1, content_hash, requested_at,
              requested_at + interval '7 days', requested_at
         FROM evidence.submission_request WHERE id = $1`,
      [request],
    );
  });
}
