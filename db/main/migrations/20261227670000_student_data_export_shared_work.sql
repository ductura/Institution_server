-- migrate:up
-- A team's shared document in a person's data export (C-23): the shared text
-- and the person's own contribution, nothing about how the others worked.
--  * Submissions: every member at the submission gets it, not only the holder
--    of the document, by one rule for the registry office's package and for the
--    person's own (app.student_data_export_submission_ids).
--  * The declaration carries the answers of the one who submitted, so only
--    their own package has it.
--  * Evidence: receipts only of the segments the person wrote. A segment of
--    another member is present as its hash alone, which the chain of the
--    person's own receipts needs, with nothing on when or how it was written.
--  * A person who left the team keeps what was made while they were a member:
--    the submissions, and their own segments also when no submission stands,
--    without the text and without anything made later.
-- Individual works are unchanged. Existing functions keep owner and grants;
-- the one whose result changes is created again with the same grant.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- The teams whose shared document the person works on now, as
-- app.actor_shared_document_teams, for the subject of the export. Like the two
-- functions below, it takes the export alone: the institution and the person
-- come from app.student_data_export_subject, never from the caller.
CREATE FUNCTION app.student_shared_document_teams(p_export_id uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(l.team_id), '{}'::uuid[])
    FROM (
      SELECT DISTINCT ON (e.assignment_id) e.assignment_id, e.student_id, e.team_id, e.action
        FROM app.student_data_export_subject(p_export_id) x
        JOIN institution.work_team_member_event e
          ON e.student_id = x.student_id AND e.institution_id = x.institution_id
       ORDER BY e.assignment_id, e.seq DESC) l
   WHERE l.action = 'join' AND app.shared_document_team_of(l.assignment_id, l.student_id) = l.team_id
