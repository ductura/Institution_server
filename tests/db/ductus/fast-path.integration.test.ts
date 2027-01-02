import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { InstitutionRoutedPayloadStore } from "../../../server/external/storage/institution-routed-payload-store.ts";
import { STORAGE_IDENTITY_KEY } from "../../../server/external/storage/s3-evidence-payload-store.ts";
import { signS3Request } from "../../../server/external/storage/s3-signature.ts";
import { EDIT_STEP_FORMAT_V1 } from "../../../server/domain/document/edit-step.ts";
import {
  headingNode,
  paragraphNode,
  textNode,
  type NodeId,
} from "../../../server/domain/document/schema.ts";
import { sha256WebCrypto } from "../../../server/domain/forensics/crypto.ts";
import {
  canonicalEvidenceSegmentV2,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
} from "../../../server/domain/forensics/evidence-segment-v2.ts";
import { canonicalizeJcs } from "../../../server/domain/forensics/jcs.ts";
import { createWithActor, type WithActor } from "../../../server/database/with-actor.ts";
import { evidenceIngestDependencies } from "../../../server/http/evidence-deps.ts";
import { readProcessSummary } from "../../../server/projection/process-summary-reader.ts";
import { createSummaryStepsNotReceivedReader } from "../../../server/database/replay-steps-not-received/index.ts";
import { processSummarySource } from "./process-summary-source.ts";
import { recordFixtureSubmission, removeFixtureSubmission } from "./recorded-submission-fixture.ts";
import { handleFastPathRequest, type FastPathRead } from "../../../server/teacher/fast-path.ts";

import { requireLoopbackDatabaseUrl } from "../loopback-database-url.ts";
import { inOneTransaction } from "../work-ref-fixture.ts";

// B-11c (#757, DAN-308): the teacher's fast path over the real
// app.fast_path_works under withActor and the payloads stored in the local S3
// store of compose.yaml. The summary of each work is the one the
// process-summary route returns for it (PRODUCT 5 rule 5, D-80 point 6).
// Loopback only; one random login, one bucket and random synthetic rows per
// run (database rows removed afterwards). Vesna, Ana Testić and Dora are
// invented, the text is Lorem ipsum.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The fast path test runs only against a loopback database (DATABASE_URL).",
);
const ORIGIN = "http://localhost:3000";
const THRESHOLDS = { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 200 };
const suffix = randomBytes(5).toString("hex");
const login = `it_fast_path_${suffix}`;
const password = randomBytes(24).toString("hex");
const institutionId = randomUUID();
const domainId = randomUUID();
const people = { vesna: randomUUID(), ana: randomUUID(), dora: randomUUID() };
const tokens = {
  vesna: randomBytes(32).toString("base64url"),
  ana: randomBytes(32).toString("base64url"),
  dora: randomBytes(32).toString("base64url"),
};
const closedToken = randomBytes(32).toString("base64url");
const courseId = randomUUID();
const assignmentId = randomUUID();
const projectId = `project-${suffix}`;
const documentId = `doc-${suffix}`;
const packageId = `pkg-${suffix}`;
const receiptId = randomUUID();
const NODE = (n: number) =>
  `00000000-0000-4000-8000-${(100 + n).toString().padStart(12, "0")}` as NodeId;
// Ana's text at revision 1, the revision her last receipt names.
const BODY = canonicalizeJcs({
  schemaVersion: 1,
  nodes: [
    headingNode(NODE(1), 1, [textNode("Uvod")]),
    paragraphNode(NODE(2), [textNode("Lorem ipsum "), textNode("dolor", ["italic"])]),
  ],
});
const S3_ENDPOINT = process.env.S3_ENDPOINT ?? "http://127.0.0.1:9100";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(S3_ENDPOINT).hostname)) {
  throw new Error("The fast path test runs only against the local object store (S3_ENDPOINT).");
}
const s3Credentials = {
  accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "ductus-local",
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "ductus-local-only",
};
const region = "us-east-1";
const bucket = `ductus-fast-path-${suffix}`;

