import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterEach, afterAll, beforeAll, describe, expect, it } from "vitest";

import { testSigner } from "../../test-support/pending-receipt/index.ts";
import {
  createActorReader,
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createWithActor,
  createWorkOpener,
} from "../../server/database/index.ts";
import { createEvidenceService } from "../../server/evidence/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../../server/external/storage/index.ts";
import {
  createDatabases,
  createEvidenceCommitRoute,
  createEvidenceOpenRoute,
  createLayers,
  startServer,
} from "../../server/http/index.ts";

import { createWorkTeamRoutesFor } from "../../server/http/work-team/index.ts";

// IP-7: a save of a team's document shares the assignment's team lock; a change
// of membership, a start and a submission take it alone. pgTAP
// (505-team-writing-shared-lock.sql) runs in one transaction and cannot hold two
// open, so here real connections race through the real routes. A save is held
// inside its transaction by the signer, or between its two transactions by the
// payload store. The submission goes through its RPC as the web role calls it.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
if (!LOCAL_HOSTS.includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The team writing race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_team_writing_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const appUrl = new URL(SAFE_ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const app = new pg.Pool({ connectionString: appUrl.href, max: 12, application_name: login });
const withActor = createWithActor(app);
const ORIGIN = "https://ductura.example.invalid";
const KEY_ID = `kljuc-izmisljeni-${suffix}`;
const domain = randomUUID();
const faculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const otherAssignment = randomUUID();
type Person = { id: string; token: string };
const person = (): Person => ({
  id: randomUUID(),
  token: randomBytes(32).toString("base64url"),
});
const teacher = person();

const ENCODER = new TextEncoder();
const replayer = createEditStepsV4Replayer();

// The v4 revision 0 as the contract writes it (document-schema-v4); `http` does not import `domain`.
const REVISION_ZERO_V4 = {
  nodes: [{ children: [], id: "00000000-0000-4000-8000-000000000000", type: "paragraph" }],
  schemaVersion: 4,
  sources: [],
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** RFC 8785 for what this test writes: strings, small integers, arrays and objects. */
function jcs(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${jcs(value[key]!)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type State = { canonical: Json; hash: string };
type Event = Record<string, unknown>;

/** One segment of one event of `session`: `text` inserted at the start of the paragraph. */
function segmentOf(edit: {
  documentId: string;
  evidenceProfileId: string;
  session: string;
  id: string;
  sequence: number;
  before: State;
  predecessor: string | null;
  text: string;
}) {
  const event: Event = {
    sequence: edit.sequence,
    source: "editor",
    steps: [
      {
        stepType: "replace",
        from: 1,
        to: 1,
        slice: { content: [{ type: "text", text: edit.text }] },
      },
    ],
    touchedNodeIds: [(edit.before.canonical as { nodes: { id: string }[] }).nodes[0]!.id],
    beforeDocumentHash: edit.before.hash,
    afterDocumentHash: "",
  };
  const after = replayer.toCanonical(
    replayer.apply(replayer.load(edit.before.canonical as never), event as never),
  );
  const snapshot = jcs(after as Json);
  const hash = sha256(snapshot);
  event["afterDocumentHash"] = hash;
  const segment = jcs({
    // A plain editor segment is v3; v4 is only for its own features (an AI transfer, an import).
    evidenceSchema: "ductus-evidence-segment-v3",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: edit.documentId,
    sessionId: edit.session,
    segmentId: edit.id,
    sequenceFrom: edit.sequence,
    sequenceTo: edit.sequence,
    observedStartedAt: "2026-12-10T09:00:00.000Z",
    observedEndedAt: "2026-12-10T09:00:00.000Z",
    initialDocumentHash: edit.before.hash,
    finalDocumentHash: hash,
    predecessorSegmentHash: edit.predecessor,
    events: [event as Json],
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: edit.evidenceProfileId,
  });
  return {
    text: segment,
    segment: Buffer.from(ENCODER.encode(segment)).toString("base64"),
    segmentHash: sha256(segment),
    document: Buffer.from(ENCODER.encode(snapshot)).toString("base64"),
    after: { canonical: after as Json, hash } satisfies State,
  };
}

/** What a test still holds: a failed test lets go of it, so that the next one starts free. */
const letGo: (() => void)[] = [];
afterEach(() => {
  for (const release of letGo.splice(0)) release();
  signatureMs = 0;
});

/** A place where the next call stops until it is released, or fails. */
function stopPoint() {
  let next: { reached: () => void; released: Promise<void> } | null = null;
  return {
    async pass() {
      const held = next;
      next = null;
      held?.reached();
      await held?.released;
    },
    hold() {
      let reached!: () => void;
      const arrived = new Promise<void>((resolve) => (reached = resolve));
      let release!: () => void;
      let fail!: (error: Error) => void;
      const released = new Promise<void>((resolve, reject) => {
        release = resolve;
        fail = reject;
      });
      released.catch(() => undefined);
      next = { reached, released };
      letGo.push(() => {
        next = null;
        release();
      });
      return { arrived, release, fail };
    },
  };
}
const signing = stopPoint();
const storing = stopPoint();
/** How long every signature takes; a test that slows the signer down sets it back. */
let signatureMs = 0;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const signer = testSigner(KEY_ID, async (_, honest) => {
  await signing.pass();
  if (signatureMs > 0) await pause(signatureMs);
  return honest();
});
class HeldPayloadStore extends InMemoryEvidencePayloadStore {
  override async putImmutable(
    input: Parameters<InMemoryEvidencePayloadStore["putImmutable"]>[0],
  ): ReturnType<InMemoryEvidencePayloadStore["putImmutable"]> {
    await storing.pass();
    return super.putImmutable(input);
  }
}

let running: Awaited<ReturnType<typeof startServer>>;
async function post(who: Person, path: string, body: unknown) {
  const answer = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, {
    method: "POST",
    headers: {
      cookie: `__Host-ductus_session=${who.token}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "ductus-protocol": "1",
    },
    body: JSON.stringify(body),
  });
  const text = await answer.text();
  return {
    status: answer.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** Waits until `count` calls that match `pattern` wait on another transaction. */
async function waitForBlocked(pattern: string, count = 1, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await admin.query<{ blocked: number }>(
      `SELECT count(*)::int AS blocked FROM pg_stat_activity a
        WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
          AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0`,
      [login, `%${pattern}%`],
    );
    if (rows[0]!.blocked >= count) return;
    await pause(20);
  }
  throw new Error(`No ${pattern} call reached PostgreSQL and waited on the open transaction.`);
}
/** Waits until the exclusive lock on the table of the packages stands in the queue. */
async function waitForTableLock() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { rows } = await admin.query(
      `SELECT 1 FROM pg_locks WHERE relation = 'evidence.package'::regclass
          AND mode = 'AccessExclusiveLock' AND NOT granted`,
    );
    if (rows.length > 0) return;
    await pause(20);
  }
  throw new Error("The lock on the table did not reach the queue.");
}
const SAVE = "evidence_commit"; // the read before the save, app.evidence_commit_context
const STORE = "commit_evidence_segment";
const MEMBER = "teacher_team_member";

type Edit = ReturnType<typeof segmentOf>;
type Team = Awaited<ReturnType<typeof createTeam>>;

/** A new student who may work on the assignment and is in no team yet. */
async function createStudent(inAssignment = assignment) {
  const student = person();
  await addPerson(student, "student");
  await admin.query(
    "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, $2)",
    [student.id, faculty],
  );
  await admin.query(
    `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
     VALUES ($1, 1, $2, $3)`,
    [inAssignment, student.id, faculty],
  );
  return student;
}

/** A new team whose first member opened the shared document. */
async function createTeam(size = 3, inAssignment = assignment, open = true) {
  const id = randomUUID();
  const members = [] as unknown as [Person, Person, ...Person[]];
  while (members.length < size) members.push(await createStudent(inAssignment));
  await admin.query(
    "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
    [id, faculty, inAssignment, teacher.id],
  );
  for (const member of members)
    await admin.query(
      `INSERT INTO institution.work_team_member_event
         (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
       VALUES ($1, $2, $3, $4, 'join', $4, 'student')`,
      [faculty, inAssignment, id, member.id],
    );
  const team = {
    id,
    assignment: inAssignment,
    members,
    documentId: "",
    evidenceProfileId: "",
    revision: 0,
    state: { canonical: REVISION_ZERO_V4, hash: "" } as State,
    predecessor: null as string | null,
  };
  if (open) {
    const opened = await openWork(members[0], inAssignment);
    expect(opened.status).toBe(200);
    team.documentId = opened.body["documentId"] as string;
    team.evidenceProfileId = opened.body["evidenceProfileId"] as string;
    team.state.hash = opened.body["documentHash"] as string;
  }
  return team;
}
const openWork = (who: Person, inAssignment: string) =>
  post(who, "/evidence/open", { assignmentId: inAssignment, start: true });

const editOf = (team: Team, text: string): Edit =>
  segmentOf({
    documentId: team.documentId,
    evidenceProfileId: team.evidenceProfileId,
    session: `sesija-${randomUUID()}`,
    id: randomUUID(),
    sequence: team.revision + 1,
    before: team.state,
    predecessor: team.predecessor,
    text,
  });
/** One save on the team's present revision; an accepted one moves the team. */
async function save(
  team: Team,
  who: Person,
  edit = editOf(team, "Izmišljena rečenica. "),
  clientTransactionId: string = randomUUID(),
) {
  const revision = team.revision;
  const answer = await post(who, "/evidence/commit", {
    documentId: team.documentId,
    clientTransactionId,
    baseRevision: revision,
    segments: [edit.segment],
    document: edit.document,
  });
  if (answer.status === 200) {
    team.revision = revision + 1;
    team.state = edit.after;
    team.predecessor = edit.segmentHash;
  }
  return answer;
}
const COMMITTED = (revision: number) => ({
  status: 200,
  body: { status: "committed", revision },
});
const member = (team: Team, who: Person, action: "add" | "remove") =>
  post(teacher, `/teacher/assignments/${team.assignment}/teams/${team.id}/members`, {
    studentId: who.id,
    action,
  });
const requestSubmission = (team: Team, who: Person) =>
  withActor(
    who.token,
    async (tx) =>
      (
        await tx.query<{ outcome: string }>("SELECT outcome FROM app.request_submission($1, $2)", [
          team.documentId,
          team.revision,
        ])
      ).rows[0]!.outcome,
  );
async function timed<T>(call: Promise<T>) {
  const started = performance.now();
  const answer = await call;
  return { answer, ms: performance.now() - started };
}

/** Five other teams write without a pause, each signature 100 ms, while `action` runs. */
async function whileTeamsWrite<T>(action: () => Promise<T>) {
  const teams = await Promise.all(Array.from({ length: 5 }, () => createTeam(2)));
  signatureMs = 100;
  const saves: number[] = [];
  let writing = true;
  const writers = Promise.all(
    teams.map(async (team) => {
      while (writing) {
        const { answer, ms } = await timed(save(team, team.members[0]));
        expect(answer.status).toBe(200);
        saves.push(ms);
      }
    }),
  );
  await pause(300);
  const done = await action().finally(() => (writing = false));
  await writers;
  return { done, saves };
}

/** The stored state, read past every route. */
const stored = async (team: Team) =>
  (
    await admin.query<{ revision: number; segments: number }>(
      `SELECT d.current_revision::int AS revision,
              (SELECT count(*)::int FROM evidence.segment s WHERE s.document_id = d.id) AS segments
         FROM evidence.document d WHERE d.id = $1`,
      [team.documentId],
    )
  ).rows[0];

/** Runs `call` as `who` and keeps its transaction open until released. */
async function openTransaction(who: Person, sql: string, values: unknown[], inActor = withActor) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  letGo.push(release);
  let ran!: () => void;
  const answered = new Promise<void>((resolve) => (ran = resolve));
  const done = inActor(who.token, async (tx) => {
    const { rows } = await tx.query<Record<string, unknown>>(sql, values);
    ran();
    await gate;
    return rows[0];
  });
  await Promise.race([answered, done]);
  return { release, done };
}

async function addPerson(who: Person, role: "teacher" | "student") {
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    [who.id, faculty, who.id, `${who.id}@team-writing.example`],
  );
  await admin.query(
    "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
    [who.token, who.id, faculty],
  );
  if (role === "student")
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'student')",
      [course, faculty, who.id],
    );
}

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-writing-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet pisanja tima')",
    [faculty],
  );
  await admin.query(
    "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, $2, 'eu-central-1')",
    [domain, faculty],
  );
  await admin.query(
    `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
       purpose, algorithm, key_base64url, valid_from)
     VALUES ($1, '1', $2, $3, 'receipt', 'Ed25519', $4, date_trunc('minute', now()) - interval '1 day')`,
    [KEY_ID, domain, faculty, signer.key().keyBase64Url],
  );
  await addPerson(teacher, "teacher");
  await admin.query(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    [faculty, teacher.id],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij pisanja tima', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    [course, faculty, teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'teacher')",
    [course, faculty, teacher.id],
  );
  for (const id of [assignment, otherAssignment]) {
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
      [id, course, faculty, teacher.id],
    );
    await admin.query(
      `INSERT INTO institution.assignment_team_setting
         (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
       VALUES ($1, $2, true, 2, 6, 'student_choice', 'shared_document', $3)`,
      [faculty, id, teacher.id],
    );
  }
  const actorReader = createActorReader(withActor);
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createEvidenceOpenRoute({ actorReader, workOpener: createWorkOpener(withActor) }),
      createEvidenceCommitRoute({
        actorReader,
        evidence: createEvidenceService({
          committer: createEvidenceCommitter(withActor, signer.provider),
          payloads: new HeldPayloadStore(),
          history: createEvidenceCommitHistory(withActor),
          textReplayerOf: (version) => (version === 4 ? replayer : null),
        }),
      }),
      ...createWorkTeamRoutesFor({ withActor }),
    ],
  });
}, 60_000);

afterAll(async () => {
  await running?.close();
  await app.end();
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
    for (const { name } of tables.rows)
      await cleaner.query(`DELETE FROM ${name} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
  await admin.end();
});

describe("saves of different teams", () => {
  it("a team saves while another team of the assignment is inside its save", async () => {
    const [first, second] = [await createTeam(), await createTeam()];
    const held = signing.hold();
    const slow = save(first, first.members[0]);
    try {
      await held.arrived;
      expect(await save(second, second.members[0])).toMatchObject(COMMITTED(1));
      expect(await save(second, second.members[1])).toMatchObject(COMMITTED(2));
      expect(await stored(first)).toEqual({ revision: 0, segments: 0 });
    } finally {
      held.release();
    }
    expect(await slow).toMatchObject(COMMITTED(1));
  });

  it("a held save of one assignment does not hold a membership change of another", async () => {
    const [here, there] = [await createTeam(), await createTeam(3, otherAssignment)];
    const held = signing.hold();
    const slow = save(here, here.members[0]);
    try {
      await held.arrived;
      expect((await member(there, there.members[2]!, "remove")).status).toBe(200);
    } finally {
      held.release();
    }
    expect(await slow).toMatchObject(COMMITTED(1));
  });
});

it("two members of one team on one base: the second waits, then gets the new state", async () => {
  const team = await createTeam();
  const second = editOf(team, "Druga rečenica. ");
  const held = signing.hold();
  const slow = save(team, team.members[0]);
  let fast!: ReturnType<typeof save>;
  try {
    await held.arrived;
    fast = save(team, team.members[1], second);
    await waitForBlocked(STORE);
  } finally {
    held.release();
  }
  expect(await slow).toMatchObject(COMMITTED(1));
  expect(await fast).toMatchObject({
    status: 409,
    body: { status: "stale_base", currentRevision: 1 },
  });
  expect(await stored(team)).toEqual({ revision: 1, segments: 1 });
});

describe("a save and a change of membership", () => {
  it("the removal waits for the save that already began; the next save is refused", async () => {
    const team = await createTeam();
    const [writer] = team.members;
    const held = signing.hold();
    const saved = save(team, writer);
    let removed!: ReturnType<typeof member>;
    try {
      await held.arrived;
      removed = member(team, writer, "remove");
      await waitForBlocked(MEMBER);
    } finally {
      held.release();
    }
    expect(await saved).toMatchObject(COMMITTED(1));
    expect((await removed).status).toBe(200);
    expect((await save(team, writer)).status).toBe(404);
    expect(await stored(team)).toEqual({ revision: 1, segments: 1 });
  });

  const changes = [
    [
      "is removed",
      (team: Team, who: Person) =>
        openTransaction(teacher, "SELECT app.teacher_team_member($1, $2, $3, 'remove')", [
          team.assignment,
          team.id,
          who.id,
        ]),
    ],
    [
      "leaves",
      (team: Team, who: Person) =>
        openTransaction(who, "SELECT app.team_action($1, 'leave', NULL)", [team.assignment]),
    ],
  ] as const;

  it.each(changes)(
    "a save that begins while the writer %s waits and is refused",
    async (_, change) => {
      const team = await createTeam();
      const writer = team.members[1];
      const open = await change(team, writer);
      let saved!: ReturnType<typeof save>;
      try {
        saved = save(team, writer);
        await waitForBlocked(SAVE);
      } finally {
        open.release();
      }
      await open.done;
      expect((await saved).status).toBe(404);
      expect(await stored(team)).toEqual({ revision: 0, segments: 0 });
    },
  );

  it.each(changes)(
    "a save past its first read, when the writer %s, waits and stores nothing",
    async (_, change) => {
      const team = await createTeam();
      const writer = team.members[1];
      const held = storing.hold();
      const saved = save(team, writer);
      try {
        await held.arrived;
        const open = await change(team, writer);
        try {
          held.release();
          await waitForBlocked(STORE);
        } finally {
          open.release();
        }
        await open.done;
      } finally {
        held.release();
      }
      expect((await saved).status).toBe(404);
      expect(await stored(team)).toEqual({ revision: 0, segments: 0 });
    },
  );

  it("a waiting removal is not overtaken by saves that begin after it", async () => {
    const [team, other] = [await createTeam(), await createTeam()];
    const held = signing.hold();
    const saved = save(team, team.members[0]);
    let removed!: ReturnType<typeof member>;
    let later!: ReturnType<typeof save>;
    try {
      await held.arrived;
      removed = member(team, team.members[2]!, "remove");
      await waitForBlocked(MEMBER);
      later = save(other, other.members[0]);
      await waitForBlocked(SAVE);
    } finally {
      held.release();
    }
    expect(await saved).toMatchObject(COMMITTED(1));
    expect((await removed).status).toBe(200);
    expect(await later).toMatchObject(COMMITTED(1));
  });

  it("a save whose signature fails stores nothing and frees the waiting removal", async () => {
    const team = await createTeam();
    const held = signing.hold();
    const failed = save(team, team.members[0]);
    let removed!: ReturnType<typeof member>;
    try {
      await held.arrived;
      removed = member(team, team.members[2]!, "remove");
      await waitForBlocked(MEMBER);
    } finally {
      held.fail(new Error("izmišljena greška potpisa"));
    }
    expect((await failed).status).toBe(503);
    expect((await removed).status).toBe(200);
    expect(await stored(team)).toEqual({ revision: 0, segments: 0 });
    expect(await save(team, team.members[0])).toMatchObject(COMMITTED(1));
  });
});

describe("a save and a submission", () => {
  it("the submission waits for the save and does not submit an older revision", async () => {
    const team = await createTeam();
    expect(await save(team, team.members[0])).toMatchObject(COMMITTED(1));
    const held = signing.hold();
    const saved = save(team, team.members[0]);
    let requested!: Promise<string>;
    try {
      await held.arrived;
      requested = requestSubmission(team, team.members[1]);
      await waitForBlocked("request_submission");
    } finally {
      held.release();
    }
    expect(await saved).toMatchObject(COMMITTED(2));
    expect(await requested).toBe("stale_revision");
  });

  it("a save that begins during the submission waits and does not enter the submission", async () => {
    const team = await createTeam();
    expect(await save(team, team.members[0])).toMatchObject(COMMITTED(1));
    const open = await openTransaction(
      team.members[1],
      "SELECT outcome FROM app.request_submission($1, $2)",
      [team.documentId, 1],
    );
    let saved!: ReturnType<typeof save>;
    try {
      saved = save(team, team.members[0]);
      await waitForBlocked(SAVE);
    } finally {
      open.release();
    }
    expect(await open.done).toEqual({ outcome: "requested" });
    expect(await saved).toMatchObject(COMMITTED(2));
    const { rows } = await admin.query<{ revision: number }>(
      "SELECT revision::int AS revision FROM evidence.submission_request WHERE document_id = $1",
      [team.documentId],
    );
    expect(rows).toEqual([{ revision: 1 }]);
  });
});

it("two members who start at once, behind another team's save, open one document", async () => {
  const [writing, starting] = [await createTeam(), await createTeam(3, assignment, false)];
  const held = signing.hold();
  const saved = save(writing, writing.members[0]);
  let opened!: ReturnType<typeof openWork>[];
  try {
    await held.arrived;
    opened = starting.members.map((who) => openWork(who, assignment));
    await waitForBlocked("open_student_work", 3);
  } finally {
    held.release();
  }
  expect(await saved).toMatchObject(COMMITTED(1));
  const answers = await Promise.all(opened);
  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
  expect(new Set(answers.map((answer) => answer.body["documentId"])).size).toBe(1);
});

it("many saves of many teams next to membership changes all finish, without a deadlock", async () => {
  const ROUNDS = 25;
  const teams = await Promise.all(Array.from({ length: 4 }, () => createTeam()));
  await Promise.all([
    ...teams.map(async (team) => {
      for (let round = 0; round < ROUNDS; round += 1)
        expect(await save(team, team.members[round % 2]!)).toMatchObject(COMMITTED(round + 1));
    }),
    ...teams.map(async (team) => {
      for (let round = 0; round < ROUNDS; round += 1)
        expect(
          (await member(team, team.members[2]!, round % 2 === 0 ? "remove" : "add")).status,
        ).toBe(200);
    }),
  ]);
  for (const team of teams)
    expect(await stored(team)).toEqual({ revision: ROUNDS, segments: ROUNDS });
}, 60_000);

it("the read before a save is wholly before or wholly after another member's save", async () => {
  const team = await createTeam();
  const transaction = randomUUID();
  const text = editOf(team, "Rečenica prvog člana. ");
  // The first call in a connection opens the table of the packages before it
  // reads anything, so the reader has a connection of its own that has read once.
  const own = new pg.Pool({ connectionString: appUrl.href, max: 1, application_name: login });
  letGo.push(() => void own.end());
  const readBeforeSave = () =>
    openTransaction(
      team.members[1],
      `SELECT outcome, transaction_known, current_revision::int AS revision, document_hash,
              head_segment_hash, last_sequence_to::int AS last
         FROM app.evidence_commit_context($1, $2)`,
      [team.documentId, transaction],
      createWithActor(own),
    );
  const first = await readBeforeSave();
  first.release();
  expect(await first.done).toMatchObject({ outcome: "ok", revision: 0, transaction_known: false });
  const held = signing.hold();
  const saved = save(team, team.members[0], text, transaction);
  let read!: ReturnType<typeof openTransaction>;
  const barrier = await admin.connect();
  try {
    await held.arrived;
    // Between its reads the second member meets this lock, which waits for the save.
    await barrier.query("BEGIN");
    const locked = barrier.query("LOCK TABLE evidence.package IN ACCESS EXCLUSIVE MODE");
    locked.catch(() => undefined);
    await waitForTableLock();
    read = readBeforeSave();
    await waitForBlocked(SAVE);
    held.release();
    expect(await saved).toMatchObject(COMMITTED(1));
    await locked;
  } finally {
    held.release();
    await barrier.query("ROLLBACK");
    barrier.release();
  }
  const open = await read;
  open.release();
  expect(await open.done).toEqual({
    outcome: "ok",
    transaction_known: true,
    revision: 1,
    document_hash: text.after.hash,
    head_segment_hash: text.segmentHash,
    last: 1,
  });
});

// Every wait below ends within the 15 s a request of the web server may take
// (IP-7, #2101 9.3 and 9.4); the measured waits are in docs/nalazi/ip-1-istodobno-pisanje.md.
describe("the wait of a change that takes the lock alone", () => {
  const LIMIT_MS = 15_000;

  it("a removal waits for the saves its team already began, not for more", async () => {
    const team = await createTeam(5);
    const edits = team.members.map((_, n) => editOf(team, `Rečenica člana ${n}. `));
    signatureMs = 1_000;
    const saves = team.members.map((who, n) => save(team, who, edits[n]));
    await waitForBlocked(STORE, 4);
    const removal = await timed(member(team, team.members[4]!, "remove"));
    const answers = await Promise.all(saves);
    expect(removal.answer.status).toBe(200);
    expect(removal.ms).toBeLessThan(LIMIT_MS);
    // One base: one save enters, the others get the new state.
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await stored(team)).toEqual({ revision: 1, segments: 1 });
  }, 60_000);

  it("a removal behind a slow save, and the saves of other teams behind it, all finish", async () => {
    const slow = await createTeam();
    const others = await Promise.all(Array.from({ length: 20 }, () => createTeam(2)));
    signatureMs = 1_000;
    const held = signing.hold();
    const first = save(slow, slow.members[0]);
    await held.arrived;
    signatureMs = 100;
    const removal = timed(member(slow, slow.members[2]!, "remove"));
    await waitForBlocked(MEMBER);
    const behind = others.map((team) => timed(save(team, team.members[0])));
    await waitForBlocked(SAVE, 5);
    await pause(1_000);
    held.release();
    expect(await first).toMatchObject(COMMITTED(1));
    expect((await removal).answer.status).toBe(200);
    const saves = await Promise.all(behind);
    for (const { answer } of saves) expect(answer).toMatchObject(COMMITTED(1));
    const waits = [(await removal).ms, ...saves.map(({ ms }) => ms)];
    expect(Math.max(...waits)).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it("30 members added while other teams write all finish", async () => {
    const growing = await Promise.all(Array.from({ length: 10 }, () => createTeam(2)));
    const joining = await Promise.all(Array.from({ length: 30 }, () => createStudent()));
    const writing = await whileTeamsWrite(() =>
      Promise.all(joining.map((who, n) => timed(member(growing[n % 10]!, who, "add")))),
    );
    for (const { answer } of writing.done) expect(answer.status).toBe(200);
    const waits = writing.done.map(({ ms }) => ms);
    expect(Math.max(...waits, ...writing.saves)).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it("30 openings of existing documents while other teams write all finish", async () => {
    const opening = await Promise.all(Array.from({ length: 10 }, () => createTeam()));
    const writing = await whileTeamsWrite(() =>
      Promise.all(
        opening.flatMap((team) =>
          team.members.map(async (who) => {
            const opened = await timed(openWork(who, assignment));
            expect(opened.answer).toMatchObject({
              status: 200,
              body: { documentId: team.documentId },
            });
            return opened;
          }),
        ),
      ),
    );
    const waits = writing.done.map(({ ms }) => ms);
    expect(waits).toHaveLength(30);
    expect(Math.max(...waits, ...writing.saves)).toBeLessThan(LIMIT_MS);
  }, 60_000);
});
