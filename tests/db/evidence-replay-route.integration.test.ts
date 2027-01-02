import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createActorReader,
  createSecondFactorStatusReader,
  createSettingsWriter,
  createWebAuthnCredentials,
  createWithActor,
  createWorkOpener,
  totpAuth,
} from "../../server/database/index.ts";
import {
  canonicalizeJcs,
  type JcsJsonValue,
  EDIT_STEP_FORMAT_V4,
  revisionZeroDocumentV4,
} from "../../server/domain/index.ts";
import {
  DEV_SIGNING_KEY_FILE,
  PersistentDevelopmentEd25519SigningKeyProvider,
} from "../../server/external/keys/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../../server/external/storage/index.ts";
import {
  createDatabases,
  createEvidenceCommitRouteFor,
  createEvidenceOpenRoute,
  createEvidenceReplayRouteFor,
  createLayers,
  type Running,
  startServer,
} from "../../server/http/index.ts";

/** REPRO-SESIJE-SRV: a whole UTC minute, the form of a receipt's acceptedAt. */
const MINUTE_FORM = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);

// DAN-818 c, attack plan ductura/server#136 A and C: open, commit and replay
// through a real server over real PostgreSQL with RLS and a ductus_app login
// (never an admin connection as the proof of a read, PLAN-MIGRACIJE §4a-1).
// The owner and the teacher of the assignment get the same submitted bytes; another
// student of the course and a student of another institution get the same
// 404 as a work that does not exist, and storage is never read for them.
// Every institution, person, token and key is random and synthetic; the
// login exists only while this file runs.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_evidence_replay_route_app";
const ORIGIN = "https://ductura.example.invalid";
const ROOT = join(import.meta.dirname, "../..");
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const id = {
  a: randomUUID(),
  b: randomUUID(),
  adminA: randomUUID(),
  vesna: randomUUID(),
  petra: randomUUID(),
  ana: randomUUID(),
  ivo: randomUUID(),
  lea: randomUUID(),
  marko: randomUUID(),
  k1: randomUUID(),
  z1: randomUUID(),
  domainA: randomUUID(),
};
const tokens = {
  ana: randomBytes(32).toString("base64url"),
  ivo: randomBytes(32).toString("base64url"),
  lea: randomBytes(32).toString("base64url"),
  vesna: randomBytes(32).toString("base64url"),
  petra: randomBytes(32).toString("base64url"),
  marko: randomBytes(32).toString("base64url"),
};
const students = ["ana", "ivo", "lea"] as const;
type Student = (typeof students)[number];
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// The seed lives outside the repository, as the signer demands.
const seedDir = mkdtempSync(join(tmpdir(), "dan818-route-"));
const SEED = join(seedDir, "seed");
writeFileSync(SEED, randomBytes(32), { mode: 0o600 });
const signer = new PersistentDevelopmentEd25519SigningKeyProvider(
  { NODE_ENV: "test", [DEV_SIGNING_KEY_FILE]: SEED },
  ROOT,
);
const payloads = new InMemoryEvidencePayloadStore();
let storageReads = 0;
// When set, storage hands back these bytes for every object: a corrupt store (#136 C14).
let corruptBytes: Uint8Array | null = null;
const readImmutable = payloads.readImmutable.bind(payloads);
payloads.readImmutable = (input) => {
  storageReads += 1;
  if (corruptBytes !== null) return Promise.resolve({ status: "found", bytes: corruptBytes });
  return readImmutable(input);
};

type GoldenSegment = Record<string, unknown> & { events: Record<string, unknown>[] };
const { chain } = JSON.parse(
  readFileSync(join(ROOT, "server/domain/forensics/golden-vectors/evidence-v2.json"), "latin1"),
) as {
  chain: {
    segments: { segment: GoldenSegment }[];
    documentStates: { value: unknown }[];
  };
};

/**
 * F4S-08: the commit replays a text segment's steps from the work's current
 * document, so the three events are the golden chain's, on the work's own
 * revision 0: its one paragraph, and the third event inserting at its start.
 */
// KR-V4-SRV: a new text work is document v4 and records ductus-edit-steps-v4.
const replayer = createEditStepsV4Replayer();
const zero = revisionZeroDocumentV4() as unknown as { nodes: { id: string }[] };
/** A golden segment recorded in the one format of a v4 work. */
const asV4 = (template: GoldenSegment): GoldenSegment => ({
  ...template,
  captureContext: {
    ...(template.captureContext as Record<string, unknown>),
    transactionFormat: EDIT_STEP_FORMAT_V4,
  },
});
const onZero = (event: Record<string, unknown>) =>
  "touchedNodeIds" in event ? { ...event, touchedNodeIds: [zero.nodes[0]!.id] } : event;