const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 1 });
// The same factory the routes use, over one domain for this run's institution.
const store = evidenceIngestDependencies(
  {
    EVIDENCE_STORAGE_DOMAINS: JSON.stringify({
      requestTimeoutMs: 5_000,
      domains: [
        {
          label: `local-fast-path-${suffix}`,
          institutionId,
          endpoint: S3_ENDPOINT,
          region,
          bucket,
          accessKeyIdVar: "EVIDENCE_S3_LOCAL_KEY_ID",
          secretAccessKeyVar: "EVIDENCE_S3_LOCAL_SECRET",
          capability: {
            provider: "rustfs-local",
            endpoint: S3_ENDPOINT,
            conditionalWrite: "verified",
            checksumEcho: "verified",
            verifiedOn: "2026-10-11",
            contractTest: "local-stack/s3-evidence-payload-store.integration",
          },
        },
      ],
    }),
    EVIDENCE_S3_LOCAL_KEY_ID: s3Credentials.accessKeyId,
    EVIDENCE_S3_LOCAL_SECRET: s3Credentials.secretAccessKey,
    NODE_ENV: "test",
  },
  process.cwd(),
).payloads;
function writer(): InstitutionRoutedPayloadStore {
  if (!(store instanceof InstitutionRoutedPayloadStore))
    throw new Error("storage configuration was refused");
  return store;
}

async function rawPut(path: string[], body: Uint8Array<ArrayBuffer>) {
  const signed = signS3Request({
    method: "PUT",
    endpoint: new URL(S3_ENDPOINT),
    path,
    headers: {},
    body,
    region,
    credentials: s3Credentials,
    now: new Date(),
  });
  const response = await fetch(signed.url, {
    method: "PUT",
    body,
    headers: signed.headers,
    redirect: "error",
  });
  await response.arrayBuffer();
  return response.status;
}

/** This run's bucket, labelled for its institution (P3), as the operator sets it up. */
async function createBucket() {
  let status = 0;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    status = await rawPut([bucket], new Uint8Array()).catch(() => 0);
    if (status === 200 || status === 409) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect([200, 409]).toContain(status);
  const label = new TextEncoder().encode(JSON.stringify({ institutionId, region }));
  expect(await rawPut([bucket, STORAGE_IDENTITY_KEY], label)).toBe(200);
}
let appPool: pg.Pool;
let withActor: WithActor;
let fixtureReady = false;

async function segments() {
  const hash = (n: number) => n.toString(16).padStart(64, "0");
  const out: { id: string; payload: string; hash: string }[] = [];
  for (const [i, minute] of ["10:00", "10:20", "11:30"].entries()) {
    const at = `2026-10-20T${minute}:00.000Z`;
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "session-ana",
      segmentId: `segment-${i + 1}`,
      sequenceFrom: i + 1,
      sequenceTo: i + 1,
      observedStartedAt: at,
      observedEndedAt: at,
      initialDocumentHash: hash(i + 1),
      finalDocumentHash: hash(i + 2),
      predecessorSegmentHash: out.at(-1)?.hash ?? null,
      events: [
        {
          sequence: i + 1,
          source: i === 1 ? "paste" : "editor",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: "Lorem ipsum" }] },
            },
          ],
          beforeDocumentHash: hash(i + 1),
          afterDocumentHash: hash(i + 2),
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    out.push({ id: `segment-${i + 1}`, payload, hash: await sha256WebCrypto(payload) });
  }
  return out;
}

