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
  totpAuth,
} from "../../server/database/index.ts";
import {
  canonicalizeJcs,
  type EvidenceEventV5,
  type JcsJsonValue,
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
  createProcessSummaryDetailsRouteFor,
  createProcessSummaryRouteFor,
  createSubmissionRouteFor,
  createTeacherPrivateNotesRoutesFor,
  createTeacherSubmittedVersionRoutesFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

// R-104: the student and the teacher see the same replay of the five golden
// works (server/evidence/fixtures/golden-works.json; the finished text itself
// is checked by server/evidence/golden-works.test.ts). Each work is written
// through the real routes over real PostgreSQL with RLS and a ductus_app
// login. Drafts are only read by the owner. After submission, both roles see
// the same events, order, times, sources and finished text through every route
// that shows how the work was written (PRODUCT §5 rule 5). The team work is committed
// by its one owner; its sessions stay as recorded. Every person, token and
// key is random; the login exists only while this file runs.

/**
 * Everything that may differ between the two roles, in this one place. A new
 * difference fails the test until the owner decides on it and it is added here.
 */
const INTENDED_DIFFERENCES = {
  /** Paths of the answers of `viewsOf` that may differ: none. */
  answers: [] as string[],
  /** The teacher's reading is recorded (PRODUCT §5 rule 17); the owner's own is not. */
  accessLog: { student: [] as string[], teacher: ["process_summary", "replay"] },
  /** The teacher's private notes have a route of their own, a 404 for the student. */
  privateNotes: { student: 404, teacher: 200 },
};
/** Headers of one request, not of a role. */
const PER_REQUEST_HEADERS = ["date", "x-request-id"];

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_golden_equal_view_app";
const ORIGIN = "https://ductura.example.invalid";
const ROOT = join(import.meta.dirname, "../..");
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

type Segment = Record<string, unknown> & { events: EvidenceEventV5[] };
type GoldenWork = {
  id: string;
  paragraphs: string[];
  startDocument: string;
  segments: string[];
};
const { works } = JSON.parse(
  readFileSync(join(ROOT, "server/evidence/fixtures/golden-works.json"), "utf8"),
) as { works: GoldenWork[] };

/** The owner, the teacher of the course, a fellow student and a teacher of no tie to the course. */
const PEOPLE = ["student", "teacher", "fellow", "stranger"] as const;
type Person = (typeof PEOPLE)[number];
const user = Object.fromEntries(PEOPLE.map((p) => [p, randomUUID()])) as Record<Person, string>;
const token = Object.fromEntries(
  PEOPLE.map((p) => [p, randomBytes(32).toString("base64url")]),
) as Record<Person, string>;
const id = { a: randomUUID(), admin: randomUUID(), course: randomUUID(), domain: randomUUID() };
const assignments = new Map(works.map((work) => [work.id, randomUUID()]));

// The seed lives outside the repository, as the signer demands.
const seedDir = mkdtempSync(join(tmpdir(), "golden-view-"));
const SEED = join(seedDir, "seed");
writeFileSync(SEED, randomBytes(32), { mode: 0o600 });
const signer = new PersistentDevelopmentEd25519SigningKeyProvider(
  { NODE_ENV: "test", [DEV_SIGNING_KEY_FILE]: SEED },
  ROOT,
);
const payloads = new InMemoryEvidencePayloadStore();
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
let app: pg.Pool;
let server: Running;

async function fixture(client: pg.PoolClient): Promise<void> {
  const q = (text: string, values: unknown[] = []) => client.query(text, values);
  await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    id.a,
    `it-golden-${suffix}`,
  ]);
  await q(
    `INSERT INTO institution.institution_settings
       (institution_id, display_name, enrollment_attempt_limit, enrollment_attempt_window)
     VALUES ($1, 'Izmišljeni fakultet (test)', 5, '15 minutes')`,
    [id.a],
  );
  for (const [name, account] of [["admin", id.admin], ...Object.entries(user)] as const) {
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example.invalid', $3, $4)`,
      [account, id.a, `sub-${name}-${suffix}`, `${name}-${suffix}@fak.invalid`],
    );
  }
  for (const person of PEOPLE) {
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token[person], user[person], id.a],
    );
  }
  await q("SELECT institution.appoint_institution_admin($1, $2)", [id.admin, `Zahtjev ${suffix}`]);
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     SELECT $1::uuid, unnest($2::uuid[]), 'teacher', $3::uuid, now()`,
    [id.a, [user.teacher, user.stranger], id.admin],
  );
  await q(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmišljeni kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [id.course, id.a, user.teacher],
  );
  const students = [user.student, user.fellow];
  await q(
    `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'teacher'
     UNION ALL SELECT $1::uuid, $2::uuid, unnest($4::uuid[]), 'student'`,
    [id.course, id.a, user.teacher, students],
  );
  await q(
    `INSERT INTO identity.student_affiliation (user_id, institution_id)
     SELECT unnest($1::uuid[]), $2::uuid`,
    [students, id.a],
  );
  for (const assignment of assignments.values()) {
    await q(
      `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4)`,
      [assignment, id.course, id.a, user.teacher],
    );
    await q(
      `INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
         opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmišljeni zadatak (test)', 'Upute za izmišljeni zadatak.', 'essay', now(),
         now() + interval '30 days', 'partially_allowed', '{proofreading}', 'basic', true, $2)`,
      [assignment, user.teacher],
    );
    await q(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       SELECT $1::uuid, 1, unnest($2::uuid[]), $3::uuid`,
      [assignment, students, id.a],
    );
  }
  await q(
    "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
    [id.domain, id.a],
  );
  const key = await signer.publicVerificationKey();
  if (!key.ok) throw new Error("development key");
  await q(
    `INSERT INTO evidence.signing_key
       (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
     VALUES ($1, $2, $3, $4, 'receipt', 'Ed25519', $5, date_trunc('minute', now()) - interval '1 day')`,
    [key.value.keyId, key.value.keyVersion, id.domain, id.a, key.value.keyBase64Url],
  );
}