const thirdGolden = chain.segments[1]!.segment.events[0]!;
const events = [
  onZero(chain.segments[0]!.segment.events[0]!),
  onZero(chain.segments[0]!.segment.events[1]!),
  {
    ...thirdGolden,
    steps: (thirdGolden.steps as Record<string, unknown>[]).map((step) => ({
      ...step,
      from: 1,
      to: 1,
    })),
  },
];
const states: string[] = [];
events.reduce<ReturnType<typeof replayer.load>>(
  (document, event) => {
    const next = replayer.apply(document, event as never);
    states.push(canonicalizeJcs(replayer.toCanonical(next)));
    return next;
  },
  replayer.load(zero as unknown as JcsJsonValue),
);

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
let app: pg.Pool;
let server: Running;

async function addAssignment(
  q: (text: string, values: unknown[]) => Promise<unknown>,
  assignmentId: string,
  studentIds: string[],
): Promise<void> {
  await q(
    `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
     VALUES ($1, $2, $3, 1, $4)`,
    [assignmentId, id.k1, id.a, id.vesna],
  );
  await q(
    `INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
       opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1, 1, 'Zadatak (test)', 'Upute za izmišljeni zadatak.', 'essay', now(),
       now() + interval '30 days', 'partially_allowed', '{proofreading}', 'basic', true, $2)`,
    [assignmentId, id.vesna],
  );
  await q(
    `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
     SELECT $1::uuid, 1, unnest($2::uuid[]), $3::uuid`,
    [assignmentId, studentIds, id.a],
  );
}

async function fixture(): Promise<void> {
  const q = (text: string, values: unknown[] = []) => admin.query(text, values);
  await q("BEGIN");
  await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    id.a,
    `it-err-${suffix}`,
  ]);
  await q(
    `INSERT INTO institution.institution_settings
       (institution_id, display_name, enrollment_attempt_limit, enrollment_attempt_window)
     VALUES ($1, 'Fakultet A (test)', 5, '15 minutes')`,
    [id.a],
  );
  const accounts: [string, string][] = (["adminA", "vesna", "petra", ...students] as const).map(
    (name) => [id[name], name] as [string, string],
  );
  for (const [user, name] of accounts) {
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.test', $3, $4)`,
      [user, id.a, `sub-${name}-${suffix}`, `${name}-${suffix}@fak.invalid`],
    );
  }
  for (const name of [...students, "vesna", "petra"] as const) {
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [tokens[name], id[name], id.a],
    );
  }
  await q("SELECT institution.appoint_institution_admin($1, $2)", [id.adminA, `Zahtjev ${suffix}`]);
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'teacher', $3, now())`,
    [id.a, id.vesna, id.adminA],
  );
  // A teacher of the same institution with no tie to the course (attack plan #136 A3).
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'teacher', $3, now())`,
    [id.a, id.petra, id.adminA],
  );
  await q(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [id.k1, id.a, id.vesna],
  );
  const studentIds = students.map((name) => id[name]);
  await q(
    `WITH m AS (INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'teacher' UNION ALL SELECT $1::uuid, $2::uuid, unnest($4::uuid[]), 'student'
       RETURNING user_id, institution_id, role)
       -- F4S-V4-STUDENT: every student's last login released the student affiliation.
       INSERT INTO identity.student_affiliation (user_id, institution_id)
       SELECT user_id, institution_id FROM m WHERE role = 'student' ON CONFLICT (user_id) DO NOTHING`,
    [id.k1, id.a, id.vesna, studentIds],
  );
  await addAssignment(q, id.z1, studentIds);
  await q(
    "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
    [id.domainA, id.a],
  );
  const key = await signer.publicVerificationKey();
  if (!key.ok) throw new Error("development key");
  await q(
    `INSERT INTO evidence.signing_key
       (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
     VALUES ($1, $2, $3, $4, 'receipt', 'Ed25519', $5, date_trunc('minute', now()) - interval '1 day')`,
    [key.value.keyId, key.value.keyVersion, id.domainA, id.a, key.value.keyBase64Url],
  );
  // Another institution with a student of its own (attack plan #136 A2).
  await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    id.b,
    `it-err-b-${suffix}`,
  ]);
  await q(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.test', $3, $4)`,
    [id.marko, id.b, `sub-marko-${suffix}`, `marko-${suffix}@fak-b.invalid`],
  );
  await q(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [tokens.marko, id.marko, id.b],
  );
  await q("COMMIT");
}

