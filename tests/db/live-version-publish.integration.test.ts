import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLiveStates, type LiveStates } from "../../server/database/live-state.ts";
import { createWithActor } from "../../server/database/with-actor.ts";
import {
  canonicalizeJcs,
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_SHA256,
} from "../../server/domain/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// SRV-ED-SHEMA-V4-SPREMANJE (docs/contracts/document-schema-v4.md §10, "Prihvat
// uživo"): the live view port over the real RPCs under withActor. A v4 work
// (revision 0 = REVISION_ZERO_V4_SHA256, as student.work.open writes it) keeps
// its live state at v4; a v1 work at v1; another student can write neither.
// Loopback only; one random login and random synthetic rows per run, removed
// afterwards. Ana, Dora and Vesna are invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The live version test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const login = `it_live_v4_${suffix}`;
const password = randomBytes(24).toString("hex");
const institutionId = randomUUID();
const people = { vesna: randomUUID(), ana: randomUUID(), dora: randomUUID() };
const tokens = {
  vesna: randomBytes(32).toString("base64url"),
  ana: randomBytes(32).toString("base64url"),
  dora: randomBytes(32).toString("base64url"),
};
const courseId = randomUUID();
const assignmentId = randomUUID();
const projectId = `project-${suffix}`;
const works = { v4: `doc-v4-${suffix}`, v1: `doc-v1-${suffix}` };

const V1 = REVISION_ZERO_JCS;
const V3 = REVISION_ZERO_V3_JCS;
const V4 = canonicalizeJcs({
  nodes: [
    {
      children: [
        { marks: [], text: "Izmišljeni tekst rada ", type: "text" },
        { marks: ["sup"], text: "2", type: "text" },
      ],
      id: "0f1e2d3c-4b5a-4968-8776-655443322110",
      type: "paragraph",
    },
    { id: "1f1e2d3c-4b5a-4968-8776-655443322111", type: "pageBreak" },
  ],
  schemaVersion: 4,
  sources: [],
});

const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 1 });
let appPool: pg.Pool | undefined;
let live: LiveStates;
let fixtureReady = false;

async function insertFixture() {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-${suffix}`,
    ]);
    for (const [name, id] of Object.entries(people)) {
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
        [tokens[name as keyof typeof tokens], id, institutionId],
      );
    }
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institutionId, people.vesna],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Uzivo v4 ${suffix}`, people.vesna],
    );
    for (const [name, role] of [
      ["vesna", "teacher"],
      ["ana", "student"],
      ["dora", "student"],
    ] as const) {
      await client.query(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [courseId, institutionId, people[name], role],
      );
    }
    await client.query(
      `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4)`,
      [assignmentId, courseId, institutionId, people.vesna],
    );
    await client.query(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Uzivo v4', 'Izmisljene upute.', 'essay', now() - interval '1 day',
               now() + interval '14 days', 'partially_allowed', ARRAY[]::text[], 'basic', false, $2)`,
      [assignmentId, people.vesna],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [projectId, institutionId, assignmentId, people.ana],
    );
    for (const [id, zero] of [
      [works.v4, REVISION_ZERO_V4_SHA256],
      [works.v1, REVISION_ZERO_SHA256],
    ] as const) {
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, institutionId, projectId, people.ana, zero],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
         VALUES ($1, $2, 0, $3, $4)`,
        [id, institutionId, people.ana, zero],
      );
    }
    await client.query(
      "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
      [assignmentId, people.ana, institutionId],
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
    // Disposable synthetic rows only (same teardown as the other evidence tests).
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM audit.access_log WHERE institution_id = $1", [institutionId]);
    await admin.query("DELETE FROM collaboration.live_state WHERE institution_id = $1", [
      institutionId,
    ]);
    for (const id of Object.values(works)) {
      await admin.query("DELETE FROM evidence.document_revision WHERE document_id = $1", [id]);
      await admin.query("DELETE FROM evidence.document WHERE id = $1", [id]);
    }
    await admin.query("DELETE FROM evidence.project WHERE id = $1", [projectId]);
    await admin.query("DELETE FROM institution.notice_acknowledgment WHERE assignment_id = $1", [
      assignmentId,
    ]);
    await admin.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    await admin.query("DELETE FROM institution.assignment WHERE id = $1", [assignmentId]);
    await admin.query("DELETE FROM institution.course_member WHERE course_id = $1", [courseId]);
    await admin.query("DELETE FROM institution.course WHERE id = $1", [courseId]);
    await admin.query("DELETE FROM institution.institution_role WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM identity.session WHERE institution_id = $1", [institutionId]);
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

/** The stored live body of a work, read as the administrator; null when none. */
const stored = async (id: string) =>
  (
    await admin.query<{ body: string }>(
      "SELECT body FROM collaboration.live_state WHERE document_id = $1",
      [id],
    )
  ).rows[0]?.body ?? null;

beforeAll(async () => {
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await insertFixture();
  const url = new URL(SAFE_ADMIN_URL);
  url.username = login;
  url.password = password;
  appPool = new pg.Pool({ connectionString: url.href, max: 2 });
  live = createLiveStates(createWithActor(appPool));
});

afterAll(async () => {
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

describe("live state at the version of the work (document-schema-v4.md §10)", () => {
  it("a v4 work refuses another version unwritten, then takes the owner's v4 document", async () => {
    for (const [text, version] of [
      [V1, 1],
      [V3, 3],
    ] as const) {
      expect(await live.publish(tokens.ana, works.v4, null, text, version)).toEqual({
        status: "invalid_document",
      });
    }
    expect(await stored(works.v4)).toBeNull();
    expect(await live.publish(tokens.ana, works.v4, null, V4, 4)).toMatchObject({
      status: "accepted",
    });
    expect(await stored(works.v4)).toBe(V4);
  });

  it("another student and the teacher cannot write a v4 document into the work", async () => {
    for (const token of [tokens.dora, tokens.vesna]) {
      // Revision 0 of a work that is not theirs is not visible: v4 is refused unwritten.
      expect(await live.publish(token, works.v4, null, V4, 4)).toEqual({
        status: "invalid_document",
      });
      // v1 goes on to the database, which decides as before (not the owner: not found).
      expect(await live.publish(token, works.v1, null, V1, 1)).toEqual({ status: "not_found" });
    }
    expect(await stored(works.v4)).toBe(V4);
    expect(await stored(works.v1)).toBeNull();
  });

  it("a v1 work takes v1 and refuses v4", async () => {
    expect(await live.publish(tokens.ana, works.v1, null, V4, 4)).toEqual({
      status: "invalid_document",
    });
    expect(await stored(works.v1)).toBeNull();
    expect(await live.publish(tokens.ana, works.v1, null, V1, 1)).toMatchObject({
      status: "accepted",
    });
    expect(await stored(works.v1)).toBe(V1);
  });
});
