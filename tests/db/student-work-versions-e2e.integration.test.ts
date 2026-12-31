import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Node as PmNode } from "@tiptap/pm/model";
import { strToU8, zipSync } from "fflate";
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
  evidenceTransactionFormatOfWork,
  type JcsJsonValue,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
} from "../../server/domain/index.ts";
import {
  DEV_SIGNING_KEY_FILE,
  PersistentDevelopmentEd25519SigningKeyProvider,
} from "../../server/external/keys/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
  InMemoryEvidencePayloadStore,
} from "../../server/external/storage/index.ts";
import {
  createCollaborationCommentsRouteFor,
  createDatabases,
  createEvidenceCommitRouteFor,
  createEvidenceOpenRoute,
  createEvidenceReplayRouteFor,
  createImportRoutesFor,
  createLayers,
  createMilestoneVersionRoutesFor,
  createSubmissionRouteFor,
  createTeacherSubmittedVersionRoutesFor,
  createWorkCompareRouteFor,
  createWorkExportOdtRouteFor,
  createWorkExportRouteFor,
  createWorkVersionRouteFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

// ED-POB-63-SRV and EF-48: a text work of every document version, v1 to v5,
// end to end through a real server over real PostgreSQL with RLS and a
// ductus_app login: open, commit, reopen, commit again, replay, submit (the
// server rebuilds the text from the record before it signs), read, comment,
// compare and export. The same checks for every version. An old work keeps
// the version and the bytes it began with: nothing converts it (decision of
// 19 December 2026). Every person, token, text, source and key is random or
// invented; the login exists only while this file runs. Test only.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_work_versions_e2e_app";
const ORIGIN = "https://ductura.example.invalid";
const ROOT = join(import.meta.dirname, "../..");
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const STUDENTS = ["ana", "bruno"] as const;
type Student = (typeof STUDENTS)[number];
/** Who asks: a student, or the teacher of the course. */
type Caller = Student | "vesna";
const VERSIONS = [1, 2, 3, 4, 5] as const;
type Version = (typeof VERSIONS)[number];
/** The versions the server begins a new text work in: v4, or v5 for a client that can write it. */
const OPENED_VERSIONS: readonly Version[] = [4, 5];
const id = {
  a: randomUUID(),
  adminA: randomUUID(),
  vesna: randomUUID(),
  k1: randomUUID(),
  domainA: randomUUID(),
};
const assignments = Object.fromEntries(VERSIONS.map((v) => [v, randomUUID()])) as Record<
  Version,
  string
>;
const user = Object.fromEntries(STUDENTS.map((s) => [s, randomUUID()])) as Record<Student, string>;
const token = Object.fromEntries(
  [...STUDENTS, "vesna"].map((s) => [s, randomBytes(32).toString("base64url")]),
) as Record<Caller, string>;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// The seed lives outside the repository, as the signer demands.
const seedDir = mkdtempSync(join(tmpdir(), "work-versions-"));
const SEED = join(seedDir, "seed");
writeFileSync(SEED, randomBytes(32), { mode: 0o600 });
const signer = new PersistentDevelopmentEd25519SigningKeyProvider(
  { NODE_ENV: "test", [DEV_SIGNING_KEY_FILE]: SEED },
  ROOT,
);
const payloads = new InMemoryEvidencePayloadStore();

type GoldenSegment = Record<string, unknown> & { events: Record<string, unknown>[] };
const { chain } = JSON.parse(
  readFileSync(join(ROOT, "server/domain/forensics/golden-vectors/evidence-v2.json"), "latin1"),
) as { chain: { segments: { segment: GoldenSegment }[] } };

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
let app: pg.Pool;
let server: Running;

async function fixture(): Promise<void> {
  const q = (text: string, values: unknown[] = []) => admin.query(text, values);
  await q("BEGIN");
  await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    id.a,
    `it-versions-${suffix}`,
  ]);
  await q(
    `INSERT INTO institution.institution_settings
       (institution_id, display_name, enrollment_attempt_limit, enrollment_attempt_window)
     VALUES ($1, 'Izmišljeni fakultet (test)', 5, '15 minutes')`,
    [id.a],
  );
  const accounts: [string, string][] = [
    [id.adminA, "adminA"],
    [id.vesna, "vesna"],
    ...STUDENTS.map((s) => [user[s], s] as [string, string]),
  ];
  for (const [account, name] of accounts) {
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example.invalid', $3, $4)`,
      [account, id.a, `sub-${name}-${suffix}`, `${name}-${suffix}@fak.invalid`],
    );
  }
  for (const s of [...STUDENTS, "vesna"] as const) {
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token[s], s === "vesna" ? id.vesna : user[s], id.a],
    );
  }
  await q("SELECT institution.appoint_institution_admin($1, $2)", [id.adminA, `Zahtjev ${suffix}`]);
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'teacher', $3, now())`,
    [id.a, id.vesna, id.adminA],
  );
  await q(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmišljeni kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [id.k1, id.a, id.vesna],
  );
  await q(
    `WITH m AS (INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'teacher' UNION ALL SELECT $1::uuid, $2::uuid, unnest($4::uuid[]), 'student'
       RETURNING user_id, institution_id, role)
       -- F4S-V4-STUDENT: every student's last login released the student affiliation.
       INSERT INTO identity.student_affiliation (user_id, institution_id)
       SELECT user_id, institution_id FROM m WHERE role = 'student' ON CONFLICT (user_id) DO NOTHING`,
    [id.k1, id.a, id.vesna, STUDENTS.map((s) => user[s])],
  );
  for (const assignment of Object.values(assignments)) {
    await q(
      `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4)`,
      [assignment, id.k1, id.a, id.vesna],
    );
    await q(
      `INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
         opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmišljeni zadatak (test)', 'Upute za izmišljeni zadatak.', 'essay', now(),
         now() + interval '30 days', 'partially_allowed', '{proofreading}', 'basic', true, $2)`,
      [assignment, id.vesna],
    );
    await q(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       SELECT $1::uuid, 1, unnest($2::uuid[]), $3::uuid`,
      [assignment, STUDENTS.map((s) => user[s]), id.a],
    );
  }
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
      createEvidenceReplayRouteFor(main, { payloads }),
      createSubmissionRouteFor(main, { signer, payloads }),
      createWorkVersionRouteFor(main, { payloads }),
      ...createTeacherSubmittedVersionRoutesFor(main),
      createCollaborationCommentsRouteFor(main),
      createWorkCompareRouteFor(main, { payloads }),
      createWorkExportRouteFor(main),
      createWorkExportOdtRouteFor(main),
      ...createImportRoutesFor(main),
      ...createMilestoneVersionRoutesFor(main),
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
  bytes: Buffer;
  text: string;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
};
function call(
  method: "GET" | "POST",
  path: string,
  who: Caller | null,
  body?: unknown,
): Promise<Answer> {
  const text = body === undefined ? undefined : JSON.stringify(body);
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
          ...(text === undefined
            ? {}
            : {
                "content-type": "application/json",
                "ductus-protocol": "1",
                "content-length": String(Buffer.byteLength(text)),
              }),
          ...(who === null ? {} : { cookie: `__Host-ductus_session=${token[who]}` }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          const decoded = bytes.toString("utf8");
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(decoded) as Record<string, unknown>;
          } catch {
            // An export is not JSON; the bytes are what is read then.
          }
          resolve({
            status: res.statusCode ?? 0,
            bytes,
            text: decoded,
            body: parsed,
            headers: res.headers,
          });
        });
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}
const post = (path: string, body: unknown, who: Student) => call("POST", path, who, body);
const get = (path: string, who: Caller) => call("GET", path, who);

