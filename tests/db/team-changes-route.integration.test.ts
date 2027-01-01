import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createActorReader,
  createSecondFactorStatusReader,
  createSettingsWriter,
  createWebAuthnCredentials,
  createWithActor,
  createWorkOpener,
  POOLS,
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
  createTeamChangesRouteFor,
  createLayers,
  type Running,
  startServer,
  TEAM_CHANGES_PLACES,
  TEAM_CHANGES_WAIT_MS,
} from "../../server/http/index.ts";
import { deferred } from "../../test-support/deferred/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// IP-6: the changes of a team's shared document through a real server over real
// PostgreSQL with RLS and a ductus_app login. Two members write through the
// commit route; every current member reads the same bytes, each change with its
// author, and nobody else learns that the document exists.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test creates a login and deletes the rows it wrote");
const suffix = randomBytes(5).toString("hex");
const login = `it_team_changes_route_${suffix}`;
const ORIGIN = "https://ductura.example.invalid";
const ROOT = join(import.meta.dirname, "../..");
const password = randomBytes(24).toString("hex");
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
type Person = ReturnType<typeof person>;
const teacher = person();
const holder = person();
const member = person();
const leaving = person();
const classmate = person();
const otherTeam = [person(), person()];
const elsewhere = person();
const students = [holder, member, leaving, classmate, ...otherTeam];
const faculty = randomUUID();
const otherFaculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const domain = randomUUID();
const nameOf = (one: Person) => `Osoba ${one.id.slice(0, 8)}`;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// The seed lives outside the repository, as the signer demands.
const seedDir = mkdtempSync(join(tmpdir(), "team-changes-route-"));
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
const atStart = {
  ...thirdGolden,
  steps: (thirdGolden.steps as Record<string, unknown>[]).map((step) => ({
    ...step,
    from: 1,
    to: 1,
  })),
};
// The fourth is saved only while the reading queue is full.
const events = [
  onZero(chain.segments[0]!.segment.events[0]!),
  onZero(chain.segments[0]!.segment.events[1]!),
  atStart,
  atStart,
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
// While set, every read of the changes keeps the connection it took from the real pool.
let hold: Promise<void> | null = null;
let holding = 0;
let mostHolding = 0;

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-changes-route-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet promjene tima')",
    [faculty],
  );
  await admin.query(
    "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
    [domain, faculty],
  );
  for (const one of [teacher, ...students]) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [one.id, faculty, `${suffix}-${one.id}`, `${suffix}-${one.id}@team-changes.example`],
    );
    await admin.query(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      [one.token, one.id, faculty],
    );
  }
  await admin.query(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    [faculty, teacher.id],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij promjene tima', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    [course, faculty, teacher.id],
  );
  for (const one of [teacher, ...students])
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
      [course, faculty, one.id, one === teacher ? "teacher" : "student"],
    );
  // One statement: an assignment and its current version refer to each other.
  await admin.query(
    `WITH created AS (
       INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4))
     INSERT INTO institution.assignment_version
       (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
        ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1, $3, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', 'essay', now() - interval '1 day',
             now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'basic', false, $4)`,
    [assignment, course, faculty, teacher.id],
  );
  for (const one of students) {
    await admin.query(
      "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, $2)",
      [one.id, faculty],
    );
    await admin.query(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       VALUES ($1, 1, $2, $3)`,
      [assignment, one.id, faculty],
    );
  }
  for (const one of students)
    await admin.query(
      "INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name) VALUES ($1, $2, $3, 'Probna')",
      [one.id, faculty, nameOf(one)],
    );
  await admin.query(
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
     VALUES ($1, $2, true, 2, 4, 'student_choice', 'shared_document', $3)`,
    [faculty, assignment, teacher.id],
  );
  for (const team of [[holder, member, leaving], otherTeam]) {
    const teamId = randomUUID();
    await admin.query(
      "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
      [teamId, faculty, assignment, teacher.id],
    );
    for (const one of team)
      await admin.query(
        `INSERT INTO institution.work_team_member_event
           (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
         VALUES ($1, $2, $3, $4, 'join', $4, 'student')`,
        [faculty, assignment, teamId, one.id],
      );
  }
  const key = await signer.publicVerificationKey();
  if (!key.ok) throw new Error("development key");
  await admin.query(
    `INSERT INTO evidence.signing_key
       (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
     VALUES ($1, $2, $3, $4, 'receipt', 'Ed25519', $5, date_trunc('minute', now()) - interval '1 day')`,
    [key.value.keyId, key.value.keyVersion, domain, faculty, key.value.keyBase64Url],
  );
  // Another faculty with a student of its own.
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    otherFaculty,
    `team-changes-route-b-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    [elsewhere.id, otherFaculty, `${suffix}-${elsewhere.id}`, `${suffix}@elsewhere.example`],
  );
  await admin.query(
    "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
    [elsewhere.token, elsewhere.id, otherFaculty],
  );
  const url = new URL(ADMIN_URL);
  url.username = login;
  url.password = password;
  app = new pg.Pool({ connectionString: url.href, max: POOLS.main.max });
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
  const holdingActor: typeof withActor = (token, work) =>
    withActor(token, async (tx) => {
      holding += 1;
      mostHolding = Math.max(mostHolding, holding);
      try {
        await hold;
        return await work(tx);
      } finally {
        holding -= 1;
      }
    });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createEvidenceOpenRoute(main),
      createEvidenceCommitRouteFor(main, { signer, payloads }),
      createTeamChangesRouteFor({ ...main, withActor: holdingActor }, { payloads }),
    ],
  });
});

afterAll(async () => {
  await server?.close();
  await app?.end();
  // Some of the records are append-only; only a replica session removes this faculty's own.
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role = replica");
    const tables = await cleaner.query<{ name: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.column_name = 'institution_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit')`,
    );
    for (const one of [faculty, otherFaculty]) {
      for (const { name } of tables.rows)
        await cleaner.query(`DELETE FROM ${name} WHERE institution_id = $1`, [one]);
      await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [one]);
    }
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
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
const changes = (documentId: string, fromRevision: number, who: string | null) =>
  post("/api/v1/evidence/team-changes", { documentId, fromRevision: String(fromRevision) }, who);

