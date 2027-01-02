import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { InstitutionRoutedPayloadStore } from "../../../server/external/storage/institution-routed-payload-store.ts";
import { STORAGE_IDENTITY_KEY } from "../../../server/external/storage/s3-evidence-payload-store.ts";
import { signS3Request } from "../../../server/external/storage/s3-signature.ts";
import { EDIT_STEP_FORMAT_V1 } from "../../../server/domain/document/edit-step.ts";
import {
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
} from "../../../server/domain/document/revision-zero.ts";
import { sha256WebCrypto } from "../../../server/domain/forensics/crypto.ts";
import {
  canonicalEvidenceSegmentV2,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
} from "../../../server/domain/forensics/evidence-segment-v2.ts";
import { createWithActor, type WithActor } from "../../../server/database/with-actor.ts";
import {
  createEvidenceReplayRoute,
  evidenceIngestDependencies,
} from "../../../server/http/index.ts";
import { createActorReader } from "../../../server/database/index.ts";

import { postTestRoute, startTestRoute } from "./http-route.ts";
import { recordFixtureSubmission, removeFixtureSubmission } from "./recorded-submission-fixture.ts";
import { requireLoopbackDatabaseUrl } from "../loopback-database-url.ts";

// DAN-344 PR A (contract on #923): the owner and the teacher get the same
// submitted replay bytes through the API (PRODUCT 5 rule 5), over the real read RPCs
// under withActor and the payloads stored in the local S3 store of
// compose.yaml. Loopback only; one random login, one bucket and random
// synthetic rows per run (database rows removed afterwards). Ana, Vesna and
// Dora are invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The replay test runs only against a loopback database (DATABASE_URL).",
);
const ORIGIN = "http://localhost:3000";
const suffix = randomBytes(5).toString("hex");
const login = `it_replay_${suffix}`;
const password = randomBytes(24).toString("hex");
const institutionId = randomUUID();
const domainId = randomUUID();
const people = { vesna: randomUUID(), ana: randomUUID(), dora: randomUUID() };
const tokens = {
  vesna: randomBytes(32).toString("base64url"),
  ana: randomBytes(32).toString("base64url"),
  dora: randomBytes(32).toString("base64url"),
};
// Ana's sessions that are no longer open, and a token that never was one (DAN-85).
const notOpen = {
  expired: randomBytes(32).toString("base64url"),
  closed: randomBytes(32).toString("base64url"),
  unknown: randomBytes(32).toString("base64url"),
};
const courseId = randomUUID();
const assignmentId = randomUUID();
const projectId = `project-${suffix}`;
const documentId = `doc-${suffix}`;
const packageId = `pkg-${suffix}`;
const receiptId = randomUUID();
const withdrawalKeyId = `replay-fixture-${suffix}`;
const S3_ENDPOINT = process.env.S3_ENDPOINT ?? "http://127.0.0.1:9100";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(S3_ENDPOINT).hostname)) {
  throw new Error("The replay test runs only against the local object store (S3_ENDPOINT).");
}
const s3Credentials = {
  accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "ductus-local",
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "ductus-local-only",
};
const region = "us-east-1";
const bucket = `ductus-replay-${suffix}`;