beforeAll(async () => {
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [APP_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await fixture(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
    // The TOTP port is lazy and these routes never call it.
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
      createProcessSummaryRouteFor(main, { payloads }, {}),
      createProcessSummaryDetailsRouteFor(main, { payloads }, {}),
      ...createTeacherSubmittedVersionRoutesFor(main),
      ...createTeacherPrivateNotesRoutesFor(main),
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

type Answer = {
  status: number;
  headers: Record<string, unknown>;
  text: string;
  body: Record<string, unknown>;
};
function call(method: string, path: string, who: Person, body?: unknown): Promise<Answer> {
  const text = body === undefined ? "" : JSON.stringify(body);
  const sent = {
    "content-type": "application/json",
    "ductus-protocol": "1",
    "content-length": String(Buffer.byteLength(text)),
  };
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        method,
        path,
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          cookie: `__Host-ductus_session=${token[who]}`,
          ...(body === undefined ? {} : sent),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const read = Buffer.concat(chunks).toString("utf8");
          const headers = Object.fromEntries(
            Object.entries(res.headers).filter(([name]) => !PER_REQUEST_HEADERS.includes(name)),
          );
          const parsed = JSON.parse(read) as Record<string, unknown>;
          resolve({ status: res.statusCode ?? 0, headers, text: read, body: parsed });
        });
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}
async function ok(answer: Promise<Answer>): Promise<Record<string, unknown>> {
  const { status, text, body } = await answer;
  expect(status, text).toBe(200);
  return body;
}

type Written = { documentId: string; revision: number; segments: string[]; finished: string };

/**
 * The golden work written by the student: its events exactly as recorded, in
 * segments bound to the work the server opened (its id and the hash chain).
 */
async function write(golden: GoldenWork): Promise<Written> {
  const opened = await ok(
    call("POST", "/api/v1/evidence/open", "student", {
      assignmentId: assignments.get(golden.id),
      start: true,
      maxWorkSchemaVersion: 4,
    }),
  );
  const start = Buffer.from(opened.document as string, "base64").toString("utf8");
  expect(start).toBe(golden.startDocument);
  const documentId = opened.documentId as string;
  const replayer = createEditStepsV4Replayer();
  let state = replayer.load(JSON.parse(start) as JcsJsonValue);
  const written: Written = { documentId, revision: 0, segments: [], finished: start };
  for (const [index, text] of golden.segments.entries()) {
    const recorded = JSON.parse(text) as Segment;
    for (const event of recorded.events) state = replayer.apply(state, event as never);
    written.finished = canonicalizeJcs(replayer.toCanonical(state));
    const previous = written.segments.at(-1);
    const segment = canonicalizeJcs({
      ...recorded,
      documentId,
      evidenceProfileId: opened.evidenceProfileId,
      predecessorSegmentHash: previous === undefined ? null : sha256(previous),
    } as unknown as JcsJsonValue);
    const committed = await ok(
      call("POST", "/api/v1/evidence/commit", "student", {
        documentId,
        clientTransactionId: `tx-${suffix}-${golden.id}-${index + 1}`,
        baseRevision: written.revision,
        segments: [base64(segment)],
        document: base64(written.finished),
      }),
    );
    written.revision = committed.revision as number;
    written.segments.push(segment);
  }
  return written;
}

/** Every answer that shows how the work was written, as `who` gets it. */
async function viewsOf(work: Written, who: Person) {
  const { documentId, segments } = work;
  const head = { segmentHash: sha256(segments.at(-1)!), segmentCount: segments.length };
  const read = (path: string, body: object) => call("POST", `/api/v1/${path}`, who, body);
  return {
    replay: await read("evidence/replay", { documentId, from: 0 }),
    laterPage: await read("evidence/replay", { documentId, from: 1, head }),
    summary: await read("process-summary", { documentId }),
    details: await read("process-summary/details", { documentId }),
  };
}
type Views = Awaited<ReturnType<typeof viewsOf>>;

/** The paths at which two values differ; a segment is read as the JSON it holds. */
function differences(left: unknown, right: unknown, path = ""): string[] {
  if (left === right) return [];
  if (typeof left === "string" && typeof right === "string") {
    if (!left.startsWith("{") || !right.startsWith("{")) return [path];
    const inner = differences(JSON.parse(left), JSON.parse(right), path);
    // The same values in other bytes are a difference too.
    return inner.length > 0 ? inner : [path];
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return [path];
  }
  const [a, b] = [left, right] as Record<string, unknown>[];
  return [...new Set([...Object.keys(a!), ...Object.keys(b!)])].flatMap((key) =>
    differences(a![key], b![key], path === "" ? key : `${path}.${key}`),
  );
}

/** What a reader of the replay is shown: the events with their order, times and sources. */
const eventsOf = (segments: readonly string[]) =>
  segments.flatMap((text) => {
    const { events, observedStartedAt, observedEndedAt, sessionId } = JSON.parse(text) as Segment;
    return events.map((event) => ({ ...event, observedStartedAt, observedEndedAt, sessionId }));
  });
/** The finished text rebuilt only from what the answer holds. */
function finishedOf(page: Record<string, unknown>): string {
  const replayer = createEditStepsV4Replayer();
  let state = replayer.load(JSON.parse(page.startDocument as string) as JcsJsonValue);
  for (const event of eventsOf(page.segments as string[])) {
    state = replayer.apply(state, event as never);
  }
  return canonicalizeJcs(replayer.toCanonical(state));
}
const paragraphsOf = (canonical: string) =>
  (JSON.parse(canonical) as { nodes: { type: string; children?: { text?: string }[] }[] }).nodes
    .filter((node) => node.type === "paragraph")
    .map((node) => (node.children ?? []).map((child) => child.text ?? "").join(""));

const NOTE = `Izmišljena privatna bilješka ${suffix}`;

describe.each(works)("the golden work $id for the student and the teacher", (golden) => {
  let work: Written;
  const notesPath = () => `/api/v1/teacher/works/${work.documentId}/private-notes`;

  beforeAll(async () => {
    work = await write(golden);
    const [first] = (JSON.parse(work.finished) as { nodes: { id: string }[] }).nodes;
    await ok(call("PUT", notesPath(), "teacher", { paragraphId: first!.id, text: NOTE }));
  });

  function expectGoldenViews(views: Views) {
    for (const [name, answer] of Object.entries(views)) {
      expect(answer.status, `${name}: ${answer.text}`).toBe(200);
      expect(answer.text).not.toContain(NOTE);
    }
    // Check the golden work itself so a matching owner and teacher response cannot both be wrong.
    expect(eventsOf(views.replay.body.segments as string[])).toEqual(eventsOf(golden.segments));
    expect(finishedOf(views.replay.body)).toBe(work.finished);
  }

  it("shows the current events, order, times, sources and text only to the owner before submission", async () => {
    expect(paragraphsOf(work.finished)).toEqual(golden.paragraphs);
    expectGoldenViews(await viewsOf(work, "student"));
    const teacher = await viewsOf(work, "teacher");
    const missing = await viewsOf(
      { ...work, documentId: `dokument-nepostojeci-${suffix}` },
      "teacher",
    );
    for (const name of Object.keys(teacher) as (keyof Views)[]) {
      const answer = teacher[name];
      expect(answer.status, `${name}: ${answer.text}`).toBe(404);
      expect(missing[name].status).toBe(404);
      expect(
        differences(answer.body, missing[name].body).filter((path) => path !== "requestId"),
      ).toEqual([]);
    }
  });

  it("shows both the same after submission, ending at the submitted text", async () => {
    const { documentId, revision } = work;
    await ok(call("POST", "/api/v1/submission", "student", { documentId, revision }));
    const submitted = await ok(
      call("GET", `/api/v1/teacher/works/${documentId}/submitted-versions/${revision}`, "teacher"),
    );
    expect(submitted.document).toBe(work.finished);
    const student = await viewsOf(work, "student");
    const teacher = await viewsOf(work, "teacher");
    expectGoldenViews(student);
    expectGoldenViews(teacher);
    expect(differences(student, teacher)).toEqual(INTENDED_DIFFERENCES.answers);
  });

  it("differs between the roles only where it is meant to", async () => {
    const { rows } = await admin.query<{ reader: string; surface: string }>(
      `SELECT DISTINCT reader_id AS reader, surface FROM audit.access_log
        WHERE document_id = $1 AND institution_id = $2 AND surface IN ('replay', 'process_summary')
        ORDER BY surface`,
      [work.documentId, id.a],
    );
    for (const role of ["student", "teacher"] as const) {
      const read = rows.filter((row) => row.reader === user[role]).map((row) => row.surface);
      expect(read).toEqual(INTENDED_DIFFERENCES.accessLog[role]);
      const notes = await call("GET", notesPath(), role);
      expect(notes.status).toBe(INTENDED_DIFFERENCES.privateNotes[role]);
      expect(notes.text.includes(NOTE)).toBe(role === "teacher");
    }
  });

  it.each(["fellow", "stranger"] as const)("shows nothing to the %s", async (who) => {
    for (const answer of Object.values(await viewsOf(work, who))) {
      expect(answer.status).toBe(404);
      expect(Object.keys(answer.body)).not.toContain("segments");
    }
  });
});

describe("a view of one role that is changed on purpose", () => {
  type Page = { segments: string[]; arrivals: Record<string, unknown> };
  const segmentChange = (change: (segment: Segment) => void) => (page: Page) => {
    const segment = JSON.parse(page.segments[0]!) as Segment;
    change(segment);
    page.segments[0] = canonicalizeJcs(segment as unknown as JcsJsonValue);
  };
  const at = "replay.body.segments";
  it.each<[string, (page: Page) => void, string]>([
    ["a missing event", segmentChange((s) => void s.events.pop()), `${at}.0.events.1`],
    ["another order", segmentChange((s) => void s.events.reverse()), `${at}.0.events.0.sequence`],
    [
      "another time",
      segmentChange((s) => void (s.observedEndedAt = "2026-12-09T10:01:00.000Z")),
      `${at}.0.observedEndedAt`,
    ],
    [
      "another source",
      segmentChange((s) => void Object.assign(s.events[0]!, { source: "paste" })),
      `${at}.0.events.0.source`,
    ],
    ["another order of keys", (p) => void (p.segments[0] = '{"b":2,"a":1}'), `${at}.0`],
    ["a missing segment", (p) => void p.segments.pop(), `${at}.1`],
    ["one more field", (p) => void Object.assign(p, { note: "" }), "replay.body.note"],
  ])("is named by its path: %s", (_, change, path) => {
    const event = (sequence: number) => ({ sequence, source: "editor", steps: [] });
    const segment = '{"a":1,"b":2}';
    const observedEndedAt = "2026-12-09T10:00:00.000Z";
    const first = canonicalizeJcs({ events: [event(1), event(2)], observedEndedAt });
    const page = (): Page => ({
      segments: path === `${at}.0` ? [segment] : [first, segment],
      arrivals: {},
    });
    const views = (body: Page) => ({ replay: { status: 200, body } }) as unknown as Views;
    const changed = page();
    change(changed);
    expect(differences(views(page()), views(page()))).toEqual([]);
    expect(differences(views(page()), views(changed))).toContain(path);
  });
});