$$;
REVOKE ALL ON FUNCTION app.student_shared_document_teams(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.student_shared_document_teams(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The standing submissions of a person's data export: their own, and those of
-- a team's document made while they were a member of the team. Called only by
-- the functions below, as their owner.
CREATE FUNCTION app.student_data_export_submission_ids(p_export_id uuid)
RETURNS TABLE (submission_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.submission s ON s.institution_id = x.institution_id AND s.principal_id = x.student_id
   WHERE NOT evidence.submission_withdrawn(s.id) AND NOT app.team_submission_left(s.id, x.student_id)
  UNION
  SELECT m.submission_id FROM app.student_data_export_subject(p_export_id) x
    JOIN evidence.team_submission_member m ON m.institution_id = x.institution_id AND m.member_id = x.student_id
   WHERE NOT evidence.submission_withdrawn(m.submission_id)
$$;
REVOKE ALL ON FUNCTION app.student_data_export_submission_ids(uuid) FROM PUBLIC;

-- The documents of the person's own package: their own, and the shared document
-- of every team they are in now, have a submission with or wrote in. team_id is
-- NULL for an individual work; member_now is false for a team the person left;
-- kept_revision is the last revision submitted with them.
CREATE FUNCTION app.student_data_export_document_ids(p_export_id uuid)
RETURNS TABLE (document_id text, assignment_id uuid, team_id uuid, holder boolean, member_now boolean,
               kept_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH x AS MATERIALIZED (
    SELECT e.institution_id, e.student_id FROM app.student_data_export_subject(p_export_id) e
  ), kept AS MATERIALIZED (
    SELECT q.document_id, max(s.revision) AS revision
      FROM x CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
      JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
      JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
     GROUP BY q.document_id
  ), teams AS MATERIALIZED (
    SELECT u.team_id FROM pg_catalog.unnest(app.student_shared_document_teams(p_export_id)) u (team_id)
  ), own AS (
    SELECT d.id AS document_id, p.assignment_id, t.team_id,
           NOT app.team_document_left(p.assignment_id, x.student_id) AS member_now
      FROM x
      JOIN evidence.project p ON p.institution_id = x.institution_id AND p.principal_id = x.student_id
      JOIN evidence.document d
        ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
      LEFT JOIN evidence.team_document t ON t.document_id = d.id AND t.institution_id = d.institution_id
     WHERE p.assignment_id IS NOT NULL
  ), shared AS (
    SELECT t.document_id FROM teams JOIN evidence.team_document t ON t.team_id = teams.team_id
    UNION
    SELECT kept.document_id FROM kept
    UNION
    SELECT a.document_id FROM x
      JOIN evidence.segment_author a ON a.author_id = x.student_id AND a.institution_id = x.institution_id
  )
  SELECT o.document_id, o.assignment_id, o.team_id, true, o.member_now, k.revision
    FROM x CROSS JOIN own o LEFT JOIN kept k ON k.document_id = o.document_id
   WHERE o.member_now OR k.revision IS NOT NULL
      OR EXISTS (
           SELECT 1 FROM evidence.package pk
             JOIN evidence.segment g ON g.evidence_package_id = pk.id AND g.institution_id = pk.institution_id
             LEFT JOIN evidence.segment_author a
               ON a.segment_id = g.id AND a.evidence_package_id = g.evidence_package_id
              AND a.institution_id = g.institution_id
            WHERE pk.document_id = o.document_id AND pk.institution_id = x.institution_id
              AND pk.principal_id = x.student_id AND coalesce(a.author_id, g.principal_id) = x.student_id)
  UNION ALL
  SELECT t.document_id, t.assignment_id, t.team_id, false,
         EXISTS (SELECT 1 FROM teams WHERE teams.team_id = t.team_id), k.revision
    FROM x CROSS JOIN shared h
    JOIN evidence.team_document t
      ON t.document_id = h.document_id AND t.institution_id = x.institution_id AND t.holder_id <> x.student_id
    LEFT JOIN kept k ON k.document_id = t.document_id
$$;
REVOKE ALL ON FUNCTION app.student_data_export_document_ids(uuid) FROM PUBLIC;

-- The clerk's package: the submitted texts with their receipts.
CREATE OR REPLACE FUNCTION app.worker_student_data_export_submissions(p_export_id uuid)
RETURNS TABLE (submission_id uuid, assignment_id uuid, revision bigint, requested_at timestamptz,
               body text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.assignment_id, s.revision, s.requested_at, c.body, r.receipt_payload,
         r.payload_digest_sha256, r.signature
    FROM app.student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN evidence.document_checkpoint c
      ON c.institution_id = q.institution_id AND c.document_id = q.document_id AND c.revision = s.revision
    LEFT JOIN evidence.submission_receipt r
      ON r.submission_id = s.id AND r.institution_id = s.institution_id AND r.principal_id = s.principal_id
   ORDER BY s.requested_at, s.id
$$;

-- Their confirmation codes.
CREATE OR REPLACE FUNCTION app.worker_student_data_export_confirmation_codes(p_export_id uuid)
RETURNS TABLE (submission_id uuid, code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, c.code
    FROM app.student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_confirmation_code c
      ON c.submission_id = s.id AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
   ORDER BY s.id
$$;

-- The person's own package: which document each submission belongs to.
CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_submission_documents(p_export_id uuid)
RETURNS TABLE (submission_id uuid, document_id text, artifact_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, q.document_id, s.artifact_hash
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   ORDER BY s.id
$$;

-- The declarations the submissions were asked for with.
CREATE OR REPLACE FUNCTION app.worker_own_student_data_export_declarations(p_export_id uuid)
RETURNS TABLE (document_id text, revision bigint, payload_jcs text, content_sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.document_id, s.revision, st.payload_jcs, st.content_sha256
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN declaration.statement st
      ON st.id = q.declaration_version_id AND st.institution_id = q.institution_id
     AND st.content_sha256 = q.declaration_sha256 AND st.payload_jcs IS NOT NULL
   WHERE s.principal_id = x.student_id
   ORDER BY q.document_id, s.revision, s.id
$$;

-- The person's works, with the shared document of a team for each member. For a
-- team the person left it is listed only for the submissions and segments that
-- are theirs, without its last saved version.
CREATE OR REPLACE FUNCTION app.own_student_data_export_documents(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, document_id text, document_kind text, latest_revision bigint, latest_body text,
               latest_saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.assignment_id, d.id, d.document_kind, c.revision, c.body, c.created_at
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_document_ids(p_export_id) l
    JOIN evidence.document d ON d.id = l.document_id AND d.institution_id = x.institution_id
    LEFT JOIN LATERAL (
      SELECT k.revision, k.body, k.created_at FROM evidence.document_checkpoint k
       WHERE l.member_now AND k.document_id = d.id AND k.institution_id = d.institution_id
       ORDER BY k.revision DESC LIMIT 1) c ON true
   ORDER BY l.assignment_id, d.id
$$;

-- The evidence of the person's writing: for an individual work, as before, only
-- while it has no submission; for a team's document always, since the person's
-- own receipts are in no other file. A receipt is returned only with a segment
-- of the person; a segment without a recorded author is from before the team
-- and so the holder's. A person who left gets the hashes of the others up to
-- the last segment that is theirs or was submitted with them.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.worker_own_student_data_export_evidence(uuid);
CREATE FUNCTION app.worker_own_student_data_export_evidence(p_export_id uuid)
RETURNS TABLE (document_id text, evidence_package_id text, evidence_domain_id uuid, segment_hash text,
               receipt_payload text, signature jsonb, own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id, pk.id, pk.evidence_domain_id, sg.segment_hash, r.receipt_payload, r.signature, sg.own
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_document_ids(p_export_id) l
    JOIN evidence.document d ON d.id = l.document_id AND d.institution_id = x.institution_id
    JOIN LATERAL (
      SELECT k.id, k.evidence_domain_id FROM evidence.package k
       WHERE k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
       ORDER BY k.created_at, k.id LIMIT 1) pk ON true
    JOIN LATERAL (
      SELECT o.*, max(o.sequence_from) FILTER (WHERE o.own OR o.submitted) OVER () AS last_shared
        FROM (
          SELECT g.id, g.segment_hash, g.sequence_from,
                 l.team_id IS NULL OR coalesce(a.author_id, g.principal_id) = x.student_id AS own,
                 l.kept_revision IS NOT NULL AND coalesce(a.revision, 0) <= l.kept_revision AS submitted
            FROM evidence.segment g
            LEFT JOIN evidence.segment_author a
              ON a.segment_id = g.id AND a.evidence_package_id = g.evidence_package_id
             AND a.institution_id = g.institution_id
           WHERE g.evidence_package_id = pk.id AND g.institution_id = d.institution_id) o) sg
      ON l.member_now OR sg.sequence_from <= sg.last_shared
    LEFT JOIN LATERAL (
      SELECT y.receipt_payload, y.signature FROM evidence.receipt y
       WHERE sg.own AND y.segment_id = sg.id AND y.evidence_package_id = pk.id
         AND y.institution_id = d.institution_id AND y.status = 'signed'
       ORDER BY y.created_at, y.id LIMIT 1) r ON true
   WHERE l.team_id IS NOT NULL OR l.kept_revision IS NULL
   ORDER BY d.id, sg.sequence_from
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_evidence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_evidence(uuid) TO ductus_worker;

-- What the package says about each shared document: whether the person holds it
-- and whether, for a member of the team, it has a standing submission made
-- without them, which the package does not contain.
CREATE FUNCTION app.worker_own_student_data_export_team_works(p_export_id uuid)
RETURNS TABLE (document_id text, holder boolean, submission_left_out boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.document_id, l.holder,
         l.member_now AND EXISTS (
           SELECT 1 FROM evidence.submission_request q
             JOIN evidence.submission s ON s.submission_request_id = q.id AND s.institution_id = q.institution_id
            WHERE q.document_id = l.document_id AND q.institution_id = x.institution_id
              AND NOT evidence.submission_withdrawn(s.id)
              AND s.id NOT IN (SELECT k.submission_id
                                 FROM app.student_data_export_submission_ids(p_export_id) k))
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_document_ids(p_export_id) l
   WHERE l.team_id IS NOT NULL
   ORDER BY l.document_id
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_team_works(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_team_works(uuid) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

DROP FUNCTION app.worker_own_student_data_export_team_works(uuid);
DROP FUNCTION app.worker_own_student_data_export_evidence(uuid);
CREATE FUNCTION app.worker_own_student_data_export_evidence(p_export_id uuid)
RETURNS TABLE (document_id text, evidence_package_id text, evidence_domain_id uuid, segment_hash text,
               receipt_payload text, signature jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id, pk.id, pk.evidence_domain_id, sg.segment_hash, r.receipt_payload, r.signature
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.project p
      ON p.institution_id = x.institution_id AND p.principal_id = x.student_id AND p.assignment_id IS NOT NULL
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    JOIN LATERAL (
      SELECT k.id, k.evidence_domain_id FROM evidence.package k
       WHERE k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
       ORDER BY k.created_at, k.id LIMIT 1) pk ON true
    JOIN evidence.segment sg ON sg.evidence_package_id = pk.id AND sg.institution_id = d.institution_id
    LEFT JOIN LATERAL (
      SELECT y.receipt_payload, y.signature FROM evidence.receipt y
       WHERE y.segment_id = sg.id AND y.evidence_package_id = sg.evidence_package_id
         AND y.institution_id = sg.institution_id AND y.status = 'signed'
       ORDER BY y.created_at, y.id LIMIT 1) r ON true
   WHERE NOT EXISTS (
     SELECT 1 FROM evidence.submission s
       JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
      WHERE s.institution_id = d.institution_id AND s.principal_id = d.principal_id AND q.document_id = d.id
        AND NOT evidence.submission_withdrawn(s.id))
     AND NOT app.team_document_left(p.assignment_id, x.student_id)
   ORDER BY d.id, sg.sequence_from
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_evidence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_evidence(uuid) TO ductus_worker;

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

DROP FUNCTION app.student_data_export_document_ids(uuid);
DROP FUNCTION app.student_data_export_submission_ids(uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.student_shared_document_teams(uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