const REVISION_ZERO: Record<Version, string> = {
  1: REVISION_ZERO_JCS,
  2: REVISION_ZERO_V2_JCS,
  3: REVISION_ZERO_V3_JCS,
  4: REVISION_ZERO_V4_JCS,
  5: REVISION_ZERO_V5_JCS,
};
/** The v1 replayer's state is the ProseMirror document itself. */
type State = PmNode | { doc: PmNode };
const docOf = (state: State): PmNode => ("doc" in state ? state.doc : state);
/** What the test uses of a replayer, whatever its document state is. */
type Replayer = {
  load(document: JcsJsonValue): State;
  apply(state: State, event: EvidenceEventV5): State;
  toCanonical(state: State): JcsJsonValue;
};
const replayerOf = (version: Version) =>
  ({
    1: createEditStepsV1Replayer,
    2: createEditStepsV1OnV2Replayer,
    3: createEditStepsV3Replayer,
    4: createEditStepsV4Replayer,
    5: createEditStepsV5Replayer,
  })[version]() as unknown as Replayer;

/**
 * A work begun before the server moved to a later version: the rows app.open_student_work writes, in its order,
 * with that version's revision 0. No trigger is off, so what the database
 * checks of a new work it checks here.
 */
async function begin(version: Version): Promise<void> {
  const [project, document] = [randomUUID(), randomUUID()];
  const body = REVISION_ZERO[version];
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [project, id.a, assignments[version], user.ana],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
         current_content_hash, document_kind) VALUES ($1, $2, $3, $4, 0, $5, 'text')`,
      [document, id.a, project, user.ana, sha256(body)],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
       VALUES ($1, $2, 0, $3, $4)`,
      [document, id.a, user.ana, sha256(body)],
    );
    await client.query(
      "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 0, $3)",
      [document, id.a, body],
    );
    await client.query(
      `INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id,
         principal_id, evidence_profile_id, max_payload_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, 'standard-v1', 2097152)`,
      [randomUUID(), id.a, id.domainA, document, project, user.ana],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const FIRST = "00000000-0000-4000-8000-000000000000";
const TABLE = randomUUID();
const SOURCE = randomUUID();
const source = {
  id: SOURCE,
  authors: [{ kind: "person", family: "Izmisljenic", given: "Iva" }],
  year: 2020,
  title: "Izmisljena knjiga",
  type: "book",
  place: "Zagreb",
  publisher: "Izmisljeni nakladnik",
};
const TABLE_LOOK = {
  widthPercent: 60,
  align: "center",
  rowHeights: [0, 24],
  columnAligns: ["left", "right"],
};
const ROWS = [
  ["Grad", "Broj"],
  ["Izmisljeni grad", "12"],
];
/** The versions whose record can hold a citation: v2 records v1 steps, which have none. */
const cites = (version: Version) => version >= 3;

const insertText = (at: number, text: string) => ({
  stepType: "replace",
  from: at,
  to: at,
  slice: { content: [{ type: "text", text }] },
});
type Edit = (doc: PmNode) => unknown[];

/** The first sitting: a sentence and, where the version has them, a source and its citation. */
const firstEdits = (version: Version): Edit[] => [
  () => [insertText(1, "Prvi odlomak rada .")],
  ...(cites(version)
    ? [
        () => [{ stepType: "sourceSet", source }],
        () => [
          {
            stepType: "replace",
            from: 19,
            to: 19,
            slice: { content: [{ type: "citation", sourceId: SOURCE }] },
          },
        ],
      ]
    : []),
];

/** The second sitting: a replaced word and a mark. */
const secondEdits: readonly Edit[] = [
  (doc) => [
    {
      ...insertText(1, "Drugi"),
      to: 5,
      removedSha256: sha256(canonicalizeJcs(doc.slice(1, 5).toJSON() as JcsJsonValue)),
    },
  ],
  () => [{ stepType: "addMark", from: 1, to: 6, mark: { type: "bold" } }],
];

/** The third sitting: what v4 and v5 added; one more sentence in an older work. */
const thirdEdits = (version: Version): Edit[] => [
  ...(version < 4 ? [(doc: PmNode) => [insertText(doc.content.size - 1, " Kraj.")]] : []),
  ...(version >= 4
    ? [
        (doc: PmNode) => [
          {
            stepType: "replace",
            from: doc.content.size,
            to: doc.content.size,
            slice: {
              content: [
                {
                  type: "table",
                  attrs: {
                    nodeId: null,
                    rows: ROWS,
                    header: true,
                    stripes: false,
                    landscape: false,
                    ...(version === 5 ? TABLE_LOOK : {}),
                  },
                },
              ],
            },
          },
          { stepType: "attr", pos: doc.content.size, attr: "nodeId", value: TABLE },
        ],
      ]
    : []),
  ...(version === 5
    ? [
        (doc: PmNode) => {
          const end = doc.firstChild!.nodeSize;
          return [
            { stepType: "addMark", from: 7, to: 14, mark: { type: "strike" } },
            {
              stepType: "replaceAround",
              from: 0,
              to: end,
              gapFrom: 1,
              gapTo: end - 1,
              insert: 1,
              slice: {
                content: [
                  { type: "paragraph", attrs: { nodeId: FIRST, align: "justify", indent: 2 } },
                ],
              },
              structure: true,
            },
          ];
        },
      ]
    : []),
];

type Work = {
  owner: Student;
  documentId: string;
  opened: Record<string, unknown>;
  segments: string[];
  documents: string[];
  revisions: number[];
  /** The last event committed. */
  sequence: number;
};

const open = (version: Version, start: boolean, who: Student = "ana") =>
  post(
    "/api/v1/evidence/open",
    {
      assignmentId: assignments[version],
      start,
      ...(version >= 4 ? { maxWorkSchemaVersion: version } : {}),
    },
    who,
  );

/** Commits the edits as one segment that goes on from the last one. */
async function commit(version: Version, work: Work, edits: readonly Edit[]): Promise<void> {
  const replayer = replayerOf(version);
  const initial = work.documents.at(-1)!;
  let state = replayer.load(JSON.parse(initial) as JcsJsonValue);
  let text = initial;
  let sequence = work.sequence;
  const events = edits.map((edit) => {
    sequence += 1;
    const event = { sequence, source: "editor", steps: edit(docOf(state)) };
    const beforeDocumentHash = sha256(text);
    state = replayer.apply(state, {
      ...event,
      beforeDocumentHash,
      afterDocumentHash: "",
    } as unknown as EvidenceEventV5);
    text = canonicalizeJcs(replayer.toCanonical(state));
    return { ...event, beforeDocumentHash, afterDocumentHash: sha256(text) };
  });
  const segment = canonicalizeJcs({
    ...chain.segments[0]!.segment,
    documentId: work.documentId,
    sessionId: `sesija-${version}-${work.owner}-${suffix}`,
    segmentId: `segment-${version}-${work.owner}-${suffix}-${work.segments.length + 1}`,
    sequenceFrom: work.sequence + 1,
    sequenceTo: sequence,
    initialDocumentHash: sha256(initial),
    finalDocumentHash: sha256(text),
    predecessorSegmentHash: work.segments.length === 0 ? null : sha256(work.segments.at(-1)!),
    evidenceProfileId: work.opened.evidenceProfileId,
    events,
    captureContext: {
      editorModel: "prosemirror",
      transactionFormat: evidenceTransactionFormatOfWork(version),
    },
  } as unknown as JcsJsonValue);
  const answer = await post(
    "/api/v1/evidence/commit",
    {
      documentId: work.documentId,
      clientTransactionId: `tx-${version}-${suffix}-${work.segments.length + 1}`,
      baseRevision: work.revisions.at(-1) ?? 0,
      segments: [Buffer.from(segment, "utf8").toString("base64")],
      document: Buffer.from(text, "utf8").toString("base64"),
    },
    work.owner,
  );
  expect(answer.status, answer.text).toBe(200);
  expect(answer.body).toMatchObject({ status: "committed", receipt: { status: "signed" } });
  work.sequence = sequence;
  work.segments.push(segment);
  work.documents.push(text);
  work.revisions.push(answer.body.revision as number);
}

const decoded = (value: unknown) => Buffer.from(value as string, "base64").toString("utf8");

/** One stored entry of an exported ZIP, as text. */
function entry(zip: Buffer, wanted: string): string {
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const [size, name] = [zip.readUInt32LE(at + 22), zip.readUInt16LE(at + 26)];
    const start = at + 30 + name + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 30, at + 30 + name) === wanted) {
      return zip.toString("utf8", start, start + size);
    }
    at = start + size;
  }
  throw new Error(`no ${wanted} in the export`);
}
const words = (xml: string) => xml.split(/<[^>]*>/u).join("");

