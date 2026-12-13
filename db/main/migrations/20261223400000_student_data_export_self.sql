-- migrate:up
-- NF-S-IZVOZ-SVE-SRV: the export of all of a person's own works, asked for by
-- the person themselves (student.data-exports.post), beside the export the
-- registry office asks for (SRV-1307). The same table, states, storage, link
-- and download: a self export is recorded already approved (the AAI session is
-- the identity check, there is no clerk and no administrator), the worker
-- builds its package and marks it ready, and the person downloads it once
-- through student.data-export.get within 24 hours.
--
-- The link: the server makes the token, hands it to the person in the answer
-- of the request only, and this table keeps its SHA-256 in self_token_hash
-- while the export is approved; when the package is ready the hash moves to
-- token_hash, so the download (app.consume_student_data_export) is the same
-- as for a clerk's export. The token itself is never stored.
--
-- Limits: one open export per person (the existing open index; a clerk's
-- open export counts too) and at most 3 own requests within 24 hours.
--
-- An own export the worker cannot finish (no origin or storage configured,
-- a package it keeps refusing, the worker stopped) must not hold the open
-- slot for ever, neither against the person nor against the registry office:
-- an approved self export older than one hour expires, with its link hash
-- cleared. The worker's expiry step does it, and each request (the person's
-- own and the registry office's) does it for that person first, so it holds
-- even while no worker runs.
--
--   app.student_data_export.source                 'clerk' (every earlier row) or 'self'
--   app.student_data_export.self_token_hash        the link of an approved self export
--   app.request_own_student_data_export            ductus_app: the person asks
--   app.worker_own_student_data_exports_to_prepare ductus_worker: approved self exports
--   app.worker_mark_own_student_data_export_ready  ductus_worker: approved -> ready
--   app.own_student_data_export_subject            private: the person of an approved self export
--   app.own_student_data_export_documents          private: the person's works and their last saved version
--   app.worker_own_student_data_export_works            ductus_worker: the works as the archive names them
--   app.worker_own_student_data_export_submission_documents  ductus_worker: the work of each submission
--   app.worker_own_student_data_export_declarations     ductus_worker: the confirmed declaration of each submission
--   app.worker_own_student_data_export_evidence         ductus_worker: the evidence receipts of a work never submitted
--   app.worker_own_student_data_export_keys             ductus_worker: the institution's receipt keys
--
-- The clerk's worker steps (to_prepare, mark_ready) now take clerk exports
-- only; a self export never goes to the delivery channel. Every read takes
-- only the export id and only while that self export is approved; the person
-- comes from the export row. Nothing reads the work history, an intermediate
-- version or a time per change (PRODUCT §5 rule 7, §9): only the submitted
-- revisions, the last saved version of a work never submitted and the
-- evidence receipts.
--
-- Errors carry no input: ZD401 no session, ZD404 no such export, ZD409 an
-- open export or the wrong state, ZD422 invalid input, ZD429 the daily limit.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

ALTER TABLE app.student_data_export
  ADD COLUMN source text NOT NULL DEFAULT 'clerk' CHECK (source IN ('clerk', 'self')),
  ADD COLUMN self_token_hash bytea CHECK (octet_length(self_token_hash) = 32);

-- A self export: the person requested for themselves, it starts approved
-- without an approver (approved_at and job_ref still set, so the clerk's
-- columns keep their meaning), and only an approved one holds its link hash.
-- Each dropped check is replaced in the same transaction by one that keeps
-- it for every clerk's row; the table is small and only this migration runs
-- on it, so the checks and indexes are built at once.
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_check2;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_check3;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_requester_check
  CHECK (CASE WHEN source = 'self' THEN requested_by = student_id ELSE requested_by <> student_id END);
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_approver_check
  CHECK (CASE WHEN source = 'self' THEN status <> 'requested' AND approved_by IS NULL
              ELSE (status = 'requested') = (approved_by IS NULL) END);
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_approval_check
  CHECK (CASE WHEN source = 'self' THEN approved_at IS NOT NULL AND job_ref IS NOT NULL
              ELSE num_nonnulls(approved_by, approved_at, job_ref) IN (0, 3) END);
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_self_link_check
  CHECK ((source = 'self' AND status = 'approved') = (self_token_hash IS NOT NULL));