type Opened = { documentId: string; documentHash: string; evidenceProfileId: string };
type Change = {
  revision: number;
  segmentHash: string;
  segment: string;
  author: { givenName: string; familyName: string };
};

describe("evidence/team-changes through a real server over real PostgreSQL", () => {
  const written: string[] = [];
  const authors = [holder, member, holder];
  let documentId = "";
  let profile = "";
  let zeroHash = "";

  /** Saves the event at this index as the next revision, through the commit route. */
  const save = async (index: number, author: Person): Promise<Answer> => {
    const document = states[index]!;
    const before = index === 0 ? zeroHash : sha256(states[index - 1]!);
    const after = sha256(document);
    const sequence = index + 1;
    const segment = canonicalizeJcs({
      ...asV4(chain.segments[0]!.segment),
      documentId,
      sessionId: `sesija-${suffix}-${index % 2}`,
      segmentId: `segment-${suffix}-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: index === 0 ? null : sha256(written[index - 1]!),
      evidenceProfileId: profile,
      events: [
        { ...events[index], sequence, beforeDocumentHash: before, afterDocumentHash: after },
      ],
    } as unknown as JcsJsonValue);
    const answer = await post(
      "/api/v1/evidence/commit",
      {
        documentId,
        clientTransactionId: `tx-${suffix}-${sequence}`,
        baseRevision: index,
        segments: [Buffer.from(segment, "utf8").toString("base64")],
        document: Buffer.from(document, "utf8").toString("base64"),
      },
      author.token,
    );
    if (answer.status === 200) written.push(segment);
    return answer;
  };

  beforeAll(async () => {
    const opened: Opened[] = [];
    for (const one of [holder, member, leaving]) {
      const answer = await post(
        "/api/v1/evidence/open",
        { assignmentId: assignment, start: true, maxWorkSchemaVersion: 4 },
        one.token,
      );
      expect(answer.status).toBe(200);
      opened.push(answer.body as Opened);
    }
    const [work] = opened as [Opened, ...Opened[]];
    expect(new Set(opened.map((one) => one.documentId))).toEqual(new Set([work.documentId]));
    documentId = work.documentId;
    profile = work.evidenceProfileId;
    zeroHash = work.documentHash;
    for (const [index, author] of authors.entries()) {
      const committed = await save(index, author);
      expect(committed.status, committed.text).toBe(200);
    }
  }, 60_000);

  it("a member reads the bytes the others stored, in order, each with its author", async () => {
    const answer = await changes(documentId, 0, member.token);
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toEqual({
      format: "ductura.team-changes.v1",
      notice: "not_authorship_evidence",
      headRevision: 3,
      headSegmentHash: sha256(written[2]!),
      baseSegmentHash: null,
      changes: written.map((segment, index) => ({
        revision: index + 1,
        segmentHash: sha256(segment),
        segment,
        author: { givenName: nameOf(authors[index]!), familyName: "Probna" },
      })),
      hasMore: false,
    });
  });

  it("every current member gets the same bytes", async () => {
    const first = await changes(documentId, 0, holder.token);
    expect(first.status).toBe(200);
    expect((await changes(documentId, 0, member.token)).text).toBe(first.text);
    expect((await changes(documentId, 0, leaving.token)).text).toBe(first.text);
  });

  it("a read from a revision joins the chain there, and one from the head is empty", async () => {
    for (const from of [1, 2, 3]) {
      const { status, body } = await changes(documentId, from, member.token);
      expect(status).toBe(200);
      expect(body.baseSegmentHash).toBe(sha256(written[from - 1]!));
      expect(body.headSegmentHash).toBe(sha256(written[2]!));
      expect((body.changes as Change[]).map(({ segment }) => segment)).toEqual(written.slice(from));
    }
  });

  it("a revision past the head is refused as changed, but only to a member", async () => {
    const answer = await changes(documentId, 4, member.token);
    expect(answer.status).toBe(409);
    expect((await changes(documentId, 4, classmate.token)).status).toBe(404);
  });

  it("no identifier of a person is in the answer", async () => {
    const { text } = await changes(documentId, 0, holder.token);
    for (const one of students) expect(text).not.toContain(one.id);
    expect(text).not.toContain("team-changes.example");
    expect(text).not.toContain("issuer.example");
  });

  it("who is not a member gets the answer of a missing document, and storage is not read", async () => {
    const missing = await changes(`dokument-nepostojeci-${suffix}`, 0, member.token);
    expect(missing.status).toBe(404);
    const reads = storageReads;
    for (const one of [classmate, otherTeam[0]!, elsewhere, teacher]) {
      const answer = await changes(documentId, 0, one.token);
      expect(answer.status).toBe(404);
      expect(answer.text).toBe(missing.text);
    }
    expect(storageReads).toBe(reads);
  });

  it("without a session, or with one nobody has, the answer is 401 and storage is not read", async () => {
    const reads = storageReads;
    expect((await changes(documentId, 0, null)).status).toBe(401);
    const unknown = randomBytes(32).toString("base64url");
    expect((await changes(documentId, 0, unknown)).status).toBe(401);
    expect(storageReads).toBe(reads);
  });

  it("bytes that are not the stored ones are never handed out", async () => {
    corruptBytes = Buffer.from(written[0]!.replace("segment-", "Segment-"), "utf8");
    try {
      const answer = await changes(documentId, 0, member.token);
      expect(answer.status).toBe(503);
      expect(answer.body).toEqual({ status: "unavailable", stage: "storage" });
    } finally {
      corruptBytes = null;
    }
    expect((await changes(documentId, 0, member.token)).status).toBe(200);
  });

  it("who left the team reads nothing from then on", async () => {
    expect((await changes(documentId, 0, leaving.token)).status).toBe(200);
    await createWithActor(app)(leaving.token, (tx) =>
      tx.query("SELECT app.team_action($1, 'leave', NULL)", [assignment]),
    );
    const reads = storageReads;
    expect((await changes(documentId, 0, leaving.token)).status).toBe(404);
    expect(storageReads).toBe(reads);
    expect((await changes(documentId, 0, member.token)).status).toBe(200);
  });

  it("saving and opening go on while every reading place is taken and more reads wait", async () => {
    const release = deferred<void>();
    hold = release.promise;
    mostHolding = 0;
    const waiting = 12;
    try {
      const reads = Array.from({ length: TEAM_CHANGES_PLACES + waiting }, () =>
        changes(documentId, 0, member.token),
      );
      await expect.poll(() => holding).toBe(TEAM_CHANGES_PLACES);
      const saved = await save(3, member);
      expect(saved.status, saved.text).toBe(200);
      const opened = await post(
        "/api/v1/evidence/open",
        { assignmentId: assignment, start: true, maxWorkSchemaVersion: 4 },
        holder.token,
      );
      expect(opened.status, opened.text).toBe(200);
      expect(holding).toBe(TEAM_CHANGES_PLACES);
      // The rest gave up waiting without a query; those that had a place still answer.
      const refused = await Promise.all(
        reads.map((one) =>
          Promise.race([
            one.then(({ status }) => status),
            new Promise<null>((resolve) => setTimeout(resolve, TEAM_CHANGES_WAIT_MS + 1_500, null)),
          ]),
        ),
      );
      expect(refused.filter((status) => status === 503)).toHaveLength(waiting);
      expect(refused.filter((status) => status === null)).toHaveLength(TEAM_CHANGES_PLACES);
      expect(mostHolding).toBe(TEAM_CHANGES_PLACES);
      release.resolve();
      const answered = (await Promise.all(reads)).filter(({ status }) => status === 200);
      expect(answered).toHaveLength(TEAM_CHANGES_PLACES);
    } finally {
      release.resolve();
      hold = null;
    }
    const after = await changes(documentId, 3, member.token);
    expect(after.status).toBe(200);
    expect(after.body.changes).toHaveLength(1);
  }, 20_000);
});
