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
  createSubmissionRouteFor,
  createEvidenceOpenRoute,
  createEvidenceReplayAuthorsRouteFor,
  createEvidenceReplayRouteFor,
  createLayers,
  type Running,
  startServer,
} from "../../server/http/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// IP-13: the replay of a team's shared record with who sent each segment,
// through a real server over real PostgreSQL with RLS and a ductus_app login.
// The two members who write carry the same name and the same device session
// label on purpose: they stay two persons and their sessions are never joined.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test creates a login and deletes the rows it wrote");
const suffix = randomBytes(5).toString("hex");
const login = `it_replay_authors_${suffix}`;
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
const mainTeamId = randomUUID();
const domain = randomUUID();
// The two who write have one and the same name.
const nameOf = (one: Person) =>
  one === holder || one === member ? `Ista ${suffix}` : `Osoba ${one.id.slice(0, 8)}`;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// The seed lives outside the repository, as the signer demands.
const seedDir = mkdtempSync(join(tmpdir(), "replay-authors-"));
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
beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `replay-authors-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet reprodukcija s autorima')",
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
      [one.id, faculty, `${suffix}-${one.id}`, `${suffix}-${one.id}@replay-authors.example`],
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
     VALUES ($1, $2, 'Izmisljeni kolegij reprodukcija s autorima', '2026/2027', 'partially_allowed', $3)`,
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
       INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, notice_template_version)
       VALUES ($1, $2, $3, 1, $4, 4))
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
  for (const [teamId, team] of [
    [mainTeamId, [holder, member, leaving]],
    [randomUUID(), otherTeam],
  ] as const) {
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
    `replay-authors-b-${suffix}`,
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
  for (const one of students.filter((student) => student !== leaving))
    await withActor(one.token, (tx) =>
      tx.query("SELECT institution.acknowledge_notice($1, 1, 4)", [assignment]),
    );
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
      createSubmissionRouteFor(main, { signer, payloads }),
      createEvidenceReplayRouteFor(main, { payloads }),
      createEvidenceReplayAuthorsRouteFor(main, { payloads }),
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
function post(path: string, body: unknown, who: string | null, origin = ORIGIN): Promise<Answer> {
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
          origin,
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
type Page = Record<string, unknown> & {
  authors: { person: string; session: number }[];
};
const AUTHORS = "/api/v1/evidence/replay-authors";
const replay = (documentId: string, who: string | null) =>
  post("/api/v1/evidence/replay", { documentId, from: 0 }, who);
const withAuthors = (documentId: string, who: string | null, page: object = { from: 0 }) =>
  post(AUTHORS, { documentId, ...page }, who);
const openings = async (reader: Person): Promise<Record<string, unknown>[]> =>
  (
    await admin.query<{ entry: Record<string, unknown> }>(
      `SELECT to_jsonb(l) AS entry FROM audit.access_log l WHERE institution_id = $1 AND reader_id = $2`,
      [faculty, reader.id],
    )
  ).rows.map(({ entry }) => entry);
type Opened = { documentId: string; documentHash: string; evidenceProfileId: string };
describe("evidence/replay-authors through a real server over real PostgreSQL", () => {
  const written: string[] = [];
  const authors = [holder, member, holder, member];
  let documentId = "";
  let profile = "";
  let zeroHash = "";

  /** Saves the event at this index as the next revision, through the commit route. */
  const save = async (index: number, author: Person, separate?: Opened): Promise<Answer> => {
    const document = states[index]!;
    const before = index === 0 ? (separate?.documentHash ?? zeroHash) : sha256(states[index - 1]!);
    const after = sha256(document);
    const sequence = index + 1;
    const segment = canonicalizeJcs({
      ...asV4(chain.segments[0]!.segment),
      documentId: separate?.documentId ?? documentId,
      // One label for both writers; the last segment comes from another device.
      sessionId: `sesija-${suffix}-${index === 3 ? 2 : 1}`,
      segmentId: `segment-${suffix}-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: index === 0 ? null : sha256(written[index - 1]!),
      evidenceProfileId: separate?.evidenceProfileId ?? profile,
      events: [
        { ...events[index], sequence, beforeDocumentHash: before, afterDocumentHash: after },
      ],
    } as unknown as JcsJsonValue);
    const answer = await post(
      "/api/v1/evidence/commit",
      {
        documentId: separate?.documentId ?? documentId,
        clientTransactionId: `tx-${suffix}-${sequence}`,
        baseRevision: index,
        segments: [Buffer.from(segment, "utf8").toString("base64")],
        document: Buffer.from(document, "utf8").toString("base64"),
      },
      author.token,
    );
    if (!separate && answer.status === 200) written.push(segment);
    return answer;
  };

  beforeAll(async () => {
    const opened: Opened[] = [];
    for (const one of [holder, member]) {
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
    const empty = await withAuthors(documentId, holder.token);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ head: null, authors: [], persons: [], sessions: [] });
    for (const [index, author] of authors.entries()) {
      const committed = await save(index, author);
      expect(committed.status, committed.text).toBe(200);
    }
  }, 60_000);

  const without = (names: string[], body: object): Record<string, unknown> =>
    Object.fromEntries(Object.entries(body).filter(([name]) => !names.includes(name)));

  /** The person labels of the answer, by the account that saved the first and the second change. */
  const labels = (page: Page): [string, string] => [
    page.authors[0]!.person,
    page.authors[1]!.person,
  ];

  it("two people of one name and one device label stay two persons with sessions of their own", async () => {
    const answer = await withAuthors(documentId, member.token);
    expect(answer.status, answer.text).toBe(200);
    const page = answer.body as Page;
    expect(page.notice).toBe("not_authorship_evidence");
    expect(page.segments).toEqual(written);
    const [first, second] = labels(page);
    expect(first).not.toBe(second);
    const name = { givenName: nameOf(holder), familyName: "Probna" };
    expect(page.persons).toEqual(
      [first, second].sort().map((label) => ({ person: label, ...name })),
    );
    expect(page.authors).toEqual([
      { person: first, session: 1 },
      { person: second, session: 2 },
      { person: first, session: 1 },
      { person: second, session: 3 },
    ]);
    const minute = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/);
    const times = { startedAt: minute, endedAt: minute };
    expect(page.sessions).toEqual([
      { number: 1, person: first, firstIndex: 0, lastIndex: 2, ...times },
      { number: 2, person: second, firstIndex: 1, lastIndex: 1, ...times },
      { number: 3, person: second, firstIndex: 3, lastIndex: 3, ...times },
    ]);
  });

  it("a member without the current notice cannot read names, even with a valid page head", async () => {
    const missing = await withAuthors(`dokument-nepostojeci-${suffix}`, leaving.token);
    const whole = (await withAuthors(documentId, holder.token)).body as Page;
    for (const page of [{ from: 0 }, { from: 2, head: whole.head }]) {
      const withheld = await withAuthors(documentId, leaving.token, page);
      expect(withheld.status).toBe(404);
      expect(withheld.text).toBe(missing.text);
    }
    await createWithActor(app)(leaving.token, (tx) =>
      tx.query("SELECT institution.acknowledge_notice($1, 1, 4)", [assignment]),
    );
    const opening = await post(
      "/api/v1/evidence/open",
      { assignmentId: assignment, start: true, maxWorkSchemaVersion: 4 },
      leaving.token,
    );
    expect(opening.status).toBe(200);
    expect((opening.body as Opened).documentId).toBe(documentId);
    expect((await withAuthors(documentId, leaving.token)).status).toBe(200);
  });

  it("the teacher cannot read an unsubmitted replay even with a valid page head", async () => {
    const owner = await withAuthors(documentId, holder.token);
    expect(owner.status).toBe(200);
    expect(owner.body.segments).toEqual(written);
    const missingId = `dokument-nepostojeci-${suffix}`;
    const missing = await withAuthors(missingId, teacher.token);
    expect(missing.status).toBe(404);
    for (const page of [{ from: 0 }, { from: 2, head: owner.body.head }]) {
      const reads = storageReads;
      const hidden = await withAuthors(documentId, teacher.token, page);
      expect(hidden.status).toBe(404);
      expect(hidden.text).toBe(missing.text);
      expect(storageReads).toBe(reads);
    }
    const reads = storageReads;
    const plain = await replay(documentId, teacher.token);
    expect(plain.status).toBe(404);
    expect(plain.text).toBe((await replay(missingId, teacher.token)).text);
    expect(storageReads).toBe(reads);
    expect(await openings(teacher)).toEqual([]);
  });

  it("former team members lose access to both draft replays while the holder keeps the authors", async () => {
    const before = await withAuthors(documentId, holder.token);
    expect(before.status).toBe(200);
    const teamAction = (one: Person, action: "leave" | "join") =>
      createWithActor(app)(one.token, (tx) =>
        tx.query("SELECT app.team_action($1, $2, $3)", [
          assignment,
          action,
          action === "join" ? mainTeamId : null,
        ]),
      );
    for (const one of [leaving, member]) await teamAction(one, "leave");
    try {
      for (const one of [leaving, member]) {
        const answer = await withAuthors(documentId, one.token);
        expect(answer.status).toBe(404);
        expect(
          (await withAuthors(documentId, one.token, { from: 2, head: before.body.head })).status,
        ).toBe(404);
        expect((await replay(documentId, one.token)).status).toBe(404);
      }
      const after = await withAuthors(documentId, holder.token);
      expect(after.status).toBe(200);
      expect(after.text).toBe(before.text);
    } finally {
      // Restore the team for the submitted-replay assertions. A submitted team cannot leave.
      for (const one of [member, leaving]) await teamAction(one, "join");
    }
  });

  it("publishes the shared record on the holder's first signed submission", async () => {
    const before = await withAuthors(documentId, holder.token);
    expect(before.status).toBe(200);
    const submitted = await post(
      "/api/v1/submission",
      { documentId, revision: written.length },
      holder.token,
    );
    expect(submitted.status, submitted.text).toBe(200);
    expect(submitted.body).toMatchObject({
      status: "submitted",
      receipt: { signature: expect.any(Object) },
    });
    const after = await withAuthors(documentId, teacher.token);
    expect(after.status, after.text).toBe(200);
    expect(after.text).toBe(before.text);
  });

  it("a partial transaction never changes the attribution visible to another session", async () => {
    const before = await withAuthors(documentId, teacher.token);
    expect(before.status).toBe(200);
    const writer = await admin.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SET LOCAL session_replication_role = replica");
      const removed = await writer.query(
        "DELETE FROM evidence.segment_author WHERE document_id=$1 AND institution_id=$2 AND revision=1",
        [documentId, faculty],
      );
      expect(removed.rowCount).toBe(1);
      expect((await withAuthors(documentId, member.token)).text).toBe(before.text);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
    expect((await withAuthors(documentId, teacher.token)).text).toBe(before.text);
  });

  it("every member and the teacher read the same bytes", async () => {
    const first = await withAuthors(documentId, holder.token);
    expect(first.status).toBe(200);
    for (const one of [member, leaving, teacher])
      expect((await withAuthors(documentId, one.token)).text).toBe(first.text);
  });

  it("a page from the middle names the same persons and sessions", async () => {
    const whole = (await withAuthors(documentId, member.token)).body as Page;
    const later = await withAuthors(documentId, member.token, {
      from: 2,
      head: whole.head,
    });
    expect(later.status, later.text).toBe(200);
    const page = later.body as Page;
    expect(page.segments).toEqual(written.slice(2));
    expect(page.authors).toEqual(whole.authors.slice(2));
    expect(page.persons).toEqual(whole.persons);
    expect(page.head).toEqual(whole.head);
  });

  it("the two routes return the same record, with authors or with arrivals", async () => {
    const plain = (await replay(documentId, member.token)).body;
    const page = without(
      ["authors", "persons", "notice"],
      (await withAuthors(documentId, member.token)).body,
    );
    const { sessions: plainSessions, replayFormat: plainFormat, arrivals, ...rest } = plain;
    const minute = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
    expect(arrivals).toEqual(
      Object.fromEntries(
        written.map((segment) => [
          sha256(segment),
          { receivedAt: minute, late: expect.any(Boolean) },
        ]),
      ),
    );
    expect(page).not.toHaveProperty("arrivals");
    const { sessions, replayFormat, ...same } = page;
    expect(same).toEqual(rest);
    expect(replayFormat).not.toBe(plainFormat);
    // The replay without authors keeps its answer: one label is one session there.
    expect(plainSessions).toHaveLength(2);
    expect(sessions).toHaveLength(3);
    expect(JSON.stringify(plain)).not.toContain(nameOf(holder));
  });

  it("no identifier of a person is in the answer", async () => {
    const { status, text } = await withAuthors(documentId, teacher.token);
    expect(status, text).toBe(200);
    for (const one of [teacher, ...students]) expect(text).not.toContain(one.id);
    expect(text).not.toContain("replay-authors.example");
    expect(text).not.toContain("issuer.example");
  });

  it("who may not open the record gets the answer of a missing one, and storage is not read", async () => {
    const missing = await withAuthors(`dokument-nepostojeci-${suffix}`, member.token);
    expect(missing.status).toBe(404);
    const reads = storageReads;
    for (const one of [classmate, otherTeam[0]!, elsewhere]) {
      const answer = await withAuthors(documentId, one.token);
      expect(answer.status).toBe(404);
      expect(answer.text).toBe(missing.text);
      expect((await replay(documentId, one.token)).status).toBe(404);
    }
    expect(storageReads).toBe(reads);
  });

  it("without a session the answer is 401, from another origin 403, and storage is not read", async () => {
    const reads = storageReads;
    expect((await withAuthors(documentId, null)).status).toBe(401);
    const unknown = randomBytes(32).toString("base64url");
    expect((await withAuthors(documentId, unknown)).status).toBe(401);
    const foreign = await post(
      AUTHORS,
      { documentId, from: 0 },
      member.token,
      "https://drugdje.example.invalid",
    );
    expect(foreign.status).toBe(403);
    expect(storageReads).toBe(reads);
  });

  it("a teacher's opening is logged once, as the opening of the replay", async () => {
    expect((await withAuthors(documentId, teacher.token)).status).toBe(200);
    expect((await replay(documentId, teacher.token)).status).toBe(200);
    const logged = await openings(teacher);
    // The log keeps one entry per interval, so only the edge of one can add a second.
    expect(logged.length).toBeGreaterThan(0);
    for (const entry of logged)
      expect(entry).toMatchObject({ surface: "replay", reader_role: "teacher" });
    expect(new Set(logged.map((entry) => entry.opened_at)).size).toBe(logged.length);
  });

  it("while names are hidden the teacher reads neither replay, and after the reveal both", async () => {
    const whole = await withAuthors(documentId, member.token);
    const missing = await withAuthors(`dokument-nepostojeci-${suffix}`, teacher.token);
    await admin.query(
      `INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
       VALUES ($1, $2, 'enabled', $3)`,
      [faculty, assignment, teacher.id],
    );
    const later = await withAuthors(documentId, teacher.token, {
      from: 2,
      head: (whole.body as Page).head,
    });
    expect(later.status).toBe(404);
    expect(later.text).toBe(missing.text);
    for (const read of [withAuthors, replay]) {
      const hidden = await read(documentId, teacher.token);
      expect(hidden.status).toBe(404);
      expect(hidden.text).toBe(missing.text);
    }
    expect((await withAuthors(documentId, holder.token)).text).toBe(whole.text);
    // A member who does not hold the record gets here whatever the replay without authors gives.
    expect((await withAuthors(documentId, member.token)).status).toBe(
      (await replay(documentId, member.token)).status,
    );
    await createWithActor(app)(teacher.token, async (tx) => {
      await tx.query("SELECT collaboration.publish_assessment($1, 0, '[]', 'Izmišljeno.')", [
        documentId,
      ]);
      await tx.query("SELECT collaboration.put_work_grade($1, '4', NULL, true)", [documentId]);
      await tx.query("SELECT collaboration.reveal_anonymous_grading($1)", [assignment]);
    });
    expect((await withAuthors(documentId, teacher.token)).text).toBe(whole.text);
    expect((await replay(documentId, teacher.token)).status).toBe(200);
  });

  it("an author without a stored name keeps the segments, the label and no name", async () => {
    const kept = await admin.query<{ author: string }>(
      "SELECT author_id AS author FROM evidence.segment_author WHERE document_id = $1 AND revision = 2",
      [documentId],
    );
    expect(kept.rows).toEqual([{ author: member.id }]);
    const before = (await withAuthors(documentId, holder.token)).body as Page;
    const [first, second] = labels(before);
    await admin.query("DELETE FROM identity.person_name WHERE user_id = $1", [member.id]);
    try {
      const answer = await withAuthors(documentId, holder.token);
      expect(answer.status).toBe(200);
      const page = answer.body as Page;
      expect(page.persons).toEqual([
        { person: first, givenName: nameOf(holder), familyName: "Probna" },
        { person: second, givenName: null, familyName: null },
      ]);
      expect({ ...page, persons: null }).toEqual({ ...before, persons: null });
      expect((await replay(documentId, holder.token)).status).toBe(200);
    } finally {
      await admin.query(
        "INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name) VALUES ($1, $2, $3, 'Probna')",
        [member.id, faculty, nameOf(member)],
      );
    }
  });

  it("bytes that are not the stored ones are never handed out", async () => {
    corruptBytes = Buffer.from(written[0]!.replace("segment-", "Segment-"), "utf8");
    try {
      expect((await withAuthors(documentId, member.token)).status).toBe(503);
    } finally {
      corruptBytes = null;
    }
    expect((await withAuthors(documentId, member.token)).status).toBe(200);
  });

  it("signs a non-holder's first click and returns that receipt on retries and in both histories", async () => {
    // Use the other team so the non-holder's click makes its first submission.
    const owner = otherTeam[0]!;
    const clicker = otherTeam[1]!;
    const open = (one: Person) =>
      post(
        "/api/v1/evidence/open",
        { assignmentId: assignment, start: true, maxWorkSchemaVersion: 4 },
        one.token,
      );
    const opened = await open(owner);
    expect(opened.status).toBe(200);
    const teamWork = opened.body as Opened;
    expect((await open(clicker)).body.documentId).toBe(teamWork.documentId);
    expect((await save(0, owner, teamWork)).status).toBe(200);
    const submit = (one: Person) =>
      post("/api/v1/submission", { documentId: teamWork.documentId, revision: 1 }, one.token);
    expect((await submit(classmate)).status).toBe(404);
    const first = await submit(clicker);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      status: "submitted",
      receipt: { signature: expect.any(Object) },
    });
    const read = (one: Person) =>
      createWithActor(app)(one.token, async (tx) => {
        const personal = await tx.query(
          "SELECT id FROM evidence.submission WHERE assignment_id = $1",
          [assignment],
        );
        const history = await tx.query(
          `SELECT h.payload_digest_sha256 AS "payloadDigestSha256", h.signature
             FROM app.my_submission_history($1) h
             JOIN app.my_team_submission_confirmations($1) c ON h.submission_id = c.submission_id
            WHERE h.kind = 'submission'`,
          [assignment],
        );
        return { personal: personal.rows.length, history: history.rows };
      });
    const current = await read(clicker);
    expect(current.personal).toBe(0);
    expect(current.history).toHaveLength(1);
    expect(first.body.receipt).toMatchObject(current.history[0]!);
    expect(await read(owner)).toEqual({ personal: 1, history: current.history });
    expect((await submit(clicker)).body.receipt).toEqual(first.body.receipt);
    expect((await submit(owner)).body.receipt).toEqual(first.body.receipt);
    expect(await read(clicker)).toEqual(current);
    expect(first.text).not.toContain(nameOf(owner));
    expect(first.text).not.toContain(clicker.token);
  });
});