-- A self export that expired before it was ready never had a ready time.
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_check4;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_ready_check
  CHECK ((status IN ('requested', 'approved')) = (ready_at IS NULL)
         OR (source = 'self' AND status = 'expired' AND ready_at IS NULL));
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX student_data_export_self_token_idx ON app.student_data_export (self_token_hash)
  WHERE self_token_hash IS NOT NULL;
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX student_data_export_self_day_idx ON app.student_data_export (institution_id, student_id, requested_at)
  WHERE source = 'self';

-- Only forward, as before, and an approved self export may also expire; the
-- source never changes and the link hash of a self export may only be cleared.
CREATE OR REPLACE FUNCTION app.student_data_export_forward_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF ((OLD.status, NEW.status) NOT IN (('requested', 'approved'), ('approved', 'ready'), ('ready', 'downloaded'),
                                       ('ready', 'expired'))
      AND NOT (OLD.source = 'self' AND OLD.status = 'approved' AND NEW.status = 'expired'))
     OR (NEW.id, NEW.institution_id, NEW.student_id, NEW.requested_by, NEW.requested_at, NEW.identity_check_ref,
         NEW.source)
        IS DISTINCT FROM (OLD.id, OLD.institution_id, OLD.student_id, OLD.requested_by, OLD.requested_at,
                          OLD.identity_check_ref, OLD.source)
     OR (OLD.status <> 'requested'
         AND (NEW.approved_by, NEW.approved_at, NEW.job_ref) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at, OLD.job_ref))
     OR (OLD.status = 'ready' AND (NEW.ready_at, NEW.expires_at) IS DISTINCT FROM (OLD.ready_at, OLD.expires_at))
     OR (NEW.self_token_hash IS NOT NULL AND NEW.self_token_hash IS DISTINCT FROM OLD.self_token_hash)
  THEN
    RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEW;
END
$$;