const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 1 });
// The same factory the route uses, over one domain for this run's institution.
const store = evidenceIngestDependencies(
  {
    EVIDENCE_STORAGE_DOMAINS: JSON.stringify({
      requestTimeoutMs: 5_000,
      domains: [
        {
          label: `local-replay-${suffix}`,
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
// Ingest writes through the same router; a refused configuration fails here.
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
let server: Awaited<ReturnType<typeof startTestRoute>>;
let fixtureReady = false;

// The text a checkpoint holds for the document the third segment starts from.
const RESUME_TEXT =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-0000000000aa","type":"paragraph"}],"schemaVersion":1}';
const FINAL_TEXT = RESUME_TEXT.replace('"children":[]', '"children":[{"text":"Lorem ipsum"}]');
let resumeHash = "";
let finalHash = "";
let record: { id: string; payload: string; hash: string }[] = [];

// Segment 1 starts from revision 0, segment 2 continues it, segment 3 starts
// after a break, from a document a checkpoint holds.
async function segments() {
  resumeHash = await sha256WebCrypto(RESUME_TEXT);
  finalHash = await sha256WebCrypto(FINAL_TEXT);
  const documents = [REVISION_ZERO_SHA256, "1".repeat(64), "2".repeat(64), resumeHash, finalHash];
  const out: { id: string; payload: string; hash: string }[] = [];
  for (const [i, minute] of ["10:00", "10:20", "11:30"].entries()) {
    const at = `2026-10-20T${minute}:00.000Z`;
    const hash = (n: number) => documents[i === 2 ? n + 1 : n]!;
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
      initialDocumentHash: hash(i),
      finalDocumentHash: hash(i + 1),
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
          beforeDocumentHash: hash(i),
          afterDocumentHash: hash(i + 1),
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
  record = await segments();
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
      `INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at, closed_at, close_reason)
       VALUES (sha256(convert_to($1, 'UTF8')), $3, $4, now() - interval '2 hours', now() - interval '1 hour', NULL, NULL),
              (sha256(convert_to($2, 'UTF8')), $3, $4, now() - interval '1 hour', now() + interval '1 hour', now(), 'logout')`,
      [notOpen.expired, notOpen.closed, people.ana, institutionId],
    );
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institutionId, people.vesna],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Sazetak ${suffix}`, people.vesna],
    );
    for (const [name, role] of [
      ["vesna", "teacher"],
      ["ana", "student"],
      ["dora", "student"],
    ] as const) {
      await client.query(
        "WITH m AS (INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4) RETURNING user_id, institution_id, role) INSERT INTO identity.student_affiliation (user_id, institution_id) SELECT user_id, institution_id FROM m WHERE role = 'student' ON CONFLICT (user_id) DO NOTHING",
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
       VALUES ($1, 1, 'Sazetak', 'Izmisljene upute.', 'essay', now() - interval '1 day',
               now() + interval '14 days', 'partially_allowed', ARRAY[]::text[], 'basic', false, $2)`,
      [assignmentId, people.vesna],
    );
    await client.query(
      `INSERT INTO institution.notice_acknowledgment (assignment_id,version_no,student_id,institution_id)
       VALUES ($1,1,$2,$3)`,
      [assignmentId, people.ana, institutionId],
    );
    await client.query(
      "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
      [domainId, institutionId],
    );
    // Key metadata for a synthetic withdrawal row. Receipt signing is exercised elsewhere.
    await client.query(
      `INSERT INTO evidence.signing_key
         (key_id,key_version,evidence_domain_id,institution_id,purpose,algorithm,key_base64url,valid_from)
       VALUES ($1,'1',$2,$3,'receipt','Ed25519',
         'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11',32),'hex'),'base64'),'='),'+/','-_'),
         date_trunc('minute',now()) - interval '1 day')`,
      [withdrawalKeyId, domainId, institutionId],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [projectId, institutionId, assignmentId, people.ana],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
       VALUES ($1, $2, $3, $4, 2, $5)`,
      [documentId, institutionId, projectId, people.ana, finalHash],
    );
    await client.query(
      `INSERT INTO evidence.document_revision
         (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5), ($1, $2, 2, 1, $3, $6)`,
      [documentId, institutionId, people.ana, "a".repeat(64), resumeHash, finalHash],
    );
    // The seal trigger computes each checkpoint hash from its text.
    await client.query(
      `INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
       VALUES ($1, $2, 1, $3), ($1, $2, 2, $4)`,
      [documentId, institutionId, RESUME_TEXT, FINAL_TEXT],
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
    // Segment 2 ends Ana's revision 1: its receipt names that revision, so a
    // submission of revision 1 cuts the record after it (DAN-537).
    await client.query(
      `INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id,
         principal_id, client_request_id, payload_sha256, descriptor, receipt_payload, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'request-ana-2', $7, '{}', '{"revision":1}', 'pending_signature')`,
      [
        randomUUID(),
        packageId,
        institutionId,
        domainId,
        record[1]!.id,
        people.ana,
        record[1]!.hash,
      ],
    );
    // The head reserve writes: a receipt for the last segment, named by the package.
    const last = record[record.length - 1]!;
    await client.query(
      `INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id,
         principal_id, client_request_id, payload_sha256, descriptor, receipt_payload, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'request-ana', $7, '{}', '{"revision":2}', 'pending_signature')`,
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
    await admin.query("DELETE FROM institution.notification WHERE institution_id = $1", [
      institutionId,
    ]);
    await admin.query("DELETE FROM evidence.submission_withdrawal WHERE assignment_id = $1", [
      assignmentId,
    ]);
    await removeFixtureSubmission(admin, documentId);
    await admin.query("DELETE FROM evidence.receipt WHERE evidence_package_id = $1", [packageId]);
    await admin.query("DELETE FROM evidence.segment WHERE evidence_package_id = $1", [packageId]);
    await admin.query("DELETE FROM evidence.package WHERE id = $1", [packageId]);
    await admin.query("DELETE FROM evidence.document_checkpoint WHERE document_id = $1", [
      documentId,
    ]);
    await admin.query("DELETE FROM evidence.document_revision WHERE document_id = $1", [
      documentId,
    ]);
    await admin.query("DELETE FROM evidence.document WHERE id = $1", [documentId]);
    await admin.query("DELETE FROM evidence.project WHERE id = $1", [projectId]);
    await admin.query("DELETE FROM evidence.signing_key WHERE key_id = $1", [withdrawalKeyId]);
    await admin.query("DELETE FROM institution.notice_acknowledgment WHERE assignment_id = $1", [
      assignmentId,
    ]);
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
    await admin.query("DELETE FROM identity.session WHERE institution_id = $1", [institutionId]);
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

// The access log of the work, with names in place of ids (DAN-228 step 2).
async function openings() {
  const names = new Map<string, string>(Object.entries(people).map(([name, id]) => [id, name]));
  const rows = await admin.query<{
    owner_id: string;
    reader_id: string;
    reader_role: string;
    surface: string;
  }>(
    "SELECT owner_id, reader_id, reader_role, surface FROM audit.access_log WHERE document_id = $1 AND institution_id = $2",
    [documentId, institutionId],
  );
  return rows.rows.map(
    (r) => `${names.get(r.reader_id)} ${r.reader_role} ${r.surface} of ${names.get(r.owner_id)}`,
  );
}

function ask(name: keyof typeof tokens, body: unknown = { documentId, from: 0 }) {
  return askWith(tokens[name], body);
}

function askWith(sessionToken: string, body: unknown = { documentId, from: 0 }) {
  return postTestRoute(server, ORIGIN, "/api/v1/evidence/replay", sessionToken, body);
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
  server = await startTestRoute(
    createEvidenceReplayRoute({
      actorReader: createActorReader(withActor),
      withActor,
      payloads: store,
    }),
    ORIGIN,
  );

  const privateDraft = await ask("vesna");
  expect(privateDraft.status).toBe(404);
  expect(await privateDraft.json()).toStrictEqual({ status: "not_found" });
  expect(await openings()).toStrictEqual([]);

  const work = { institutionId, assignmentId, projectId, documentId, principalId: people.ana };
  await recordFixtureSubmission(admin, withActor, tokens.ana, {
    ...work,
    revision: 1,
    contentHash: resumeHash,
  });
  const returned = await withActor(tokens.vesna, (tx) =>
    tx.query("SELECT outcome FROM app.return_work_for_revision($1, 'Doradi uvod.', NULL)", [
      documentId,
    ]),
  );
  expect(returned.rows).toEqual([{ outcome: "returned" }]);

  await recordFixtureSubmission(admin, withActor, tokens.ana, {
    ...work,
    revision: 2,
    contentHash: finalHash,
    attempt: 2,
  });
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

describe("replay over the API and the read RPCs (DAN-344 R3, PRODUCT 5 rule 5)", () => {
  it("gives Ana and Vesna the same verified bytes, the start and the resume text, and Dora the answer for a missing document", async () => {
    const ana = await ask("ana");
    const vesna = await ask("vesna");
    expect(ana.status).toBe(200);
    expect(vesna.status).toBe(200);
    expect(vesna.headers.get("cache-control")).toBe("no-store");
    const [anaBytes, vesnaBytes] = await Promise.all([ana.arrayBuffer(), vesna.arrayBuffer()]);
    expect(Buffer.from(vesnaBytes).equals(Buffer.from(anaBytes))).toBe(true);
    expect(JSON.parse(Buffer.from(anaBytes).toString("utf8"))).toStrictEqual({
      replayFormat: "ductus-evidence-replay-v1",
      segmentCount: 3,
      head: { segmentHash: record[2]!.hash, segmentCount: 3 },
      from: 0,
      next: null,
      startDocument: REVISION_ZERO_JCS,
      segments: record.map((segment) => segment.payload),
      // The synthetic descriptor omits observedEndedAt: the view returns false.
      arrivals: Object.fromEntries(
        record.map(({ hash }) => [
          hash,
          { receivedAt: expect.stringMatching(/:00[.]000Z$/), late: false },
        ]),
      ),
      resumeDocuments: { [resumeHash]: RESUME_TEXT },
      resolutions: {},
      // SRV-VRACANJE-VERZIJE-DNEVNIK: no segment of this record is a recorded restore.
      restores: {},
      // REPRO-SESIJE-SRV: the three segments of session-ana, accepted an hour ago.
      sessions: [
        {
          number: 1,
          firstIndex: 0,
          lastIndex: 2,
          startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/),
          endedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/),
        },
      ],
      // SRV-PRIJEDLOG-DNEVNIK: no accepted teacher's suggestion in this record.
      suggestions: {},
    });

    const dora = await ask("dora");
    expect(dora.status).toBe(404);
    expect(await dora.json()).toStrictEqual({ status: "not_found" });

    // PRODUCT 5 rule 17: Vesna's opening is one row; Ana's own read and Dora's refused one write none.
    expect(await openings()).toStrictEqual(["vesna teacher replay of ana"]);
  });

  it("starts a later page at its index, without the start document, and answers an index past the end like a refusal", async () => {
    const head = { segmentHash: record[2]!.hash, segmentCount: 3 };
    const page = await ask("vesna", { documentId, from: 2, head });
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      from: 2,
      next: null,
      startDocument: null,
      segments: [record[2]!.payload],
      resumeDocuments: { [resumeHash]: RESUME_TEXT },
      resolutions: {},
      // SRV-VRACANJE-VERZIJE-DNEVNIK: no segment of this record is a recorded restore.
      restores: {},
      sessions: [],
    });
    expect((await ask("vesna", { documentId, from: 3, head })).status).toBe(404);
    expect((await ask("vesna", { documentId, from: -1 })).status).toBe(422);
    expect((await ask("vesna", { documentId, from: 0, role: "teacher" })).status).toBe(422);
  });

  it("reads a later page only from the record that ends at the first page's head (DAN-537)", async () => {
    // A later page without the head is outside the contract.
    expect((await ask("vesna", { documentId, from: 2 })).status).toBe(422);

    // A head the record still holds, below its end: the page stops at it, as for a record that has grown since.
    const earlier = await ask("ana", {
      documentId,
      from: 1,
      head: { segmentHash: record[1]!.hash, segmentCount: 2 },
    });
    expect(earlier.status).toBe(200);
    expect(await earlier.json()).toMatchObject({
      segmentCount: 2,
      head: { segmentHash: record[1]!.hash, segmentCount: 2 },
      from: 1,
      next: null,
      segments: [record[1]!.payload],
    });

    // A head the record does not hold: 409, so the browser starts again from the first page.
    const changed = await ask("vesna", {
      documentId,
      from: 1,
      head: { segmentHash: record[1]!.hash, segmentCount: 3 },
    });
    expect(changed.status).toBe(409);
    expect(changed.headers.get("cache-control")).toBe("no-store");
    expect(await changed.json()).toStrictEqual({ status: "record_changed" });

    // Dora may not see the work: 404 whatever head she sends, never 409.
    for (const head of [
      { segmentHash: record[2]!.hash, segmentCount: 3 },
      { segmentHash: "f".repeat(64), segmentCount: 9 },
    ]) {
      const dora = await ask("dora", { documentId, from: 1, head });
      expect(dora.status).toBe(404);
      expect(await dora.json()).toStrictEqual({ status: "not_found" });
    }
  });

  it("tells Ana's expired or closed session and an unknown token to sign in again with 401, not 404", async () => {
    for (const sessionToken of Object.values(notOpen)) {
      const response = await askWith(sessionToken);
      expect(response.status).toBe(401);
      expect(await response.json()).toStrictEqual({ status: "unauthenticated" });
    }
    expect((await ask("ana")).status).toBe(200);
  });

  // Last: withdrawing the latest submission cuts the teacher's record for later reads.
  it("answers Vesna's next page with 409 when Ana's latest submission is withdrawn between pages (DAN-537)", async () => {
    const first = await ask("vesna");
    expect(first.status).toBe(200);
    const { head } = (await first.json()) as {
      head: { segmentHash: string; segmentCount: number };
    };
    expect(head).toStrictEqual({ segmentHash: record[2]!.hash, segmentCount: 3 });

    // The replay test needs the recorded withdrawal, not the receipt-signing workflow.
    const withdrawn = await admin.query(
      `INSERT INTO evidence.submission_withdrawal
         (id,submission_id,institution_id,principal_id,assignment_id,withdrawn_at,due_at,key_id,
          key_version,signed_at,receipt_payload,payload_digest_sha256)
       SELECT $1,s.id,s.institution_id,s.principal_id,s.assignment_id,now(),s.due_at,$2,'1',
              now(),'fixture',encode(sha256(convert_to('fixture','UTF8')),'hex')
         FROM evidence.submission s
         JOIN evidence.submission_request q ON q.id = s.submission_request_id
        WHERE q.document_id = $3 AND q.attempt = 2`,
      [randomUUID(), withdrawalKeyId, documentId],
    );
    expect(withdrawn.rowCount).toBe(1);

    // The record now ends at segment 2, so it no longer holds the head of Vesna's first page.
    for (const from of [1, 2]) {
      const second = await ask("vesna", { documentId, from, head });
      expect(second.status).toBe(409);
      expect(second.headers.get("cache-control")).toBe("no-store");
      expect(await second.json()).toStrictEqual({ status: "record_changed" });
    }

    // Starting again gives the cut record, and its pages read on from its own head.
    const again = await ask("vesna");
    expect(again.status).toBe(200);
    const restart = (await again.json()) as {
      head: unknown;
      segmentCount: number;
      segments: string[];
    };
    expect(restart).toMatchObject({
      segmentCount: 2,
      head: { segmentHash: record[1]!.hash, segmentCount: 2 },
      segments: [record[0]!.payload, record[1]!.payload],
    });
    const next = await ask("vesna", { documentId, from: 1, head: restart.head });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({
      from: 1,
      next: null,
      segments: [record[1]!.payload],
    });

    // Dora still may not see the work: 404 with the old head, never 409.
    const dora = await ask("dora", { documentId, from: 1, head });
    expect(dora.status).toBe(404);
    expect(await dora.json()).toStrictEqual({ status: "not_found" });
  });
});