async function insertFixture() {
  const record = await segments();
  const bodyHash = await sha256WebCrypto(BODY);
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
    // Vesna's session that she has since closed.
    await client.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at, closed_at, close_reason)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() - interval '1 hour', now() + interval '1 hour', now(), 'logout')`,
      [closedToken, people.vesna, institutionId],
    );
    // Ana has a name pair (B-11a), Dora has none (#757 D1).
    await client.query(
      "INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name) VALUES ($1, $2, 'Ana', 'Testić')",
      [people.ana, institutionId],
    );
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institutionId, people.vesna],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Brzi put ${suffix}`, people.vesna],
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
       VALUES ($1, 1, 'Esej', 'Izmisljene upute.', 'essay', now() - interval '1 day',
               now() + interval '14 days', 'partially_allowed', ARRAY[]::text[], 'basic', false, $2)`,
      [assignmentId, people.vesna],
    );
    await client.query(
      "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
      [domainId, institutionId],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [projectId, institutionId, assignmentId, people.ana],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
         current_content_hash)
       VALUES ($1, $2, $3, $4, 1, $5)`,
      [documentId, institutionId, projectId, people.ana, bodyHash],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id,
         content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
      [documentId, institutionId, people.ana, "a".repeat(64), bodyHash],
    );
    // The hash and time are the database's (seal trigger).
    await client.query(
      "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 1, $3)",
      [documentId, institutionId, BODY],
    );
    await client.query(
      `INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
         evidence_profile_id, max_payload_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, 'standard-v1', 2097152)`,
      [packageId, institutionId, domainId, documentId, projectId, people.ana],
    );
    for (const [i, segment] of record.entries()) {
      const bytes = Buffer.byteLength(segment.payload, "utf8");
      await client.query(
        `INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id,
           sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at)
         VALUES ($1, $2, $3, $4, $5, 'session-ana', $6, $6, 1, $7::jsonb, $8, $9, $10, now() - interval '1 hour')`,
        [
          segment.id,
          packageId,
          institutionId,
          documentId,
          people.ana,
          i + 1,
          JSON.stringify({ segmentHash: segment.hash, payloadBytes: bytes }),
          segment.hash,
          bytes,
          `synthetic://${packageId}/${segment.id}`,
        ],
      );
      const stored = await writer().putImmutable({
        institutionId,
        evidencePackageId: packageId,
        segmentHash: segment.hash,
        canonicalPayload: segment.payload,
      });
      expect(stored.status).toBe("stored");
    }
    // The head reserve writes: a receipt for the last segment naming revision 1.
    const last = record[record.length - 1]!;
    await client.query(
      `INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id,
         principal_id, client_request_id, payload_sha256, descriptor, receipt_payload, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'request-ana', $7, '{}', '{"revision":1}', 'pending_signature')`,
      [receiptId, packageId, institutionId, domainId, last.id, people.ana, last.hash],
    );
    await client.query(
      `UPDATE evidence.package SET head_receipt_id = $1, head_segment_hash = $2, last_sequence_to = $3
        WHERE id = $4`,
      [receiptId, last.hash, record.length, packageId],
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
    // normal operation (same teardown as the other evidence tests).
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM audit.access_log WHERE institution_id = $1", [institutionId]);
    await admin.query("DELETE FROM evidence.fast_path_window WHERE institution_id = $1", [
      institutionId,
    ]);
    for (const table of [
      "anonymous_work_label",
      "anonymous_grading_key",
      "anonymous_grading_event",
    ]) {
      await admin.query(`DELETE FROM collaboration.${table} WHERE institution_id = $1`, [
        institutionId,
      ]);
    }
    await admin.query("DELETE FROM evidence.steps_not_received WHERE evidence_package_id = $1", [
      packageId,
    ]);
    await admin.query("DELETE FROM evidence.receipt WHERE evidence_package_id = $1", [packageId]);
    await admin.query("DELETE FROM evidence.segment WHERE evidence_package_id = $1", [packageId]);
    await admin.query("DELETE FROM evidence.package WHERE id = $1", [packageId]);
    await removeFixtureSubmission(admin, documentId);
    await admin.query("DELETE FROM evidence.document_checkpoint WHERE document_id = $1", [
      documentId,
    ]);
    await admin.query("DELETE FROM evidence.document_revision WHERE document_id = $1", [
      documentId,
    ]);
    await admin.query("DELETE FROM evidence.document WHERE id = $1", [documentId]);
    await admin.query("DELETE FROM evidence.project WHERE id = $1", [projectId]);
    await admin.query("DELETE FROM evidence.domain WHERE id = $1", [domainId]);
    await admin.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    await admin.query("DELETE FROM institution.assignment WHERE id = $1", [assignmentId]);
    await admin.query("DELETE FROM institution.course_member WHERE course_id = $1", [courseId]);
    await admin.query("DELETE FROM institution.course WHERE id = $1", [courseId]);
    await admin.query("DELETE FROM institution.institution_role WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM identity.person_name WHERE institution_id = $1", [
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

// The access log of the work, with names in place of ids.
async function openings() {
  const names = new Map<string, string>(Object.entries(people).map(([name, id]) => [id, name]));
  const rows = await admin.query<{
    owner_id: string;
    reader_id: string;
    reader_role: string;
    surface: string;
  }>(
    `SELECT owner_id, reader_id, reader_role, surface FROM audit.access_log
      WHERE document_id = $1 AND institution_id = $2 ORDER BY surface`,
    [documentId, institutionId],
  );
  return rows.rows.map(
    (r) => `${names.get(r.reader_id)} ${r.reader_role} ${r.surface} of ${names.get(r.owner_id)}`,
  );
}

function post(path: string, body: unknown) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function fastPath(sessionToken: string) {
  return handleFastPathRequest(post("/api/teacher/fast-path", { assignmentId }), {
    withActor,
    payloads: store,
    thresholds: THRESHOLDS,
    expectedOrigin: ORIGIN,
    sessionToken,
  });
}

function processSummary(sessionToken: string) {
  return readProcessSummary(
    {
      source: processSummarySource(withActor, sessionToken),
      stepsNotReceived: createSummaryStepsNotReceivedReader(
        withActor,
        sessionToken,
        "process_summary",
      ),
      payloads: store,
      thresholds: THRESHOLDS,
    },
    documentId,
  );
}

beforeAll(async () => {
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await createBucket();
  await insertFixture();
  const url = new URL(SAFE_ADMIN_URL);
  url.username = login;
  url.password = password;
  appPool = new pg.Pool({ connectionString: url.href, max: 2 });
  withActor = createWithActor(appPool);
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

async function submitFixture(attempt = 1) {
  await recordFixtureSubmission(admin, withActor, tokens.ana, {
    institutionId,
    assignmentId,
    projectId,
    documentId,
    principalId: people.ana,
    revision: 1,
    contentHash: await sha256WebCrypto(BODY),
    attempt,
  });
}

async function expireFastPathWindow() {
  await admin.query(
    "UPDATE evidence.fast_path_window SET opened_at = opened_at - interval '5 minutes' WHERE institution_id = $1 AND assignment_id = $2",
    [institutionId, assignmentId],
  );
}

describe("teacher fast path over the API and app.fast_path_works (B-11c, #757)", () => {
  it("gives Vesna Ana's text, work id and the summary the process-summary route returns, and Dora without a name or work", async () => {
    const before = await fastPath(tokens.vesna);
    expect(before.status).toBe(200);
    const draft = (await before.json()) as FastPathRead;
    if (draft.kind !== "ok") throw new Error("Expected the list before submission");
    expect(draft.students.find((student) => student.id === people.ana)?.record).toBeNull();
    expect(await openings()).toStrictEqual([]);

    await submitFixture();
    await expireFastPathWindow();
    const response = await fastPath(tokens.vesna);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const read = (await response.json()) as FastPathRead;
    expect(read.kind).toBe("ok");
    if (read.kind !== "ok") return;
    // #1284: Ana's row names her work document, Dora's row without work names none.
    expect(
      read.students.map((s) => [s.id, s.givenName, s.surname, s.documentId, s.work]),
    ).toStrictEqual([
      [people.ana, "Ana", "Testić", documentId, "submitted"],
      [people.dora, null, null, null, "notice_pending"],
    ]);
    const [ana, dora] = read.students;
    expect(dora!.record).toBeNull();
    expect(ana!.record!.blocks.map((block) => block.text)).toStrictEqual([
      "Uvod",
      "Lorem ipsum dolor",
    ]);

    // The same bytes as the process-summary route gives Ana and Vesna (PRODUCT 5 rule 5).
    const summary = await processSummary(tokens.ana);
    if (summary.status !== "ok") throw new Error("Expected the process summary");
    expect(canonicalizeJcs(ana!.record!.summary)).toBe(summary.body);
    expect(ana!.record!.summary).toMatchObject({
      sessions: { count: 2, breakAboveMinutes: 30 },
      pastes: { listedAboveCharacters: 200, smallerCount: 1 },
      recordState: "complete",
    });

    // Vesna's opening of Ana's text is logged under fast_path; Ana's own read is not.
    expect(await openings()).toStrictEqual(["vesna teacher fast_path of ana"]);
  });

  it("gives a student the same empty list as an assignment that does not exist, never 403 or 404 or a work id", async () => {
    for (const name of ["ana", "dora"] as const) {
      const response = await fastPath(tokens[name]);
      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({ kind: "ok", students: [] });
    }
    const missing = await handleFastPathRequest(
      post("/api/teacher/fast-path", { assignmentId: randomUUID() }),
      {
        withActor,
        payloads: store,
        thresholds: THRESHOLDS,
        expectedOrigin: ORIGIN,
        sessionToken: tokens.vesna,
      },
    );
    expect(missing.status).toBe(200);
    expect(await missing.json()).toStrictEqual({ kind: "ok", students: [] });
  });

  it("tells Vesna's closed session to sign in again with 401", async () => {
    const response = await fastPath(closedToken);
    expect(response.status).toBe(401);
    expect(await response.json()).toStrictEqual({ error: "unauthorized" });
  });

  it("shows Vesna labels in place of the ids while names are hidden, with the same record (ARH-S8c-3c)", async () => {
    // Reopen the assignment before enabling anonymous grading. The real
    // command refuses changes while a submission is current.
    const returned = await withActor(
      tokens.vesna,
      async (tx) =>
        (
          await tx.query<{ outcome: string }>(
            "SELECT outcome FROM app.return_work_for_revision($1, $2, NULL)",
            [documentId, "Pripremi anonimnu provjeru."],
          )
        ).rows[0],
    );
    expect(returned?.outcome).toBe("returned");
    await inOneTransaction(admin, async (client) => {
      await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
        tokens.vesna,
      ]);
      await client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
        assignmentId,
      ]);
    });
    await submitFixture(2);
    await expireFastPathWindow();
    const summary = await processSummary(tokens.ana);
    if (summary.status !== "ok") throw new Error("Expected the process summary");
    const response = await fastPath(tokens.vesna);
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const id of [people.ana, people.dora, documentId, "Testić"]) {
      expect(text).not.toContain(id);
    }
    const read = JSON.parse(text) as FastPathRead;
    if (read.kind !== "ok") throw new Error("Expected the list");
    // The order is the one of the shown ids, so the place in the list says nothing either.
    const ids = read.students.map((student) => student.id);
    expect(ids).toStrictEqual([...ids].sort());
    expect(new Set(ids).size).toBe(2);
    expect(read.students.map((s) => [s.givenName, s.surname])).toStrictEqual([
      [null, null],
      [null, null],
    ]);
    const work = read.students.find((student) => student.documentId !== null);
    expect(canonicalizeJcs(work!.record!.summary)).toBe(summary.body);
    const label = await admin.query<{ document_id: string }>(
      "SELECT document_id FROM collaboration.anonymous_work_label WHERE label = $1::uuid",
      [work!.documentId],
    );
    expect(label.rows).toStrictEqual([{ document_id: documentId }]);
  });

  // Last: the row it writes is append-only, and names stay hidden from the test above.
  it("shows the client's statement of steps not received, the same as the student's summary (OS-2)", async () => {
    await admin.query(
      `INSERT INTO evidence.steps_not_received
         (receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at)
       VALUES ($1, $2, $3, $4, $5, 1, 'client', now())`,
      [receiptId, packageId, institutionId, people.ana, documentId],
    );
    const summary = await processSummary(tokens.ana);
    if (summary.status !== "ok") throw new Error("Expected the process summary");
    expect(JSON.parse(summary.body)).toMatchObject({
      stepsNotReceived: {
        evidenceKind: "declared",
        items: [
          {
            previousEndedAt: "2026-10-20T10:20:00.000Z",
            nextStartedAt: "2026-10-20T11:30:00.000Z",
          },
        ],
      },
      recordState: "has_gaps",
    });
    const read = (await (await fastPath(tokens.vesna)).json()) as FastPathRead;
    if (read.kind !== "ok") throw new Error("Expected the list");
    const work = read.students.find((student) => student.documentId !== null);
    expect(canonicalizeJcs(work!.record!.summary)).toBe(summary.body);
    expect(await openings()).toStrictEqual(["vesna teacher fast_path of ana"]);
  });
});