-- An approved self export older than one hour expires and loses its link
-- hash: one person's (p_institution_id, p_student_id) or, both null, every
-- one. A private step of the requests and of the worker's expiry; no grant.
-- Returns how many expired.
CREATE FUNCTION app.expire_stale_own_student_data_exports(p_institution_id uuid, p_student_id uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE app.student_data_export e SET status = 'expired', expired_at = pg_catalog.now(), self_token_hash = NULL
   WHERE e.source = 'self' AND e.status = 'approved' AND e.approved_at <= pg_catalog.now() - interval '1 hour'
     AND ((p_institution_id IS NULL AND p_student_id IS NULL)
          OR (e.institution_id = p_institution_id AND e.student_id = p_student_id));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;

-- The person of the session asks for the package of their own works, with
-- the SHA-256 of the link's token the server made. One open export at a time
-- (ZD409, also when the registry office's export is open) and at most 3 own
-- requests within 24 hours (ZD429). The institution and the person come from
-- the session only.
CREATE FUNCTION app.request_own_student_data_export(p_token_hash bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_at timestamptz := pg_catalog.now();
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF p_token_hash IS NULL OR pg_catalog.octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- An own export the worker could not finish within the hour no longer holds the slot.
  PERFORM app.expire_stale_own_student_data_exports(v_institution, v_user);
  IF EXISTS (SELECT 1 FROM app.student_data_export e
              WHERE e.institution_id = v_institution AND e.student_id = v_user
                AND e.status IN ('requested', 'approved', 'ready')) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM app.student_data_export e
       WHERE e.institution_id = v_institution AND e.student_id = v_user AND e.source = 'self'
         AND e.requested_at > v_at - interval '24 hours') >= 3 THEN
    RAISE EXCEPTION 'too many' USING ERRCODE = 'ZD429';
  END IF;
  INSERT INTO app.student_data_export (institution_id, student_id, status, requested_by, requested_at,
                                       identity_check_ref, approved_at, job_ref, source, self_token_hash)
  VALUES (v_institution, v_user, 'approved', v_user, v_at, 'aai', v_at, 'self', 'self', p_token_hash)
  ON CONFLICT (institution_id, student_id) WHERE status IN ('requested', 'approved', 'ready') DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    -- A concurrent request of the same person won the open slot.
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_id;
END
$$;

-- The registry office's request, as 20261210100000 made it, first lets a
-- stale own export of the person expire, so it never blocks the registry office.
CREATE OR REPLACE FUNCTION app.request_student_data_export(p_student_id uuid, p_identity_verified boolean,
  p_identity_check_ref text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM app.student_data_export_actor();
  IF NOT v_actor.is_clerk OR v_actor.is_admin THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_student_id IS NULL OR p_identity_verified IS NOT TRUE OR p_identity_check_ref IS NULL
     OR pg_catalog.char_length(p_identity_check_ref) > 120
     OR p_identity_check_ref <> pg_catalog.btrim(p_identity_check_ref)
     OR NOT coalesce(institution.is_plain_label(p_identity_check_ref), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_student_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM identity.user_account u WHERE u.id = p_student_id AND u.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM app.expire_stale_own_student_data_exports(v_actor.institution_id, p_student_id);
  INSERT INTO app.student_data_export (institution_id, student_id, requested_by, identity_check_ref)
  VALUES (v_actor.institution_id, p_student_id, v_actor.user_id, p_identity_check_ref)
  ON CONFLICT (institution_id, student_id) WHERE status IN ('requested', 'approved', 'ready') DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_id;
END
$$;

-- The worker's expiry: every ready link past its 24 hours, as before, and
-- every own export left approved for more than an hour. Returns how many.
CREATE OR REPLACE FUNCTION app.worker_expire_student_data_exports() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE app.student_data_export e SET status = 'expired', expired_at = pg_catalog.now(), token_hash = NULL
   WHERE e.status = 'ready' AND e.expires_at <= pg_catalog.now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count + app.expire_stale_own_student_data_exports(NULL, NULL);
END
$$;

-- The clerk's job: approved clerk exports only (a self export has no delivery).
CREATE OR REPLACE FUNCTION app.worker_student_data_exports_to_prepare()
RETURNS TABLE (export_id uuid, institution_id uuid, student_id uuid, job_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id, e.institution_id, e.student_id, e.job_ref
    FROM app.student_data_export e
   WHERE e.status = 'approved' AND e.source = 'clerk'
   ORDER BY e.approved_at, e.id
$$;

CREATE OR REPLACE FUNCTION app.worker_mark_student_data_export_ready(p_export_id uuid, p_token_hash bytea)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_source text;
  v_at timestamptz := pg_catalog.now();
BEGIN
  IF p_export_id IS NULL OR p_token_hash IS NULL OR pg_catalog.octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT e.status, e.source INTO v_status, v_source FROM app.student_data_export e WHERE e.id = p_export_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- A self export keeps the link the person already holds.
  IF v_status <> 'approved' OR v_source <> 'clerk' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE app.student_data_export e SET status = 'ready', token_hash = p_token_hash, ready_at = v_at,
         expires_at = v_at + interval '24 hours'
   WHERE e.id = p_export_id;
  RETURN v_at + interval '24 hours';
END
$$;

-- The self job: the approved self exports, oldest first.
CREATE FUNCTION app.worker_own_student_data_exports_to_prepare()
RETURNS TABLE (export_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id FROM app.student_data_export e
   WHERE e.status = 'approved' AND e.source = 'self'
   ORDER BY e.approved_at, e.id
$$;

-- The package of an approved self export is stored: the export is ready and
-- the link the person holds starts its 24 hours. Returns when it expires.
CREATE FUNCTION app.worker_mark_own_student_data_export_ready(p_export_id uuid) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row app.student_data_export;
  v_at timestamptz := pg_catalog.now();
BEGIN
  IF p_export_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM app.student_data_export e WHERE e.id = p_export_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_row.status <> 'approved' OR v_row.source <> 'self' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE app.student_data_export e SET status = 'ready', token_hash = v_row.self_token_hash, self_token_hash = NULL,
         ready_at = v_at, expires_at = v_at + interval '24 hours'
   WHERE e.id = p_export_id;
  RETURN v_at + interval '24 hours';
END
$$;

-- The person of an approved self export; another state, a clerk's export, an
-- unknown id or none gives no row, so a read never reaches anyone.
CREATE FUNCTION app.own_student_data_export_subject(p_export_id uuid)
RETURNS TABLE (institution_id uuid, student_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.institution_id, e.student_id
    FROM app.student_data_export e
   WHERE e.id = p_export_id AND e.status = 'approved' AND e.source = 'self'
$$;

REVOKE ALL ON FUNCTION app.expire_stale_own_student_data_exports(uuid, uuid),
  app.request_own_student_data_export(bytea), app.worker_own_student_data_exports_to_prepare(),
  app.worker_mark_own_student_data_export_ready(uuid), app.own_student_data_export_subject(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_own_student_data_export(bytea) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_exports_to_prepare(),
  app.worker_mark_own_student_data_export_ready(uuid) TO ductus_worker;
GRANT EXECUTE ON FUNCTION app.own_student_data_export_subject(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The person's works: one document per project of an assignment (as the
-- archive), with its last saved version (the newest checkpoint) only. A team's
-- shared document whose holder left the team is no longer the holder's
-- (app.team_document_left, 20261223380000), as on every submission path.
CREATE FUNCTION app.own_student_data_export_documents(p_export_id uuid)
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

-- The work (document) and the submitted artefact's hash of each submission
-- that stands; the text and receipt come from worker_student_data_export_submissions.
CREATE FUNCTION app.worker_own_student_data_export_submission_documents(p_export_id uuid)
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

-- The declaration bound to each submission that stands: the statement its
-- request pinned (declaration_version_id) with the hash the request recorded,
-- as declaration.bound_declaration_of reads it; a submission made without a
-- bound declaration has none, a draft or a stale statement never leaves.
CREATE FUNCTION app.worker_own_student_data_export_declarations(p_export_id uuid)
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

-- The evidence of each work never submitted (no submission that stands): the
-- segments of the person's own first package, in order, each with its first
-- signed receipt. Only hashes and receipts, never a segment's payload.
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

-- The public receipt keys of the person's institution, to check every
-- signature in the package offline (the public check shows the same keys).
CREATE FUNCTION app.worker_own_student_data_export_keys(p_export_id uuid)
RETURNS TABLE (key_id text, key_version text, evidence_domain_id uuid, key_base64url text, valid_from timestamptz,
               valid_to timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT k.key_id, k.key_version, k.evidence_domain_id, k.key_base64url, k.valid_from, k.valid_to, k.revoked_at
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN evidence.signing_key k
      ON k.institution_id = x.institution_id AND k.purpose = 'receipt' AND k.algorithm = 'Ed25519'
   ORDER BY k.key_id, k.key_version
$$;

REVOKE ALL ON FUNCTION app.own_student_data_export_documents(uuid),
  app.worker_own_student_data_export_submission_documents(uuid),
  app.worker_own_student_data_export_declarations(uuid), app.worker_own_student_data_export_evidence(uuid),
  app.worker_own_student_data_export_keys(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_student_data_export_documents(uuid) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_submission_documents(uuid),
  app.worker_own_student_data_export_declarations(uuid), app.worker_own_student_data_export_evidence(uuid),
  app.worker_own_student_data_export_keys(uuid) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The works as the archive names them: course, academic year and the
-- assignment's current title, with the last saved version.
CREATE FUNCTION app.worker_own_student_data_export_works(p_export_id uuid)
RETURNS TABLE (document_id text, document_kind text, assignment_id uuid, title text, course_name text,
               academic_year text, latest_revision bigint, latest_body text, latest_saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT w.document_id, w.document_kind, a.id, v.title, c.name, c.academic_year, w.latest_revision, w.latest_body,
         w.latest_saved_at
    FROM app.own_student_data_export_subject(p_export_id) x
    CROSS JOIN LATERAL app.own_student_data_export_documents(p_export_id) w
    JOIN institution.assignment a ON a.id = w.assignment_id AND a.institution_id = x.institution_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    JOIN institution.course c ON c.id = a.course_id AND c.institution_id = x.institution_id
   ORDER BY c.academic_year DESC, c.name, v.title, w.document_id
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_works(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_works(uuid) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- A self export cannot be kept under the earlier checks, so a database that
-- holds one refuses the rollback before anything is changed.
SET LOCAL ROLE ductus_migrator;
-- Only while this rollback runs, to replace the two worker functions; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.student_data_export WHERE source = 'self') THEN
    RAISE EXCEPTION 'a self export exists; this rollback cannot keep it';
  END IF;
END
$$;
DROP FUNCTION app.worker_own_student_data_export_works(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_own_student_data_export_keys(uuid);
DROP FUNCTION app.worker_own_student_data_export_evidence(uuid);
DROP FUNCTION app.worker_own_student_data_export_declarations(uuid);
DROP FUNCTION app.worker_own_student_data_export_submission_documents(uuid);
DROP FUNCTION app.own_student_data_export_documents(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.own_student_data_export_subject(uuid);
DROP FUNCTION app.worker_mark_own_student_data_export_ready(uuid);
DROP FUNCTION app.worker_own_student_data_exports_to_prepare();
DROP FUNCTION app.request_own_student_data_export(bytea);

-- The registry office's request and the worker's expiry as 20261210100000 made them.
CREATE OR REPLACE FUNCTION app.request_student_data_export(p_student_id uuid, p_identity_verified boolean,
  p_identity_check_ref text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM app.student_data_export_actor();
  IF NOT v_actor.is_clerk OR v_actor.is_admin THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_student_id IS NULL OR p_identity_verified IS NOT TRUE OR p_identity_check_ref IS NULL
     OR pg_catalog.char_length(p_identity_check_ref) > 120
     OR p_identity_check_ref <> pg_catalog.btrim(p_identity_check_ref)
     OR NOT coalesce(institution.is_plain_label(p_identity_check_ref), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_student_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM identity.user_account u WHERE u.id = p_student_id AND u.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO app.student_data_export (institution_id, student_id, requested_by, identity_check_ref)
  VALUES (v_actor.institution_id, p_student_id, v_actor.user_id, p_identity_check_ref)
  ON CONFLICT (institution_id, student_id) WHERE status IN ('requested', 'approved', 'ready') DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION app.worker_expire_student_data_exports() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE app.student_data_export e SET status = 'expired', expired_at = pg_catalog.now(), token_hash = NULL
   WHERE e.status = 'ready' AND e.expires_at <= pg_catalog.now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;
DROP FUNCTION app.expire_stale_own_student_data_exports(uuid, uuid);

-- The clerk's job and the trigger as 20261210100000 made them.
CREATE OR REPLACE FUNCTION app.worker_student_data_exports_to_prepare()
RETURNS TABLE (export_id uuid, institution_id uuid, student_id uuid, job_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id, e.institution_id, e.student_id, e.job_ref
    FROM app.student_data_export e
   WHERE e.status = 'approved'
   ORDER BY e.approved_at, e.id
$$;

CREATE OR REPLACE FUNCTION app.worker_mark_student_data_export_ready(p_export_id uuid, p_token_hash bytea)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_at timestamptz := pg_catalog.now();
BEGIN
  IF p_export_id IS NULL OR p_token_hash IS NULL OR pg_catalog.octet_length(p_token_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT e.status INTO v_status FROM app.student_data_export e WHERE e.id = p_export_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_status <> 'approved' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE app.student_data_export e SET status = 'ready', token_hash = p_token_hash, ready_at = v_at,
         expires_at = v_at + interval '24 hours'
   WHERE e.id = p_export_id;
  RETURN v_at + interval '24 hours';
END
$$;

CREATE OR REPLACE FUNCTION app.student_data_export_forward_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF (OLD.status, NEW.status) NOT IN (('requested', 'approved'), ('approved', 'ready'), ('ready', 'downloaded'),
                                      ('ready', 'expired'))
     OR (NEW.id, NEW.institution_id, NEW.student_id, NEW.requested_by, NEW.requested_at, NEW.identity_check_ref)
        IS DISTINCT FROM (OLD.id, OLD.institution_id, OLD.student_id, OLD.requested_by, OLD.requested_at,
                          OLD.identity_check_ref)
     OR (OLD.status <> 'requested'
         AND (NEW.approved_by, NEW.approved_at, NEW.job_ref) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at, OLD.job_ref))
     OR (OLD.status = 'ready' AND (NEW.ready_at, NEW.expires_at) IS DISTINCT FROM (OLD.ready_at, OLD.expires_at))
  THEN
    RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEW;
END
$$;

-- The checks and columns as 20261210100000 made them (constraint names as PostgreSQL gave them).
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX app.student_data_export_self_day_idx;
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX app.student_data_export_self_token_idx;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_ready_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_check4
  CHECK ((status IN ('requested', 'approved')) = (ready_at IS NULL));
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_self_link_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_approval_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_approver_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE app.student_data_export DROP CONSTRAINT student_data_export_requester_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_check CHECK (requested_by <> student_id);
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_check2
  CHECK ((status = 'requested') = (approved_by IS NULL));
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE app.student_data_export ADD CONSTRAINT student_data_export_check3
  CHECK (num_nonnulls(approved_by, approved_at, job_ref) IN (0, 3));
-- squawk-ignore ban-drop-column
ALTER TABLE app.student_data_export DROP COLUMN self_token_hash, DROP COLUMN source;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
