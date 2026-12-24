-- migrate:up
-- Which submissions of a team's shared document belong to a person's data
-- export (C-23): those made while the person was a member of the team
-- (evidence.team_submission_member, the members at the submission). One rule,
-- app.team_submission_left, for the package the registry office asks for and
-- for the person's own package, so that both hold the same submissions with the
-- same texts, receipts, codes and declarations. A person's individual
-- submissions are unchanged. Existing functions keep their owner and grants.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- True when the submission is of a team's document and the person was not a
-- member of the team when it was submitted. A submission without a team is
-- never left. Called only by the functions below, as their owner.
CREATE FUNCTION app.team_submission_left(p_submission_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM evidence.team_submission t
     WHERE t.submission_id = p_submission_id
       AND NOT EXISTS (SELECT 1 FROM evidence.team_submission_member m
                        WHERE m.submission_id = t.submission_id AND m.member_id = p_user_id))
$$;
REVOKE ALL ON FUNCTION app.team_submission_left(uuid, uuid) FROM PUBLIC;

-- The clerk's package: the submitted texts with their receipts.
CREATE OR REPLACE FUNCTION app.worker_student_data_export_submissions(p_export_id uuid)
RETURNS TABLE (submission_id uuid, assignment_id uuid, revision bigint, requested_at timestamptz,
               body text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.assignment_id, s.revision, s.requested_at, c.body, r.receipt_payload,
         r.payload_digest_sha256, r.signature
    FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN evidence.document_checkpoint c
      ON c.institution_id = q.institution_id AND c.document_id = q.document_id AND c.revision = s.revision
    LEFT JOIN evidence.submission_receipt r
      ON r.submission_id = s.id AND r.institution_id = s.institution_id AND r.principal_id = s.principal_id
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id)
   ORDER BY s.requested_at, s.id
$$;

-- Their confirmation codes.
CREATE OR REPLACE FUNCTION app.worker_student_data_export_confirmation_codes(p_export_id uuid)
RETURNS TABLE (submission_id uuid, code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, c.code
    FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_confirmation_code c
      ON c.submission_id = s.id AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id)
   ORDER BY s.id
$$;

-- The person's own package: which document each submission belongs to.
CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_submission_documents(p_export_id uuid)
RETURNS TABLE (submission_id uuid, document_id text, artifact_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, q.document_id, s.artifact_hash
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id)
   ORDER BY s.id
$$;

-- The declarations the submissions were asked for with.
CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_declarations(p_export_id uuid)
RETURNS TABLE (document_id text, revision bigint, payload_jcs text, content_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.document_id, s.revision, st.payload_jcs, st.content_sha256
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN declaration.statement st
      ON st.id = q.declaration_version_id AND st.institution_id = q.institution_id
     AND st.content_sha256 = q.declaration_sha256 AND st.payload_jcs IS NOT NULL
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id)
   ORDER BY q.document_id, s.revision, s.id
$$;

-- The person's works. A team's shared document whose holder left the team is
-- listed only for the submissions that are theirs, without its last saved
-- version (app.team_document_left, 20261223380000).
CREATE OR REPLACE FUNCTION app.own_student_data_export_documents(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, document_id text, document_kind text, latest_revision bigint, latest_body text,
               latest_saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.assignment_id, d.id, d.document_kind, c.revision, c.body, c.created_at
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.project p
      ON p.institution_id = x.institution_id AND p.principal_id = x.student_id AND p.assignment_id IS NOT NULL
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    CROSS JOIN LATERAL (SELECT app.team_document_left(p.assignment_id, x.student_id) AS gone) l
    LEFT JOIN LATERAL (
      SELECT k.revision, k.body, k.created_at FROM evidence.document_checkpoint k
       WHERE NOT l.gone AND k.document_id = d.id AND k.institution_id = d.institution_id
       ORDER BY k.revision DESC LIMIT 1) c ON true
   WHERE NOT l.gone OR EXISTS (
      SELECT 1 FROM evidence.submission s
        JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
       WHERE q.document_id = d.id AND s.institution_id = d.institution_id AND s.principal_id = d.principal_id
         AND NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id))
   ORDER BY p.assignment_id, d.id
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.worker_student_data_export_submissions(p_export_id uuid)
RETURNS TABLE (submission_id uuid, assignment_id uuid, revision bigint, requested_at timestamptz,
               body text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.assignment_id, s.revision, s.requested_at, c.body, r.receipt_payload,
         r.payload_digest_sha256, r.signature
    FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN evidence.document_checkpoint c
      ON c.institution_id = q.institution_id AND c.document_id = q.document_id AND c.revision = s.revision
    LEFT JOIN evidence.submission_receipt r
      ON r.submission_id = s.id AND r.institution_id = s.institution_id AND r.principal_id = s.principal_id
   WHERE NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.requested_at, s.id
$$;

CREATE OR REPLACE FUNCTION app.worker_student_data_export_confirmation_codes(p_export_id uuid)
RETURNS TABLE (submission_id uuid, code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, c.code
    FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_confirmation_code c
      ON c.submission_id = s.id AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
   WHERE NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.id
$$;

CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_submission_documents(p_export_id uuid)
RETURNS TABLE (submission_id uuid, document_id text, artifact_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, q.document_id, s.artifact_hash
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_document_left(s.assignment_id, x.student_id)
   ORDER BY s.id
$$;

CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_declarations(p_export_id uuid)
RETURNS TABLE (document_id text, revision bigint, payload_jcs text, content_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.document_id, s.revision, st.payload_jcs, st.content_sha256
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN declaration.statement st
      ON st.id = q.declaration_version_id AND st.institution_id = q.institution_id
     AND st.content_sha256 = q.declaration_sha256 AND st.payload_jcs IS NOT NULL
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_document_left(s.assignment_id, x.student_id)
   ORDER BY q.document_id, s.revision, s.id
$$;

CREATE OR REPLACE FUNCTION app.own_student_data_export_documents(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, document_id text, document_kind text, latest_revision bigint, latest_body text,
               latest_saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.assignment_id, d.id, d.document_kind, c.revision, c.body, c.created_at
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.project p
      ON p.institution_id = x.institution_id AND p.principal_id = x.student_id AND p.assignment_id IS NOT NULL
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    LEFT JOIN LATERAL (
      SELECT k.revision, k.body, k.created_at FROM evidence.document_checkpoint k
       WHERE k.document_id = d.id AND k.institution_id = d.institution_id
       ORDER BY k.revision DESC LIMIT 1) c ON true
   -- The holder of a team's shared document who left the team has it no more (C-23).
   WHERE NOT app.team_document_left(p.assignment_id, x.student_id)
   ORDER BY p.assignment_id, d.id
$$;

-- squawk-ignore ban-drop-function
DROP FUNCTION app.team_submission_left(uuid, uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
