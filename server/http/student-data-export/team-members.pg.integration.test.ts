// C-23 on a real database, through both worker passes: a submission of a
// team's shared document belongs to a person's data export only if it was made
// while they were a member. Ana's team submitted the document while Ana was a
// member and again after Ana had left; Ana also submitted a work of their own.
// The package the registry office asked for and Ana's own package hold the
// same two submissions with their texts, never the later one, and neither
// pass fails.
//
// IST-3, with three members: the holder, a member and a former member each get
// the submissions of their own time in the team and the evidence of their own
// segments. Another member's segment is there as its hash alone, and the
// package's own check passes over it. All persons, texts and references are invented.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { runOwnEvidenceVerify } from "../../../scripts/evidence-verify/index.ts";
import {
  createTestDatabase,
  exclusive,
  type TestDatabase,
} from "../../../test-support/database/index.ts";
import {
  DOMAIN,
  PACKAGE,
  signedRecord,
  type SignedRecord,
} from "../../../test-support/evidence-export/index.ts";
import {
  LABELS,
  ORIGIN as RECEIPT_ORIGIN,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import {
  createEvidenceExportReader,
  createOwnStudentDataExportWorker,
  createStudentDataExportWorker,
  type WithActor,
} from "../../database/index.ts";
import { runOwnStudentDataExportPass, runStudentDataExportPass } from "../../downloads/index.ts";
import { studentDataExportStorage } from "../index.ts";
import { WORK_DOCX_LABELS } from "../work-export/index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const MEMBER_TEXT = "Izmišljeni tekst tima dok je Ana članica.";
const LATER_TEXT = "Izmišljeni tekst tima nakon Anina odlaska.";
const OWN_TEXT = "Izmišljeni samostalni rad Ane.";
const CLERK_EXPORT = "00000000-0000-4000-8000-0000000007a1";
const OWN_EXPORT = "00000000-0000-4000-8000-0000000007a2";

const TEAM_REQUEST = "00000000-0000-4000-8000-0000000007c1";
const LATER_REQUEST = "00000000-0000-4000-8000-0000000007c2";
const OWN_REQUEST = "00000000-0000-4000-8000-0000000007c3";

// One submission at a time: the request pins the declaration of its own revision.
const submit = (request: string) => `
WITH one AS (SELECT * FROM sent WHERE request_id = '${request}')
INSERT INTO declaration.statement (id, institution_id, assignment_id, assignment_version, project_id, principal_id,
                                   document_id, revision, version, form_text, payload_jcs, content_sha256)
SELECT gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id(one.assignment), one.version, one.project, pg_temp.id('ana'),
       one.document, one.revision, one.revision, 'Izmišljeni obrazac izjave.', j.payload,
       encode(sha256(convert_to(j.payload, 'UTF8')), 'hex')
  FROM one CROSS JOIN LATERAL (SELECT declaration.canonical_payload(jsonb_build_object(
         'declarationSchema', 'ductura-declaration-v1', 'principalId', pg_temp.id('ana')::text,
         'assignmentId', pg_temp.id(one.assignment)::text, 'assignmentVersion', one.version,
         'documentId', one.document, 'revision', one.revision)) AS payload) j;
WITH one AS (SELECT * FROM sent WHERE request_id = '${request}')
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at, due_at, attempt)
SELECT request_id, pg_temp.id('fak_a'), pg_temp.id(assignment), version, project, document, pg_temp.id('ana'), revision,
       encode(sha256(convert_to(body, 'UTF8')), 'hex'), due_at - interval '2 days' + attempt * interval '1 hour', due_at,
       attempt
  FROM one;
WITH one AS (SELECT * FROM sent WHERE request_id = '${request}')
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                 revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, q.due_at, q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q JOIN one ON one.request_id = q.id;
`;

type Sent = {
  readonly request: string;
  readonly assignment: "z1" | "z2";
  readonly project: string;
  readonly document: string;
  readonly revision: number;
  readonly body: string;
  /** The team's members at the submission, or null for an individual work. */
  readonly members: readonly string[] | null;
};

const seed = (
  teamDocument: string,
  events: readonly (readonly [who: string, action: "join" | "leave"])[],
  sent: readonly Sent[],
) => `
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-0000000007b1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-0000000007b1', pg_temp.id(e.who), e.action,
       pg_temp.id(e.who), 'student'
  FROM (VALUES ${events.map(([who, action], n) => `(${n}, '${who}', '${action}')`).join(", ")}) AS e (n, who, action)
 ORDER BY e.n;

CREATE TEMP TABLE sent AS
SELECT s.*, a.current_version AS version, v.due_at
  FROM (VALUES ${sent
    .map(
      (one) =>
        `('${one.request}'::uuid, '${one.assignment}', '${one.project}', '${one.document}', ${one.revision}, ${sent.filter((other) => other.assignment === one.assignment).indexOf(one) + 1}, '${one.body}', ${one.members === null ? "NULL" : `'{${one.members.join(",")}}'`}::text[])`,
    )
    .join(", ")}
       ) AS s (request_id, assignment, project, document, revision, attempt, body, members)
  JOIN institution.assignment a ON a.id = pg_temp.id(s.assignment)
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version;
GRANT SELECT ON sent TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
SELECT DISTINCT project, pg_temp.id('fak_a'), pg_temp.id(assignment), pg_temp.id('ana') FROM sent;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
SELECT DISTINCT document, pg_temp.id('fak_a'), project, pg_temp.id('ana'), encode(sha256('nula'), 'hex') FROM sent;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('${teamDocument}', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-0000000007b1', pg_temp.id('ana'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT DISTINCT document, pg_temp.id('fak_a'), 0, NULL::bigint, pg_temp.id('ana'), encode(sha256('nula'), 'hex') FROM sent;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT d.document, pg_temp.id('fak_a'), r.revision, r.revision - 1, pg_temp.id('ana'),
       encode(sha256(convert_to(coalesce(s.body, 'Izmišljeno međustanje.'), 'UTF8')), 'hex')
  FROM (SELECT document, max(revision) AS last FROM sent GROUP BY document) AS d
 CROSS JOIN LATERAL generate_series(1, d.last) AS r (revision)
  LEFT JOIN sent s ON s.document = d.document AND s.revision = r.revision
 ORDER BY d.document, r.revision;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT document, pg_temp.id('fak_a'), revision, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), now() FROM sent;
${sent.map((one) => submit(one.request)).join("")}INSERT INTO evidence.team_submission (submission_id, institution_id, assignment_id, team_id, submitted_by, submitted_at)
SELECT s.id, s.institution_id, s.assignment_id, '00000000-0000-4000-8000-0000000007b1', pg_temp.id('dora'), s.requested_at
  FROM evidence.submission s JOIN sent ON sent.request_id = s.submission_request_id WHERE sent.members IS NOT NULL;
INSERT INTO evidence.team_submission_member (submission_id, member_id, institution_id, confirmed_at)
SELECT s.id, pg_temp.id(m), s.institution_id, s.requested_at
  FROM evidence.submission s JOIN sent ON sent.request_id = s.submission_request_id CROSS JOIN unnest(sent.members) AS m;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
`;

const teamSent = (
  request: string,
  document: string,
  revision: number,
  body: string,
  members: readonly string[],
): Sent => ({
  request,
  assignment: "z1",
  project: "p-team",
  document,
  revision,
  body,
  members,
});
const OWN_SENT: Sent = {
  request: OWN_REQUEST,
  assignment: "z2",
  project: "p-own",
  document: "doc-own",
  revision: 1,
  body: OWN_TEXT,
  members: null,
};

/** The database under the worker's own role. */
const workerOn = (db: TestDatabase) =>
  ({
    query: (text: string, values?: unknown[]) =>
      exclusive(db, async () => {
        await db.exec("SET LOCAL ROLE ductus_worker");
        try {
          return await db.query(text, values ?? []);
        } finally {
          await db.exec("RESET ROLE");
        }
      }),
  }) as never;

const OWN_OPTIONS = {
  origin: RECEIPT_ORIGIN,
  receiptLabels: LABELS,
  docxLabels: WORK_DOCX_LABELS,
  convertPdf: null,
  readme: "Izmišljena obavijest paketa.",
  notPrinted: "Izmišljena oznaka o ispisu.",
  files: null,
};

async function submissionIdOf(db: TestDatabase): Promise<(request: string) => string> {
  const { rows } = await db.query<{ request: string; id: string }>(
    `SELECT submission_request_id::text AS request, id::text AS id FROM evidence.submission
      WHERE submission_request_id IN (SELECT request_id FROM sent)`,
  );
  return (request) => rows.find((row) => row.request === request)!.id;
}

const requestOwnExport = (db: TestDatabase, exportId: string, who: string) =>
  db.query(
    `INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                          approved_at, job_ref, source, self_token_hash)
     VALUES ($1, pg_temp.id('fak_a'), pg_temp.id($2), 'approved', pg_temp.id($2), 'aai', now(), 'self', 'self',
             sha256(convert_to('izmisljeni-token-' || $2, 'UTF8')))`,
    [exportId, who],
  );

/** Every file of the package as one text. */
const textOf = (bytes: Uint8Array): string =>
  [...unzipStored(bytes).values()].map((file) => Buffer.from(file).toString("utf8")).join("\n");

it("puts only the submissions of a person's time in the team in both packages", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const directory = await mkdtemp(join(tmpdir(), "izvoz-tim-"));
  try {
    await db.exec(institution);
    await db.exec(
      seed(
        "doc-team",
        [
          ["ana", "join"],
          ["dora", "join"],
          ["ana", "leave"],
        ],
        [
          teamSent(TEAM_REQUEST, "doc-team", 1, MEMBER_TEXT, ["ana", "dora"]),
          teamSent(LATER_REQUEST, "doc-team", 2, LATER_TEXT, ["dora"]),
          OWN_SENT,
        ],
      ),
    );
    const workerDb = workerOn(db);
    const worker = createStudentDataExportWorker(workerDb);
    const storage = studentDataExportStorage(directory);
    const idOf = await submissionIdOf(db);
    const inTime = [idOf(TEAM_REQUEST), idOf(OWN_REQUEST)].sort();

    // The package the registry office asked for.
    await db.query(
      `INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                            approved_by, approved_at, job_ref)
       VALUES ($1, pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('boris'), 'provjera-1',
               pg_temp.id('iva'), now(), 'posao-1')`,
      [CLERK_EXPORT],
    );
    const clerk = await worker.contents(CLERK_EXPORT);
    expect(clerk.status).toBe("ok");
    if (clerk.status !== "ok") return;
    expect(clerk.contents.submissions.map((s) => s.submissionId).sort()).toEqual(inTime);
    const clerkPass = await runStudentDataExportPass({
      exports: worker,
      storage,
      deliver: async () => undefined,
      origin: RECEIPT_ORIGIN,
      labels: LABELS,
    });
    expect(clerkPass.failures).toEqual([]);
    const clerkText = textOf(await storage.read(CLERK_EXPORT));
    expect(clerkText).toContain(MEMBER_TEXT);
    expect(clerkText).toContain(OWN_TEXT);
    expect(clerkText).not.toContain(LATER_TEXT);
    expect(clerkText).not.toContain(idOf(LATER_REQUEST));

    // Ana's own package; one export is open at a time, so the first is closed.
    await db.exec("SET LOCAL session_replication_role = replica");
    await db.query("DELETE FROM app.student_data_export WHERE id = $1", [CLERK_EXPORT]);
    await db.exec("SET LOCAL session_replication_role = origin");
    await requestOwnExport(db, OWN_EXPORT, "ana");
    const ownPass = await runOwnStudentDataExportPass({
      exports: { contents: worker.contents, ...createOwnStudentDataExportWorker(workerDb) },
      storage,
      options: OWN_OPTIONS,
    });
    expect(ownPass.failures).toEqual([]);
    const own = await storage.read(OWN_EXPORT);
    const ownText = textOf(own);
    expect(ownText).toContain(MEMBER_TEXT);
    expect(ownText).toContain(OWN_TEXT);
    expect(ownText).not.toContain(LATER_TEXT);
    expect(ownText).not.toContain(idOf(LATER_REQUEST));
    const manifest = JSON.parse(
      Buffer.from(unzipStored(own).get("manifest.json")!).toString("utf8"),
    ) as { works: { submissions: { submissionId: string }[] }[] };
    expect(
      manifest.works.flatMap((work) => work.submissions.map((s) => s.submissionId)).sort(),
    ).toEqual(inTime);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// Nina teaches in the fixture; here Nina is also a student of the course.
const NINA_STUDIES = `
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
  FROM (VALUES ('dora'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s.who));
`;

/** Who wrote each segment of the shared document; segment n led to version n + 1. */
const AUTHORS = ["ana", "nina", "dora"] as const;
const authorOf = (index: number) => AUTHORS[Math.min(index, AUTHORS.length - 1)]!;
/** The session of Ana, who holds the document (institution.inc). */
const HOLDER_SESSION = "D".repeat(43);
/** The last version the former member submitted with the team. */
const SHARED_REVISION = 2;

/** The signed record as the shared document's stored evidence; the write path has its own tests. */
async function storeEvidence(db: TestDatabase, record: SignedRecord): Promise<void> {
  const last = record.receipts.at(-1)!.payload;
  const receiptId = (index: number) =>
    index < 0 ? null : `00000000-0000-4000-8000-${String(900 + index).padStart(12, "0")}`;
  await db.exec("SET LOCAL session_replication_role = replica");
  await db.query(
    `INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, pg_temp.id('fak_a'), 'eu')`,
    [DOMAIN],
  );
  const key = record.keys[0]!;
  await db.query(
    `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm,
                                       key_base64url, valid_from)
     VALUES ($1, $2, $3, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $4, $5)`,
    [key.keyId, key.keyVersion, DOMAIN, key.keyBase64Url, key.validFrom],
  );
  await db.query(
    `INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
                                   evidence_profile_id, max_payload_bytes, head_segment_hash, head_receipt_id, last_sequence_to)
     VALUES ($1, pg_temp.id('fak_a'), $2, $3, 'p-team', pg_temp.id('ana'), $4, 1048576, $5, $6, $7)`,
    [
      PACKAGE,
      DOMAIN,
      record.documentId,
      last.evidenceProfileId,
      last.segmentHash,
      receiptId(record.receipts.length - 1),
      last.sequenceTo,
    ],
  );
  for (const [index, receipt] of record.receipts.entries()) {
    const p = receipt.payload;
    await db.query(
      `INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id,
                                     sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes,
                                     storage_ref, accepted_at)
       VALUES ($1, $2, pg_temp.id('fak_a'), $3, pg_temp.id('ana'), $4, $5, $6, $7,
               jsonb_build_object('segmentHash', $8::text, 'payloadBytes', $9::integer), $8::text, $9::integer,
               'izmisljeno/' || $1, $10)`,
      [
        p.segmentId,
        PACKAGE,
        record.documentId,
        p.sessionId,
        p.sequenceFrom,
        p.sequenceTo,
        p.eventCount,
        p.segmentHash,
        p.payloadBytes,
        p.acceptedAt,
      ],
    );
    await db.query(
      `INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
                                     client_request_id, previous_receipt_id, payload_sha256, descriptor, receipt_payload,
                                     status, signature, key_id)
       VALUES ($1, $2, pg_temp.id('fak_a'), $3, $4, pg_temp.id('ana'), $5, $6, $7, '{}', $8, 'signed', $9, $10)`,
      [
        receiptId(index),
        PACKAGE,
        DOMAIN,
        p.segmentId,
        p.clientTransactionId,
        receiptId(index - 1),
        receipt.payloadDigestSha256,
        record.receiptPayloadTexts[index],
        JSON.stringify(receipt.signature),
        key.keyId,
      ],
    );
    await db.query(
      `INSERT INTO evidence.segment_author (segment_id, evidence_package_id, institution_id, document_id, revision, author_id)
       VALUES ($1, $2, pg_temp.id('fak_a'), $3, $4, pg_temp.id($5))`,
      [p.segmentId, PACKAGE, record.documentId, index + 1, authorOf(index)],
    );
  }
  await db.exec("SET LOCAL session_replication_role = origin");
}

it("gives the holder, a member and a former member their own evidence and submissions", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const directory = await mkdtemp(join(tmpdir(), "izvoz-tri-clana-"));
  try {
    const record = await signedRecord();
    expect(record.receipts.length).toBeGreaterThanOrEqual(AUTHORS.length);
    await db.exec(institution);
    await db.exec(NINA_STUDIES);
    await db.exec(
      seed(
        record.documentId,
        [
          ["ana", "join"],
          ["dora", "join"],
          ["nina", "join"],
          ["nina", "leave"],
        ],
        [
          teamSent(TEAM_REQUEST, record.documentId, SHARED_REVISION, MEMBER_TEXT, [
            "ana",
            "dora",
            "nina",
          ]),
          teamSent(LATER_REQUEST, record.documentId, record.receipts.length, LATER_TEXT, [
            "ana",
            "dora",
          ]),
          OWN_SENT,
        ],
      ),
    );
    await storeEvidence(db, record);
    const idOf = await submissionIdOf(db);
    const workerDb = workerOn(db);
    const storage = studentDataExportStorage(directory);
    const members = [
      { who: "ana", exportId: "00000000-0000-4000-8000-0000000007a4", later: true, own: true },
      { who: "dora", exportId: "00000000-0000-4000-8000-0000000007a5", later: true, own: false },
      { who: "nina", exportId: "00000000-0000-4000-8000-0000000007a6", later: false, own: false },
    ];
    for (const { who, exportId } of members) await requestOwnExport(db, exportId, who);
    const pass = await runOwnStudentDataExportPass({
      exports: {
        contents: createStudentDataExportWorker(workerDb).contents,
        ...createOwnStudentDataExportWorker(workerDb),
      },
      storage,
      options: OWN_OPTIONS,
    });
    expect(pass.failures).toEqual([]);

    for (const { who, exportId, later, own } of members) {
      const bytes = await storage.read(exportId);
      const files = unzipStored(bytes);
      const all = textOf(bytes);
      expect(all, who).toContain(MEMBER_TEXT);
      expect(all.includes(LATER_TEXT), who).toBe(later);
      expect(all.includes(idOf(LATER_REQUEST)), who).toBe(later);
      expect(all.includes(OWN_TEXT), who).toBe(own);

      // Own segments with their receipts; every other one as its hash alone. A
      // former member's chain ends with the last segment of the text they have.
      const evidenceNames = [...files.keys()].filter((name) => name.endsWith("evidencija.json"));
      expect(evidenceNames, who).toHaveLength(1);
      const evidenceBytes = files.get(evidenceNames[0]!)!;
      const evidence = JSON.parse(Buffer.from(evidenceBytes).toString("utf8")) as {
        segments: Record<string, unknown>[];
      };
      const shown = record.receipts
        .map((receipt, index) => ({ receipt, index, own: authorOf(index) === who }))
        .filter(({ index }) => later || index < SHARED_REVISION);
      expect(evidence.segments, who).toEqual(
        shown.map(({ receipt, own: mine }) =>
          mine
            ? {
                segmentHash: receipt.payload.segmentHash,
                receipt: { payload: receipt.payload, signature: receipt.signature },
              }
            : { segmentHash: receipt.payload.segmentHash, otherMember: true },
        ),
      );
      // Nothing else in the package tells when or how long another member worked.
      for (const [index, receipt] of record.receipts.entries()) {
        if (authorOf(index) === who) continue;
        expect(all, who).not.toContain(receipt.payload.acceptedAt);
        expect(all, who).not.toContain(receipt.payload.clientTransactionId);
        expect(all, who).not.toContain(receipt.signature.signatureBase64Url);
      }

      const packed: Record<string, Uint8Array> = {
        evidence: evidenceBytes,
        keys: files.get("kljucevi-potvrda.json")!,
      };
      const outcome = await runOwnEvidenceVerify(
        ["--own-evidence", "evidence", "--keys", "keys"],
        async (path) => packed[path] ?? null,
      );
      expect(outcome, who).toMatchObject({ exitCode: 0, problem: null });
    }
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("gives a former member without a submission their own evidence alone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const directory = await mkdtemp(join(tmpdir(), "izvoz-bez-predaje-"));
  try {
    const record = await signedRecord();
    await db.exec(institution);
    await db.exec(NINA_STUDIES);
    // The team submits only after Nina has left.
    await db.exec(
      seed(
        record.documentId,
        [
          ["ana", "join"],
          ["dora", "join"],
          ["nina", "join"],
          ["nina", "leave"],
        ],
        [
          teamSent(LATER_REQUEST, record.documentId, record.receipts.length, LATER_TEXT, [
            "ana",
            "dora",
          ]),
        ],
      ),
    );
    await storeEvidence(db, record);
    const workerDb = workerOn(db);
    const storage = studentDataExportStorage(directory);
    await requestOwnExport(db, OWN_EXPORT, "nina");
    const pass = await runOwnStudentDataExportPass({
      exports: {
        contents: createStudentDataExportWorker(workerDb).contents,
        ...createOwnStudentDataExportWorker(workerDb),
      },
      storage,
      options: OWN_OPTIONS,
    });
    expect(pass.failures).toEqual([]);

    const bytes = await storage.read(OWN_EXPORT);
    const files = unzipStored(bytes);
    const file = (name: string) => files.get(name)!;
    const read = (name: string) => JSON.parse(Buffer.from(file(name)).toString("utf8")) as never;
    // No text and nothing of the later submission.
    expect([...files.keys()].filter((name) => name.startsWith("radovi/"))).toEqual([
      "radovi/001/evidencija.json",
      "radovi/001/rad.json",
    ]);
    expect(textOf(bytes)).not.toContain((await submissionIdOf(db))(LATER_REQUEST));
    expect(read("manifest.json")).toMatchObject({
      works: [
        {
          submissions: [],
          latestVersion: null,
          evidenceFile: "evidencija.json",
          gaps: ["shared_text_not_included", "segments_of_other_members", "history_of_shared_work"],
        },
      ],
    });
    // Ana's segment as its hash, then Nina's own; the chain ends there.
    const [first, own] = record.receipts;
    expect(read("radovi/001/evidencija.json")).toMatchObject({
      segments: [
        { segmentHash: first!.payload.segmentHash, otherMember: true },
        { segmentHash: own!.payload.segmentHash, receipt: { payload: own!.payload } },
      ],
    });
    const packed: Record<string, Uint8Array> = {
      evidence: file("radovi/001/evidencija.json"),
      keys: file("kljucevi-potvrda.json"),
    };
    expect(
      await runOwnEvidenceVerify(
        ["--own-evidence", "evidence", "--keys", "keys"],
        async (path) => packed[path] ?? null,
      ),
    ).toMatchObject({ exitCode: 0, problem: null });
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// R-35: what the attributability answer of the evidence export says. The web
// role reads the holder's work through the export's own reader.
it("exports a team's document with the holder's account on every receipt, whoever sent it", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    const record = await signedRecord();
    await db.exec(institution);
    await db.exec(NINA_STUDIES);
    await db.exec(
      seed(
        record.documentId,
        [
          ["ana", "join"],
          ["dora", "join"],
          ["nina", "join"],
        ],
        [
          teamSent(TEAM_REQUEST, record.documentId, SHARED_REVISION, MEMBER_TEXT, [
            "ana",
            "dora",
            "nina",
          ]),
        ],
      ),
    );
    await storeEvidence(db, record);
    const senders = await db.query<{ who: string }>(
      `SELECT DISTINCT n.who FROM evidence.segment_author a
         JOIN (VALUES ('ana'), ('dora'), ('nina')) AS n (who) ON pg_temp.id(n.who) = a.author_id
        WHERE a.document_id = $1 ORDER BY 1`,
      [record.documentId],
    );
    expect(senders.rows.map((row) => row.who)).toEqual(["ana", "dora", "nina"]);
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const read = await createEvidenceExportReader(withActor)(HOLDER_SESSION, record.documentId);
    if (read.status !== "found") throw new Error(JSON.stringify(read));
    expect(read.source.segments).toHaveLength(record.receipts.length);
    const accounts = read.source.segments.map((segment) => segment.receipt?.payload.principalId);
    expect(new Set(accounts)).toEqual(new Set([record.receipts[0]!.payload.principalId]));
  } finally {
    await db.close();
  }
});