beforeAll(async () => {
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [APP_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await fixture();
  const url = new URL(ADMIN_URL);
  url.username = APP_LOGIN;
  url.password = password;
  app = new pg.Pool({ connectionString: url.href, max: 4 });
  const withActor = createWithActor(app);
  const main = {
    withActor,
    actorReader: createActorReader(withActor),
    workOpener: createWorkOpener(withActor),
    settingsWriter: createSettingsWriter(withActor),
    webauthnCredentials: createWebAuthnCredentials(withActor),
    // IDE-2FA-SRV: the TOTP port is lazy and these routes never call it.
    totp: { ...totpAuth, status: createSecondFactorStatusReader(withActor) },
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createEvidenceOpenRoute(main),
      createEvidenceCommitRouteFor(main, { signer, payloads }),
      createEvidenceReplayRouteFor(main, { payloads }),
    ],
  });
});

afterAll(async () => {
  await server?.close();
  await app?.end();
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  await admin.end();
  rmSync(seedDir, { recursive: true, force: true });
});

type Answer = { status: number; text: string; body: Record<string, unknown> };
function post(path: string, body: unknown, who: string | null): Promise<Answer> {
  const text = JSON.stringify(body);
  const cookie: Record<string, string> =
    who === null ? {} : { cookie: `__Host-ductus_session=${who}` };
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        method: "POST",
        path,
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "ductus-protocol": "1",
          ...cookie,
          "content-length": String(Buffer.byteLength(text)),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => (data += chunk.toString("utf8")));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: data, body: JSON.parse(data) }),
        );
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}
const replay = (body: unknown, who: string | null) => post("/api/v1/evidence/replay", body, who);