it.each(OPENED_VERSIONS)("a client that writes v%i begins a new text work in it", async (v) => {
  const opened = await open(v, true);
  expect(opened.status, opened.text).toBe(200);
  expect(decoded(opened.body.document)).toBe(REVISION_ZERO[v]);
});

describe.each(VERSIONS)("a work of document v%i, from the first open to the export", (version) => {
  let work: Work;

  beforeAll(async () => {
    if (OPENED_VERSIONS.includes(version)) await open(version, true);
    else await begin(version);
    const opened = await open(version, false);
    expect(opened.status, opened.text).toBe(200);
    work = {
      owner: "ana",
      documentId: opened.body.documentId as string,
      opened: opened.body,
      segments: [],
      documents: [REVISION_ZERO[version]],
      revisions: [],
      sequence: 0,
    };
    await commit(version, work, firstEdits(version));
    // The second sitting starts from what the server gives back, not from memory.
    const again = await open(version, true);
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({
      documentId: work.documentId,
      currentRevision: work.revisions.at(-1),
      workSchemaVersion: version,
    });
    expect(decoded(again.body.document)).toBe(work.documents.at(-1));
    await commit(version, work, secondEdits);
    await commit(version, work, thirdEdits(version));
  });

  const path = (rest: string) => `/api/v1/works/${work.documentId}/${rest}`;

  it("opens in its own version, with the bytes of its revision 0", () => {
    expect(work.opened).toMatchObject({
      currentRevision: 0,
      documentHash: sha256(REVISION_ZERO[version]),
      workSchemaVersion: version,
    });
    expect(decoded(work.opened.document)).toBe(REVISION_ZERO[version]);
  });

  it("holds what was written, in its own version", () => {
    const written = JSON.parse(work.documents.at(-1)!) as {
      schemaVersion: number;
      nodes: Record<string, unknown>[];
      sources?: unknown[];
    };
    expect(written.schemaVersion).toBe(version);
    const [paragraph, table] = written.nodes;
    const children = paragraph!.children as Record<string, unknown>[];
    expect(children[0]).toEqual({ type: "text", text: "Drugi", marks: ["bold"] });
    expect(children.some((child) => child.type === "citation")).toBe(cites(version));
    expect(written.sources ?? []).toEqual(cites(version) ? [source] : []);
    if (version >= 4) expect(table).toMatchObject({ type: "table", id: TABLE, rows: ROWS });
    if (version === 5) {
      expect(paragraph).toMatchObject({ align: "justify", indent: 2 });
      expect(children).toContainEqual({ type: "text", text: "odlomak", marks: ["strike"] });
      expect(table).toMatchObject(TABLE_LOOK);
    }
  });

  it("the replay gives the committed segments, and they rebuild every saved document", async () => {
    const page = await post(
      "/api/v1/evidence/replay",
      { documentId: work.documentId, from: 0 },
      "ana",
    );
    expect(page.status, page.text).toBe(200);
    expect(page.body).toMatchObject({ segmentCount: 3, next: null, segments: work.segments });
    const replayer = replayerOf(version);
    let state = replayer.load(JSON.parse(page.body.startDocument as string) as JcsJsonValue);
    const rebuilt = [canonicalizeJcs(replayer.toCanonical(state))];
    for (const text of page.body.segments as string[]) {
      for (const event of (JSON.parse(text) as { events: EvidenceEventV5[] }).events) {
        state = replayer.apply(state, event);
      }
      rebuilt.push(canonicalizeJcs(replayer.toCanonical(state)));
    }
    expect(rebuilt).toEqual(work.documents);
  });

  it("submits the last revision with a signed receipt, and the submitted bytes are the saved ones", async () => {
    const revision = work.revisions.at(-1)!;
    const answer = await post(
      "/api/v1/submission",
      { documentId: work.documentId, revision },
      "ana",
    );
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toMatchObject({
      status: "submitted",
      receipt: {
        payload: {
          documentId: work.documentId,
          revision,
          assignmentId: assignments[version],
          evidenceRecord: "continuous",
        },
      },
    });
    const own = await get(path(`versions/${revision}`), "ana");
    expect(own.status, own.text).toBe(200);
    expect(own.body).toMatchObject({ revision, document: work.documents.at(-1) });
    const read = await get(
      `/api/v1/teacher/works/${work.documentId}/submitted-versions/${revision}`,
      "vesna",
    );
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({ revision, document: work.documents.at(-1) });
  });

  it("keeps a teacher's comment on the words it was written about, for both sides", async () => {
    const revision = work.revisions.at(-1)!;
    const anchor = {
      nodeId: FIRST,
      quote: "odlomak",
      prefix: "Drugi ",
      suffix: " rada",
      startHint: 6,
      endHint: 13,
    };
    const comment = { documentId: work.documentId, body: "Dopuni izvor.", anchor, revision };
    const created = await call("POST", "/api/v1/comments/create", "vesna", comment);
    expect(created.status, created.text).toBe(200);
    // Words that are not there take no comment, so the anchor above was checked.
    const elsewhere = { ...comment, anchor: { ...anchor, quote: "nacrtak" } };
    expect((await call("POST", "/api/v1/comments/create", "vesna", elsewhere)).status).toBe(409);
    for (const who of ["ana", "vesna"] as const) {
      const listed = await call("POST", "/api/v1/comments/list", who, {
        documentId: work.documentId,
      });
      expect(listed.status, listed.text).toBe(200);
      expect(listed.body.comments).toMatchObject([{ body: "Dopuni izvor.", anchor, revision }]);
    }
  });

  it("compares two revisions of its text from the record", async () => {
    const [from, to] = work.revisions;
    const answer = await get(path(`compare?from=${from}&to=${to}`), "ana");
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toMatchObject({ from, to });
    expect(answer.text).toContain("Prvi odlomak rada");
    expect(answer.text).toContain("Drugi odlomak rada");
  });

  // The answer has no kind for a table, so it shows one as its text.
  it.runIf(version >= 4)("compares a revision with a table as text", async () => {
    const [from, to] = [work.revisions[0], work.revisions.at(-1)];
    const answer = await get(path(`compare?from=${from}&to=${to}`), "ana");
    expect(answer.status, answer.text).toBe(200);
    const added = (answer.body.blocks as { change: string; text: string }[]).filter(
      (block) => block.change === "added",
    );
    expect(added.map((block) => block.text).join("\n")).toContain(
      ROWS.map((row) => row.join("\t")).join("\n"),
    );
  });

  it.each([
    ["Word", "export?format=docx", "word/document.xml"],
    ["ODT", "export/odt", "content.xml"],
  ])("exports the submitted text and its citation to %s", async (_, route, part) => {
    const exported = await get(path(route), "ana");
    expect(exported.status, exported.text.slice(0, 300)).toBe(200);
    const xml = entry(exported.bytes, part);
    expect(words(xml)).toContain("Drugi");
    expect(words(xml)).toContain("odlomak");
    expect(words(xml).includes("Izmisljena knjiga")).toBe(cites(version));
    if (cites(version)) expect(words(xml)).toMatch(/rada \([^)]*Izmisljenic[^)]*2020\)/u);
    expect(words(xml).includes("Izmisljeni grad")).toBe(version >= 4);
    expect((await get(path(route), "bruno")).status).toBe(404);
  });

  it("is still of its own version after all of it: nothing converted it", async () => {
    const { rows } = await admin.query<{ revision: string; body: string }>(
      `SELECT revision, body FROM evidence.document_checkpoint WHERE document_id = $1 ORDER BY revision`,
      [work.documentId],
    );
    expect(rows.map((row) => row.body)).toEqual(work.documents);
    expect(rows.map((row) => Number(row.revision))).toEqual([0, ...work.revisions]);
  });
});

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const ODT = "application/vnd.oasis.opendocument.text";
const base64Zip = (parts: Record<string, string>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(parts).map(([name, text]) => [
          name,
          [strToU8(text), { level: name === "mimetype" ? 0 : 6 }],
        ]),
      ),
    ),
  ).toString("base64");

