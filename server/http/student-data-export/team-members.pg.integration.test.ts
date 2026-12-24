// C-23 on a real database, through both worker passes: a submission of a
// team's shared document belongs to a person's data export only if it was made
// while they were a member. Ana's team submitted the document while Ana was a
// member and again after Ana had left; Ana also submitted a work of their own.
// The package the registry office asked for and Ana's own package hold the
// same two submissions with their texts, never the later one, and neither
// pass fails. All persons, texts and references are invented.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import {
  LABELS,
  ORIGIN as RECEIPT_ORIGIN,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import {
  createOwnStudentDataExportWorker,
  createStudentDataExportWorker,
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

const SEED = `
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-0000000007b1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-0000000007b1', pg_temp.id(e.who), e.action,
       pg_temp.id(e.who), 'student'
  FROM (VALUES (1, 'ana', 'join'), (2, 'dora', 'join'), (3, 'ana', 'leave')) AS e (n, who, action) ORDER BY e.n;

CREATE TEMP TABLE sent AS
SELECT s.*, a.current_version AS version, v.due_at
  FROM (VALUES ('${TEAM_REQUEST}'::uuid, 'z1', 'p-team', 'doc-team', 1, 1, '${MEMBER_TEXT}', '{ana,dora}'::text[]),
               ('${LATER_REQUEST}'::uuid, 'z1', 'p-team', 'doc-team', 2, 2, '${LATER_TEXT}', '{dora}'::text[]),
               ('${OWN_REQUEST}'::uuid, 'z2', 'p-own', 'doc-own', 1, 1, '${OWN_TEXT}', NULL)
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
VALUES ('doc-team', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-0000000007b1', pg_temp.id('ana'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT DISTINCT document, pg_temp.id('fak_a'), 0, NULL::bigint, pg_temp.id('ana'), encode(sha256('nula'), 'hex') FROM sent;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT document, pg_temp.id('fak_a'), revision, revision - 1, pg_temp.id('ana'),
       encode(sha256(convert_to(body, 'UTF8')), 'hex') FROM sent ORDER BY document, revision;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT document, pg_temp.id('fak_a'), revision, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), now() FROM sent;
${submit(TEAM_REQUEST)}${submit(LATER_REQUEST)}${submit(OWN_REQUEST)}INSERT INTO evidence.team_submission (submission_id, institution_id, assignment_id, team_id, submitted_by, submitted_at)
SELECT s.id, s.institution_id, s.assignment_id, '00000000-0000-4000-8000-0000000007b1', pg_temp.id('dora'), s.requested_at
  FROM evidence.submission s JOIN sent ON sent.request_id = s.submission_request_id WHERE sent.members IS NOT NULL;
INSERT INTO evidence.team_submission_member (submission_id, member_id, institution_id, confirmed_at)
SELECT s.id, pg_temp.id(m), s.institution_id, s.requested_at
  FROM evidence.submission s JOIN sent ON sent.request_id = s.submission_request_id CROSS JOIN unnest(sent.members) AS m;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
`;

/** Every file of the package as one text. */
const textOf = (bytes: Uint8Array): string =>
  [...unzipStored(bytes).values()].map((file) => Buffer.from(file).toString("utf8")).join("\n");

it("puts only the submissions of a person's time in the team in both packages", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const directory = await mkdtemp(join(tmpdir(), "izvoz-tim-"));
  try {
    await db.exec(institution);
    await db.exec(SEED);
    const workerDb = {
      query: (text: string, values?: unknown[]) =>
        exclusive(db, async () => {
          await db.exec("SET LOCAL ROLE ductus_worker");
          try {
            return await db.query(text, values ?? []);
          } finally {
            await db.exec("RESET ROLE");
          }
        }),
    } as never;
    const worker = createStudentDataExportWorker(workerDb);
    const storage = studentDataExportStorage(directory);
    const submissionIds = await db.query<{ request: string; id: string }>(
      `SELECT submission_request_id::text AS request, id::text AS id FROM evidence.submission
        WHERE submission_request_id IN (SELECT request_id FROM sent)`,
    );
    const idOf = (request: string) => submissionIds.rows.find((row) => row.request === request)!.id;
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
    await db.query(
      `INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                            approved_at, job_ref, source, self_token_hash)
       VALUES ($1, pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('ana'), 'aai', now(), 'self', 'self',
               sha256('izmisljeni-token'))`,
      [OWN_EXPORT],
    );
    const ownPass = await runOwnStudentDataExportPass({
      exports: { contents: worker.contents, ...createOwnStudentDataExportWorker(workerDb) },
      storage,
      options: {
        origin: RECEIPT_ORIGIN,
        receiptLabels: LABELS,
        docxLabels: WORK_DOCX_LABELS,
        convertPdf: null,
        readme: "Izmišljena obavijest paketa.",
        citationsNotPrinted: "Izmišljena oznaka o navodima.",
      },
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