describe("evidence/replay through a real server over real PostgreSQL", () => {
  let documentId = "";
  let segment = "";
  let start = "";

  async function firstCommit(owner: Student, assignmentId = id.z1) {
    const opened = await post(
      "/api/v1/evidence/open",
      { assignmentId, start: true, maxWorkSchemaVersion: 4 },
      tokens[owner],
    );
    expect(opened.status).toBe(200);
    const body = opened.body as {
      documentId: string;
      documentHash: string;
      evidenceProfileId: string;
      document: string;
    };
    const documentId = body.documentId;
    const start = Buffer.from(body.document, "base64").toString("utf8");
    const template = asV4(chain.segments[0]!.segment);
    const document = states[0]!;
    const segment = canonicalizeJcs({
      ...template,
      documentId,
      sessionId: `sesija-${suffix}`,
      segmentId: `segment-${documentId}-1`,
      sequenceFrom: 1,
      sequenceTo: 1,
      initialDocumentHash: body.documentHash,
      finalDocumentHash: sha256(document),
      predecessorSegmentHash: null,
      evidenceProfileId: body.evidenceProfileId,
      events: [
        {
          ...events[0],
          sequence: 1,
          beforeDocumentHash: body.documentHash,
          afterDocumentHash: sha256(document),
        },
      ],
    });
    const committed = await post(
      "/api/v1/evidence/commit",
      {
        documentId,
        clientTransactionId: `tx-${documentId}-1`,
        baseRevision: 0,
        segments: [Buffer.from(segment, "utf8").toString("base64")],
        document: Buffer.from(document, "utf8").toString("base64"),
      },
      tokens[owner],
    );
    expect(committed.status).toBe(200);
    return { documentId, start, segment };
  }

  async function freshWork(owner: Student) {
    const assignmentId = randomUUID();
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await addAssignment((text, values) => client.query(text, values), assignmentId, [id[owner]]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return firstCommit(owner, assignmentId);
  }

  async function expectPrivateReplay(documentId: string) {
    const before = storageReads;
    const denied = await replay({ documentId, from: 0 }, tokens.vesna);
    expect(denied).toMatchObject({ status: 404, body: { status: "not_found" } });
    expect(storageReads).toBe(before);
  }

  async function submitForReplay(owner: Student, documentId: string, revision: number) {
    const withActor = createWithActor(app);
    await expectPrivateReplay(documentId);
    const requested = await withActor(tokens[owner], (tx) =>
      tx.query<{ outcome: string; requestId: string }>(
        'SELECT outcome, submission_request_id AS "requestId" FROM app.request_submission($1, $2)',
        [documentId, revision],
      ),
    );
    expect(requested.rows).toEqual([{ outcome: "requested", requestId: expect.any(String) }]);
    // Recording a request alone grants no teacher replay access.
    await expectPrivateReplay(documentId);
    const recorded = await withActor(tokens[owner], (tx) =>
      tx.query("SELECT outcome, submission_id FROM app.record_requested_submission($1)", [
        requested.rows[0]!.requestId,
      ]),
    );
    expect(recorded.rows).toEqual([{ outcome: "recorded", submission_id: expect.any(String) }]);
  }

  beforeAll(async () => {
    ({ documentId, start, segment } = await firstCommit("ana"));
  });

  it("the owner reads the first page: the stored segment bytes and the document before them, as JCS", async () => {
    const page = await replay({ documentId, from: 0 }, tokens.ana);
    expect(page.status).toBe(200);
    expect(page.body).toEqual({
      replayFormat: "ductus-evidence-replay-v1",
      segmentCount: 1,
      head: { segmentHash: sha256(segment), segmentCount: 1 },
      from: 0,
      next: null,
      startDocument: start,
      segments: [segment],
      arrivals: { [sha256(segment)]: { receivedAt: MINUTE_FORM, late: expect.any(Boolean) } },
      resumeDocuments: {},
      resolutions: {},
      // SRV-VRACANJE-VERZIJE-DNEVNIK: no segment of this record is a recorded restore.
      restores: {},
      // REPRO-SESIJE-SRV: one session, the server's acceptance minute of its segment.
      sessions: [
        { number: 1, firstIndex: 0, lastIndex: 0, startedAt: MINUTE_FORM, endedAt: MINUTE_FORM },
      ],
      // SRV-PRIJEDLOG-DNEVNIK: no accepted teacher's suggestion in this record.
      suggestions: {},
    });
    const [session] = page.body.sessions as { startedAt: string; endedAt: string }[];
    expect(session?.endedAt).toBe(session?.startedAt);
    expect(page.text).toBe(canonicalizeJcs(page.body));
  });

  it("R-98: a teacher opening is recorded even if replay fails, and retrying leaves the same revisions", async () => {
    const { documentId, segment } = await freshWork("ana");
    const request = { documentId, from: 0 };
    const head = { segmentHash: sha256(segment), segmentCount: 1 };
    const versions = async () =>
      (
        await admin.query(
          `SELECT p.head_segment_hash AS head, d.current_revision::int AS current_revision,
                r.revision::int AS revision, r.content_hash
           FROM evidence.document d
           JOIN evidence.package p ON p.document_id = d.id
           JOIN evidence.document_revision r ON r.document_id = d.id
          WHERE d.id = $1 AND d.institution_id = $2 ORDER BY r.revision`,
          [documentId, id.a],
        )
      ).rows;
    const openings = async () =>
      (
        await admin.query(
          `SELECT id FROM audit.access_log
          WHERE document_id = $1 AND institution_id = $2 AND reader_id = $3 AND owner_id = $4
            AND reader_role = 'teacher' AND surface = 'replay'`,
          [documentId, id.a, id.vesna, id.ana],
        )
      ).rows;

    const before = await versions();
    expect(before).toContainEqual(
      expect.objectContaining({ head: head.segmentHash, current_revision: 1, revision: 1 }),
    );
    await submitForReplay("ana", documentId, 1);
    // Private reads did not record an opening. The first accessible read will fail in storage.
    expect(await openings()).toEqual([]);
    corruptBytes = new TextEncoder().encode(segment.replace("sesija-", "sesijA-"));
    try {
      expect(await replay(request, tokens.vesna)).toMatchObject({
        status: 503,
        body: { status: "unavailable", stage: "storage" },
      });
    } finally {
      corruptBytes = null;
    }
    const failed = await openings();
    expect(failed).toHaveLength(1);
    expect(await versions()).toEqual(before);

    expect(await replay(request, tokens.vesna)).toMatchObject({
      status: 200,
      body: { head, segments: [segment] },
    });
    // The retry may cross an access window. Never infer the outcome from the number of openings.
    expect(await openings()).toEqual(expect.arrayContaining(failed));
    expect(await versions()).toEqual(before);
  });

  it("A3: the teacher of the assignment gets the same submitted bytes (PRODUCT §5 rule 5)", async () => {
    const { documentId, segment } = await freshWork("ana");
    await submitForReplay("ana", documentId, 1);
    const owner = await replay({ documentId, from: 0 }, tokens.ana);
    const teacher = await replay({ documentId, from: 0 }, tokens.vesna);
    expect(teacher.status).toBe(200);
    expect(teacher.text).toBe(owner.text);

    const returned = await createWithActor(app)(tokens.vesna, (tx) =>
      tx.query("SELECT outcome FROM app.return_work_for_revision($1, 'Doradi uvod.', NULL)", [
        documentId,
      ]),
    );
    expect(returned.rows).toEqual([{ outcome: "returned" }]);
    const second = await secondCommit("ana", documentId, segment);
    const draft = await replay({ documentId, from: 0 }, tokens.ana);
    expect(draft.body).toMatchObject({ segments: [segment, second], segmentCount: 2 });
    expect((await replay({ documentId, from: 0 }, tokens.vesna)).text).toBe(teacher.text);

    const before = storageReads;
    expect(
      await replay({ documentId, from: 1, head: draft.body.head }, tokens.vesna),
    ).toMatchObject({ status: 409, body: { status: "record_changed" } });
    expect(storageReads).toBe(before);
  });

  it("A1, A2, A3: another student of the course, a teacher not of the course and a student of another institution get the 404 of a missing work; storage is not read", async () => {
    const { documentId } = await freshWork("ana");
    await submitForReplay("ana", documentId, 1);
    const missing = await replay(
      { documentId: `dokument-nepostojeci-${suffix}`, from: 0 },
      tokens.ana,
    );
    expect(missing).toMatchObject({ status: 404, body: { status: "not_found" } });
    const before = storageReads;
    for (const who of [tokens.ivo, tokens.petra, tokens.marko]) {
      const answer = await replay({ documentId, from: 0 }, who);
      expect(answer.status).toBe(404);
      expect(answer.text).toBe(missing.text);
    }
    expect(storageReads).toBe(before);
  });

  it("A7: a foreign reader with a head that is not the record's still gets 404, never 409", async () => {
    const head = { segmentHash: "0".repeat(64), segmentCount: 2 };
    expect((await replay({ documentId, from: 1, head }, tokens.marko)).status).toBe(404);
    expect((await replay({ documentId, from: 1, head }, tokens.ana)).status).toBe(409);
  });

  it("C19: a page past the pinned end is 404; the pinned head of the record itself is read", async () => {
    const head = { segmentHash: sha256(segment), segmentCount: 1 };
    expect((await replay({ documentId, from: 1, head }, tokens.ana)).status).toBe(404);
  });

  it("A6: no session cookie and an unknown session are 401", async () => {
    expect((await replay({ documentId, from: 0 }, null)).status).toBe(401);
    const unknown = await replay({ documentId, from: 0 }, randomBytes(32).toString("base64url"));
    expect(unknown).toMatchObject({ status: 401, body: { status: "unauthenticated" } });
  });
  it("C14: an object that is not the listed segment is 503 storage, never 404 or a page", async () => {
    corruptBytes = new TextEncoder().encode(segment.replace("sesija-", "sesijA-"));
    try {
      const answer = await replay({ documentId, from: 0 }, tokens.ana);
      expect(answer).toMatchObject({
        status: 503,
        body: { status: "unavailable", stage: "storage" },
      });
      expect(answer.text).not.toContain("sesij");
    } finally {
      corruptBytes = null;
    }
  });

  async function secondCommit(owner: Student, documentId: string, segment: string) {
    const template = asV4(chain.segments[0]!.segment);
    const before = states[0]!;
    const after = states[1]!;
    const second = canonicalizeJcs({
      ...template,
      documentId,
      sessionId: `sesija-${suffix}`,
      segmentId: `segment-${documentId}-2`,
      sequenceFrom: 2,
      sequenceTo: 2,
      initialDocumentHash: sha256(before),
      finalDocumentHash: sha256(after),
      predecessorSegmentHash: sha256(segment),
      evidenceProfileId: (JSON.parse(segment) as { evidenceProfileId: string }).evidenceProfileId,
      events: [
        {
          ...events[1],
          sequence: 2,
          beforeDocumentHash: sha256(before),
          afterDocumentHash: sha256(after),
        },
      ],
    });
    const committed = await post(
      "/api/v1/evidence/commit",
      {
        documentId,
        clientTransactionId: `tx-${documentId}-2`,
        baseRevision: 1,
        segments: [Buffer.from(second, "utf8").toString("base64")],
        document: Buffer.from(after, "utf8").toString("base64"),
      },
      tokens[owner],
    );
    expect(committed.status).toBe(200);
    return second;
  }

  it("M5-17: rejects a pinned replay continuation when its stored segment fails validation", async () => {
    const work = await firstCommit("lea");
    const second = await secondCommit("lea", work.documentId, work.segment);
    const secondHash = sha256(second);
    const opened = await replay({ documentId: work.documentId, from: 0 }, tokens.lea);
    expect(opened).toMatchObject({
      status: 200,
      body: {
        head: { segmentHash: secondHash, segmentCount: 2 },
        segments: [work.segment, second],
      },
    });
    const tail = { documentId: work.documentId, from: 1, head: opened.body.head };

    // The continuation also reads its predecessor. Truncate only the requested segment.
    const read = payloads.readImmutable.bind(payloads);
    let truncated = false;
    const store = vi.spyOn(payloads, "readImmutable").mockImplementation(async (input) => {
      const result = await read(input);
      if (input.segmentHash !== secondHash || result.status !== "found") return result;
      truncated = true;
      return { ...result, bytes: result.bytes.subarray(0, -1) };
    });
    try {
      const failed = await replay(tail, tokens.lea);
      expect(truncated).toBe(true);
      expect(failed.status).toBe(503);
      expect(failed.body).toEqual({ status: "unavailable", stage: "storage" });
    } finally {
      store.mockRestore();
    }

    expect(await replay(tail, tokens.lea)).toMatchObject({
      status: 200,
      body: { head: tail.head, from: 1, segments: [second], next: null },
    });
  });

  it("R-153: the same session and replay head give no access after the teacher role expires", async () => {
    // Use a separate work so this also runs alone, without the record growth test.
    const work = await freshWork("ivo");
    const second = await secondCommit("ivo", work.documentId, work.segment);
    await submitForReplay("ivo", work.documentId, 2);
    const first = { documentId: work.documentId, from: 0 };
    const opened = await replay(first, tokens.vesna);
    expect(opened.status).toBe(200);
    const tail = { ...first, from: 1, head: opened.body.head };
    const allowed = await replay(tail, tokens.vesna);
    expect(allowed).toMatchObject({ status: 200, body: { from: 1, segments: [second] } });
    const missing = await replay({ ...tail, documentId: `missing-${suffix}` }, tokens.vesna);
    expect(missing).toMatchObject({ status: 404, body: { status: "not_found" } });

    // Change only the synthetic role. Its session, membership and the work stay live.
    const setExpired = (expired: boolean) =>
      admin.query(
        `UPDATE institution.institution_role SET expires_at = CASE WHEN $3 THEN now() END
          WHERE institution_id = $1 AND user_id = $2 AND role = 'teacher'`,
        [id.a, id.vesna, expired],
      );
    try {
      expect((await setExpired(true)).rowCount).toBe(1);
      const reads = storageReads;
      for (const request of [tail, first]) {
        const denied = await replay(request, tokens.vesna);
        expect(denied.status).toBe(404);
        expect(denied.text).toBe(missing.text);
      }
      expect(storageReads).toBe(reads);
      expect((await replay(tail, tokens.ivo)).text).toBe(allowed.text);
    } finally {
      await setExpired(false);
    }
    expect((await replay(tail, tokens.vesna)).text).toBe(allowed.text);
  });

  it("C19: a record that grows between pages is read up to the pinned head; a fresh first page sees the new head", async () => {
    const { documentId, segment } = await freshWork("ana");
    const pinned = (await replay({ documentId, from: 0 }, tokens.ana)).body.head as {
      segmentHash: string;
      segmentCount: number;
    };
    const second = await secondCommit("ana", documentId, segment);
    // The old pin still holds: nothing past it is served, never a page of two records.
    expect((await replay({ documentId, from: 1, head: pinned }, tokens.ana)).status).toBe(404);
    const fresh = await replay({ documentId, from: 0 }, tokens.ana);
    expect(fresh.body).toMatchObject({
      segmentCount: 2,
      head: { segmentHash: sha256(second), segmentCount: 2 },
      segments: [segment, second],
      next: null,
    });
    const head = fresh.body.head;
    await submitForReplay("ana", documentId, 2);
    const later = await replay({ documentId, from: 1, head }, tokens.vesna);
    expect(later.body).toMatchObject({ from: 1, segments: [second], startDocument: null });
  });
  async function storeSecondResolution(documentId: string, secondHash: string) {
    const written = await admin.query(
      `INSERT INTO evidence.revision_resolution (receipt_id, evidence_package_id, institution_id,
         principal_id, document_id, revision, conflict_base_revision, kind, created_at)
       SELECT r.id, r.evidence_package_id, r.institution_id, $3, $1, 2, 0, 'keep_local', now()
         FROM evidence.receipt r WHERE r.institution_id = $2 AND r.payload_sha256 = $4`,
      [documentId, id.a, id.ana, secondHash],
    );
    expect(written.rowCount).toBe(1);
  }

  it("F4-EDI-R05-SRV (B2): a stored resolution is on the page of its segment, the same bytes for owner and teacher", async () => {
    const { documentId, segment } = await freshWork("ana");
    await secondCommit("ana", documentId, segment);
    // Written as the commit with a resolution writes it (B1): revision 2, kept over revision 0.
    const second = (await replay({ documentId, from: 0 }, tokens.ana)).body.head as {
      segmentHash: string;
      segmentCount: number;
    };
    await storeSecondResolution(documentId, second.segmentHash);
    await submitForReplay("ana", documentId, 2);
    const resolved = { [second.segmentHash]: { kind: "keep_local", conflictBaseRevision: 0 } };
    const owner = await replay({ documentId, from: 0 }, tokens.ana);
    const teacher = await replay({ documentId, from: 0 }, tokens.vesna);
    expect(owner.status).toBe(200);
    expect(owner.body.resolutions).toEqual(resolved);
    expect(teacher.text).toBe(owner.text);
    expect(owner.text).toBe(canonicalizeJcs(owner.body));
    // A later page names its own segment.
    const later = await replay({ documentId, from: 1, head: second }, tokens.vesna);
    expect(later.body).toMatchObject({ from: 1, resolutions: resolved });
    // A reader who may not see the work still gets the answer of a missing one.
    for (const who of [tokens.ivo, tokens.petra, tokens.marko]) {
      expect((await replay({ documentId, from: 0 }, who)).status).toBe(404);
    }
  });
  it("F4-EDI-R05-SRV (B3): a commit with a resolution through the route is on the replay page; a wrong base or a changed retry writes nothing", async () => {
    const { documentId, segment } = await freshWork("ana");
    const second = await secondCommit("ana", documentId, segment);
    await storeSecondResolution(documentId, sha256(second));
    const first = JSON.parse(segment) as { evidenceProfileId: string };
    const head = (await replay({ documentId, from: 0 }, tokens.ana)).body.head as {
      segmentHash: string;
      segmentCount: number;
    };
    const template = asV4(chain.segments[1]!.segment);
    const before = states[1]!;
    const after = states[2]!;
    const third = canonicalizeJcs({
      ...template,
      documentId,
      // F4S-09: keep_local over a conflict stands on a revision another session wrote.
      sessionId: `sesija-${suffix}-druga`,
      segmentId: `segment-${suffix}-3`,
      sequenceFrom: 3,
      sequenceTo: 3,
      initialDocumentHash: sha256(before),
      finalDocumentHash: sha256(after),
      predecessorSegmentHash: head.segmentHash,
      evidenceProfileId: first.evidenceProfileId,
      events: [
        {
          ...events[2],
          sequence: 3,
          beforeDocumentHash: sha256(before),
          afterDocumentHash: sha256(after),
        },
      ],
    });
    const body = (resolution: unknown) => ({
      documentId,
      clientTransactionId: `tx-${suffix}-3`,
      baseRevision: 2,
      segments: [Buffer.from(third, "utf8").toString("base64")],
      document: Buffer.from(after, "utf8").toString("base64"),
      ...(resolution === undefined ? {} : { resolution }),
    });
    // The base the commit is written on resolves no conflict: 422, and nothing is stored.
    const equal = await post(
      "/api/v1/evidence/commit",
      body({ kind: "keep_local", conflictBaseRevision: 2 }),
      tokens.ana,
    );
    expect(equal).toMatchObject({ status: 422, body: { status: "invalid" } });
    expect((await replay({ documentId, from: 0 }, tokens.ana)).body.segmentCount).toBe(2);

    const keep = { kind: "keep_local", conflictBaseRevision: 1 };
    const committed = await post("/api/v1/evidence/commit", body(keep), tokens.ana);
    expect(committed).toMatchObject({ status: 200, body: { status: "committed", revision: 3 } });
    // The same request again is the same answer; without the resolution, or with another
    // base M, it is another request: 409, and the stored resolution stays as it was.
    const again = await post("/api/v1/evidence/commit", body(keep), tokens.ana);
    expect(again).toMatchObject({ status: 200, body: { duplicate: true, revision: 3 } });
    const changed = await post("/api/v1/evidence/commit", body(undefined), tokens.ana);
    expect(changed).toMatchObject({ status: 409, body: { status: "txid_reused" } });
    const otherBase = await post(
      "/api/v1/evidence/commit",
      body({ kind: "keep_local", conflictBaseRevision: 0 }),
      tokens.ana,
    );
    expect(otherBase).toMatchObject({ status: 409, body: { status: "txid_reused" } });
    expect((await replay({ documentId, from: 0 }, tokens.ana)).body.segmentCount).toBe(3);

    const stored = await admin.query(
      `SELECT revision::int AS revision, conflict_base_revision::int AS base, kind FROM evidence.revision_resolution
        WHERE document_id = $1 AND revision >= 3`,
      [documentId],
    );
    expect(stored.rows).toEqual([{ revision: 3, base: 1, kind: "keep_local" }]);

    await submitForReplay("ana", documentId, 3);
    const owner = await replay({ documentId, from: 0 }, tokens.ana);
    const teacher = await replay({ documentId, from: 0 }, tokens.vesna);
    expect(owner.body).toMatchObject({ segmentCount: 3, head: { segmentHash: sha256(third) } });
    expect(owner.body.resolutions).toEqual({
      [head.segmentHash]: { kind: "keep_local", conflictBaseRevision: 0 },
      [sha256(third)]: keep,
    });
    expect(teacher.text).toBe(owner.text);
    expect(owner.text).toBe(canonicalizeJcs(owner.body));
    // REPRO-SESIJE-SRV: the third segment names another client session, so a second session.
    expect(owner.body.sessions).toEqual([
      { number: 1, firstIndex: 0, lastIndex: 1, startedAt: MINUTE_FORM, endedAt: MINUTE_FORM },
      { number: 2, firstIndex: 2, lastIndex: 2, startedAt: MINUTE_FORM, endedAt: MINUTE_FORM },
    ]);
  });
  it("OPORAVAK-SLANJA: the client's statement is on the page of its own segment, the same bytes for owner and teacher, and no one else gets it", async () => {
    const { documentId, segment } = await freshWork("ana");
    await secondCommit("ana", documentId, segment);
    // Before: a record none of whose commits carried it has no key, on any page.
    const old = await replay({ documentId, from: 0 }, tokens.ana);
    expect(old.status).toBe(200);
    expect("stepsNotReceived" in old.body).toBe(false);
    const { segmentHash, segmentCount } = old.body.head as {
      segmentHash: string;
      segmentCount: number;
    };

    const last = JSON.parse((old.body.segments as string[]).at(-1)!) as GoldenSegment & {
      finalDocumentHash: string;
    };
    const before = states.find((text) => sha256(text) === last.finalDocumentHash)!;
    const event = {
      ...events[2]!,
      sequence: segmentCount + 1,
      source: "unattributed",
      beforeDocumentHash: sha256(before),
    };
    const after = canonicalizeJcs(
      replayer.toCanonical(
        replayer.apply(replayer.load(JSON.parse(before) as JcsJsonValue), event as never),
      ),
    );
    const marked = canonicalizeJcs({
      ...last,
      segmentId: `segment-${suffix}-oznaka`,
      sequenceFrom: segmentCount + 1,
      sequenceTo: segmentCount + 1,
      initialDocumentHash: sha256(before),
      finalDocumentHash: sha256(after),
      predecessorSegmentHash: segmentHash,
      events: [{ ...event, afterDocumentHash: sha256(after) }],
    } as JcsJsonValue);
    const committed = await post(
      "/api/v1/evidence/commit",
      {
        documentId,
        clientTransactionId: `tx-${suffix}-oznaka`,
        baseRevision: segmentCount,
        segments: [Buffer.from(marked, "utf8").toString("base64")],
        document: Buffer.from(after, "utf8").toString("base64"),
        stepsNotReceived: true,
        interruption: { cause: "offline", statedBy: "client" },
      },
      tokens.ana,
    );
    expect(committed).toMatchObject({ status: 200, body: { status: "committed" } });

    const interruption = { cause: "offline", statedBy: "client" };
    const statement = { [sha256(marked)]: { statedBy: "client", interruption } };
    await submitForReplay("ana", documentId, segmentCount + 1);
    const owner = await replay({ documentId, from: 0 }, tokens.ana);
    const teacher = await replay({ documentId, from: 0 }, tokens.vesna);
    expect(owner.body.stepsNotReceived).toEqual(statement);
    expect(owner.body.segments).toEqual([...(old.body.segments as string[]), marked]);
    expect(teacher.text).toBe(owner.text);
    expect(owner.text).toBe(canonicalizeJcs(owner.body));
    // The page that starts at the segment has it for both; a page pinned before it has no key.
    const tail = { documentId, from: segmentCount, head: owner.body.head };
    const later = await replay(tail, tokens.vesna);
    expect(later.body).toMatchObject({ segments: [marked], stepsNotReceived: statement });
    expect((await replay(tail, tokens.ana)).text).toBe(later.text);
    if (segmentCount > 1) {
      const pinned = { documentId, from: 1, head: old.body.head };
      const earlier = await replay(pinned, tokens.vesna);
      expect(earlier.status).toBe(200);
      expect("stepsNotReceived" in earlier.body).toBe(false);
    }
    // Whoever may not see the work gets the answer of a missing one, without the statement.
    const missing = await replay({ documentId: `missing-${suffix}`, from: 0 }, tokens.ana);
    for (const who of [tokens.ivo, tokens.petra, tokens.marko]) {
      const refused = await replay({ documentId, from: 0 }, who);
      expect(refused.status).toBe(404);
      expect(refused.text).toBe(missing.text);
    }
  });
});