/** An invented DOCX: a heading, two paragraphs (one bold run, one footnote) and a table. */
function docxFile(): string {
  const run = (text: string, bold = false) =>
    `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
  const row = (cells: string[]) => `<w:tr>${cells.map(cell).join("")}</w:tr>`;
  const body =
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Uvezeni naslov")}</w:p>` +
    `<w:p>${run("Uvezeni čćžšđ ")}${run("odlomak", true)}${run(" iz Worda.")}</w:p>` +
    `<w:p>${run("Drugi uvezeni odlomak")}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>` +
    `<w:tbl>${ROWS.map(row).join("")}</w:tbl>`;
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const relationship = (id: string, type: string, target: string) =>
    `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/></Relationships>`;
  return base64Zip({
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD}"/></Types>`,
    "_rels/.rels": relationship("rId1", "officeDocument", "word/document.xml"),
    "word/_rels/document.xml.rels": relationship("rId2", "footnotes", "footnotes.xml"),
    "word/document.xml": `${XML}<w:document ${w}><w:body>${body}</w:body></w:document>`,
    "word/footnotes.xml": `${XML}<w:footnotes ${w}><w:footnote w:id="1"><w:p>${run("Izmisljeni izvor.")}</w:p></w:footnote></w:footnotes>`,
  });
}

/** An invented ODT of two paragraphs. */
function odtFile(): string {
  const urn = "urn:oasis:names:tc:opendocument:xmlns";
  return base64Zip({
    mimetype: ODT,
    "content.xml": `${XML}<office:document-content xmlns:office="${urn}:office:1.0" xmlns:text="${urn}:text:1.0" office:version="1.3"><office:body><office:text><text:p>Uvezeni čćžšđ odlomak.</text:p><text:p>Drugi odlomak iz ODT-a.</text:p></office:text></office:body></office:document-content>`,
    "META-INF/manifest.xml": `${XML}<manifest:manifest xmlns:manifest="${urn}:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${ODT}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
  });
}

type Content = { schemaVersion: number; nodes: Record<string, unknown>[]; sources: unknown[] };

/** The nodes as read from the file, with the mark of imported text. */
const imported = (nodes: Record<string, unknown>[]) =>
  nodes.map((node) =>
    node.children === undefined
      ? node
      : {
          ...node,
          children: (node.children as Record<string, unknown>[]).map((child) =>
            child.type === "text"
              ? {
                  ...child,
                  marks: [...new Set([...(child.marks as string[]), "imported"])],
                }
              : child,
          ),
        },
  );

type PmJson = { type: string; attrs?: Record<string, unknown>; content?: PmJson[] };
const present = (attrs: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries(attrs).filter(([, value]) => value !== null));
/** A footnote as a step writes it: its fields beside its type. */
const flatAtom = ({ attrs, ...node }: PmJson) => ({ ...node, ...present(attrs) });

/** The read blocks at the end of the work as imported text, as the editor puts them there. */
const insertImported =
  (version: Version, { nodes }: Content): Edit =>
  (doc) => {
    // The blocks are loaded as a document of the work's own version: that they
    // are valid there, unchanged, is what an import into the work rests on.
    const blocks = docOf(
      replayerOf(version).load({
        schemaVersion: version,
        nodes: imported(nodes),
        sources: [],
      } as unknown as JcsJsonValue),
    );
    const end = doc.content.size;
    // A new block comes in without an id and gets it in a step of its own.
    const content: unknown[] = [];
    const ids: unknown[] = [];
    blocks.forEach((block, offset) => {
      const json = block.toJSON() as PmJson;
      content.push({
        ...json,
        attrs: { ...present(json.attrs), nodeId: null },
        ...(json.content === undefined ? {} : { content: json.content.map(flatAtom) }),
      });
      ids.push({
        stepType: "attr",
        pos: end + offset,
        attr: "nodeId",
        value: block.attrs.nodeId as string,
      });
    });
    return [{ stepType: "replace", from: end, to: end, slice: { content } }, ...ids];
  };

// The import reads the file into the blocks it always did (v2, or v4 for the
// preview); the editor puts them into the work, and the work keeps its version.
describe.each(OPENED_VERSIONS)("an import into a work of document v%i", (version) => {
  let work: Work;
  const path = (rest: string) => `/api/v1/works/${work.documentId}/${rest}`;

  beforeAll(async () => {
    const opened = await open(version, true, "bruno");
    expect(opened.status, opened.text).toBe(200);
    expect(opened.body.workSchemaVersion).toBe(version);
    work = {
      owner: "bruno",
      documentId: opened.body.documentId as string,
      opened: opened.body,
      segments: [],
      documents: [REVISION_ZERO[version]],
      revisions: [],
      sequence: 0,
    };
    await commit(version, work, [() => [insertText(1, "Tekst prije uvoza.")]]);
  });

  /** The nodes of the import as they are in the reopened work, after what was already there. */
  async function reopened(before: number): Promise<Record<string, unknown>[]> {
    const again = await open(version, true, "bruno");
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({
      currentRevision: work.revisions.at(-1),
      workSchemaVersion: version,
    });
    const text = decoded(again.body.document);
    expect(text).toBe(work.documents.at(-1));
    const document = JSON.parse(text) as Content;
    expect(document.schemaVersion).toBe(version);
    expect(document.nodes[0]!.children).toEqual([
      { type: "text", text: "Tekst prije uvoza.", marks: [] },
    ]);
    return document.nodes.slice(before);
  }
  const nodeCount = () => (JSON.parse(work.documents.at(-1)!) as Content).nodes.length;

  it("takes a confirmed DOCX whole", async () => {
    const answer = await post(
      path("imports"),
      { fileBase64: docxFile(), fileName: "Izmisljeni.docx" },
      "bruno",
    );
    expect(answer.status, answer.text).toBe(201);
    const { importId, manifestSha256 } = answer.body;
    const content = answer.body.content as Content;
    const text = JSON.stringify(content);
    for (const part of ["Uvezeni naslov", "Uvezeni čćžšđ ", " iz Worda.", "Drugi uvezeni odlomak"])
      expect(text).toContain(part);
    const confirmed = await post(
      path(`imports/${importId as string}/confirm`),
      { importId, manifestSha256 },
      "bruno",
    );
    expect(confirmed.status, confirmed.text).toBe(200);
    const before = nodeCount();
    await commit(version, work, [insertImported(version, content)]);
    expect(await reopened(before)).toEqual(imported(content.nodes));
  });

  it("takes the previewed DOCX with its footnote and table", async () => {
    const answer = await post(
      path("imports/preview"),
      { fileBase64: docxFile(), fileName: null },
      "bruno",
    );
    expect(answer.status, answer.text).toBe(200);
    const content = answer.body.content as Content;
    expect(content.nodes.at(-1)).toMatchObject({ type: "table", rows: ROWS });
    expect(JSON.stringify(content)).toContain("Izmisljeni izvor.");
    const before = nodeCount();
    await commit(version, work, [insertImported(version, content)]);
    expect(await reopened(before)).toEqual(imported(content.nodes));
  });

  it("takes an ODT as a milestone version, never into its text", async () => {
    const milestone = randomUUID();
    await admin.query(
      `INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
       VALUES ($1, $2, $3, 1, 'Izmišljena etapa (test)')`,
      [milestone, id.a, assignments[version]],
    );
    const intoText = await post(
      path("imports"),
      { fileBase64: odtFile(), fileName: "Izmisljeni.odt" },
      "bruno",
    );
    expect(intoText.status, intoText.text).toBe(422);
    expect(intoText.body.code).toBe("invalid_document");
    const versions = path(`milestones/${milestone}/versions`);
    const answer = await post(versions, { fileBase64: odtFile() }, "bruno");
    expect(answer.status, answer.text).toBe(201);
    const { versionId, contentSha256 } = answer.body;
    expect(JSON.stringify(answer.body.content)).toContain("Uvezeni čćžšđ odlomak.");
    expect(JSON.stringify(answer.body.content)).toContain("Drugi odlomak iz ODT-a.");
    const confirmed = await post(
      `${versions}/${versionId as string}/confirm`,
      { contentSha256 },
      "bruno",
    );
    expect(confirmed.status, confirmed.text).toBe(200);
    const { rows } = await admin.query<{ content: string }>(
      "SELECT content FROM collaboration.milestone_version WHERE version_id = $1",
      [versionId],
    );
    expect(JSON.parse(rows[0]!.content)).toEqual(answer.body.content);
    expect(await reopened(0)).toHaveLength(nodeCount());
  });
});
