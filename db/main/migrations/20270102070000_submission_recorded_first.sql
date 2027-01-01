-- migrate:up
-- R-203: the state of the record of origin never refuses a submission. Additive.
--
--   app.record_requested_submission     ductus_app: records the submission of a
--                   request from the text the database keeps for exactly that
--                   work, author and revision, its SHA-256 compared with the
--                   hash the request pinned at the click. A missing text or
--                   another hash is text_unavailable: nothing is recorded.
--                   Everything else (author or team, deadline, declaration) is
--                   decided by app.record_submission, which it calls.
--   evidence.submission_record_check    what the worker found out about the
--                   record afterwards: complete, incomplete, unreadable, or
--                   unavailable for a check that could not be made. Only
--                   appended; the submission itself never changes.
--   app.worker_keep_submission_record_check  ductus_worker: keeps that state.
--                   A check that cannot be made counts at most once an hour and
--                   after 72 of them (three days) the record is unreadable, so
--                   the state never waits for ever.
--   app.worker_submissions_to_reconstruct    leaves out one with a final state.
--   app.request_submission              a withdrawal whose receipt is not signed
--                   no longer keeps the next attempt closed.
--
-- No submission has a state row before this migration; those checked earlier
-- keep the verdict they have (evidence.submission_reconstruction).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- affected_from and affected_to: the part of the record that is not confirmed,
-- by the times the segments were accepted. Only an incomplete record has one: of
-- an unreadable record no part is confirmed.
CREATE TABLE evidence.submission_record_check (
  submission_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 72),
  state text NOT NULL CHECK (state IN ('complete', 'incomplete', 'unreadable', 'unavailable')),
  affected_from timestamptz,
  affected_to timestamptz,
  checked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (submission_id, attempt),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.submission (id, institution_id),
  CHECK ((state = 'incomplete') = (affected_from IS NOT NULL)),
  CHECK ((affected_from IS NULL) = (affected_to IS NULL) AND affected_from <= affected_to)
);
-- One final state per submission.
CREATE UNIQUE INDEX evidence_submission_record_check_final_idx
  ON evidence.submission_record_check (submission_id) WHERE state <> 'unavailable';
CREATE TRIGGER submission_record_check_immutable BEFORE UPDATE OR DELETE ON evidence.submission_record_check
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_record_check_no_truncate BEFORE TRUNCATE ON evidence.submission_record_check
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.submission_record_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_record_check FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_submission_record_check_owner ON evidence.submission_record_check
  TO ductus_evidence USING (true) WITH CHECK (true);

-- Outcomes: those of app.record_submission, and text_unavailable.
CREATE FUNCTION app.record_requested_submission(p_submission_request_id uuid)
RETURNS TABLE (outcome text, submission_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_hash text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM evidence.submission_request q
        WHERE q.id = p_submission_request_id AND q.institution_id = v_actor.institution_id
          AND app.team_submission_acts_for(q.assignment_id, q.principal_id, v_actor.user_id)) THEN
    RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT c.content_hash INTO v_hash
    FROM evidence.submission_request q
    JOIN evidence.document d
      ON d.id = q.document_id AND d.institution_id = q.institution_id AND d.principal_id = q.principal_id
    JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = q.revision
   WHERE q.id = p_submission_request_id AND c.content_hash = q.content_hash
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = q.content_hash;
  IF v_hash IS NULL THEN
    RETURN QUERY SELECT 'text_unavailable'::text, NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY SELECT r.outcome, r.submission_id FROM app.record_submission(p_submission_request_id, v_hash) r;
END
$$;
REVOKE ALL ON FUNCTION app.record_requested_submission(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_requested_submission(uuid) TO ductus_app;

-- p_state is what the worker's check gave; p_content_hash the hash of the document
-- it reconstructed, or NULL; p_break_from, for an incomplete record only, the hash of
-- the first segment that does not continue the one before it and p_break_to of the last one (NULL: up to the submission).
-- Outcomes: the state kept; waiting (the last check is less than an hour old);
-- exists (a final state is kept, nothing is written); not_found.
CREATE FUNCTION app.worker_keep_submission_record_check(
  p_evidence_domain_id uuid, p_submission_id uuid, p_state text, p_content_hash text,
  p_break_from text, p_break_to text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_limit constant integer := 72;
  v_state text := p_state;
  v_submission record;
  v_last record;
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  IF p_evidence_domain_id IS NULL OR p_submission_id IS NULL
     OR p_state IS NULL OR p_state NOT IN ('complete', 'incomplete', 'unreadable', 'unavailable')
     OR (p_content_hash IS NOT NULL AND p_content_hash !~ '^[0-9a-f]{64}$')
     OR (p_state = 'incomplete') <> (p_break_from IS NOT NULL)
     OR (p_break_from IS NULL AND p_break_to IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  SELECT s.artifact_hash, s.institution_id, s.requested_at, k.id AS package_id, k.created_at AS opened_at
    INTO v_submission
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id
    JOIN evidence.package k
      ON k.document_id = q.document_id AND k.institution_id = q.institution_id AND k.principal_id = q.principal_id
   WHERE s.id = p_submission_id AND k.evidence_domain_id = p_evidence_domain_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  SELECT c.attempt, c.state, c.checked_at INTO v_last
    FROM evidence.submission_record_check c
   WHERE c.submission_id = p_submission_id ORDER BY c.attempt DESC LIMIT 1;
  IF v_last.state <> 'unavailable' THEN
    RETURN 'exists';
  END IF;
  IF v_state = 'unavailable' THEN
    IF v_last.checked_at > pg_catalog.clock_timestamp() - interval '1 hour' THEN
      RETURN 'waiting';
    END IF;
    IF coalesce(v_last.attempt, 0) + 1 >= v_limit THEN
      v_state := 'unreadable';
    END IF;
  ELSIF v_state = 'complete' AND p_content_hash IS DISTINCT FROM v_submission.artifact_hash THEN
    -- The database, not the worker, says that the record gives the submitted text.
    v_state := 'unreadable';
  END IF;
  IF v_state = 'incomplete' THEN
    SELECT coalesce((SELECT b.accepted_at FROM evidence.segment b
                      WHERE b.evidence_package_id = f.evidence_package_id AND b.institution_id = f.institution_id
                        AND b.sequence_from < f.sequence_from
                      ORDER BY b.sequence_from DESC LIMIT 1), v_submission.opened_at)
      INTO v_from
      FROM evidence.segment f
     WHERE f.evidence_package_id = v_submission.package_id AND f.institution_id = v_submission.institution_id
       AND f.segment_hash = p_break_from;
    v_to := CASE WHEN p_break_to IS NULL THEN v_submission.requested_at ELSE
      (SELECT t.accepted_at FROM evidence.segment t
        WHERE t.evidence_package_id = v_submission.package_id AND t.institution_id = v_submission.institution_id
          AND t.segment_hash = p_break_to) END;
    IF v_from IS NULL OR v_to IS NULL THEN
      RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO evidence.submission_record_check (
    submission_id, institution_id, attempt, state, affected_from, affected_to)
  VALUES (p_submission_id, v_submission.institution_id, least(coalesce(v_last.attempt, 0) + 1, v_limit),
    v_state, least(v_from, v_to), v_to)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'exists';
  END IF;
  IF p_state <> 'unavailable' THEN
    -- The verdict the student reads today: whether the record gave the submitted
    -- text. Checks that could not be made say nothing about that, so none is kept.
    PERFORM app.worker_record_submission_reconstruction(p_evidence_domain_id, p_submission_id, p_content_hash);
  END IF;
  RETURN v_state;
END
$$;
REVOKE ALL ON FUNCTION app.worker_keep_submission_record_check(uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_keep_submission_record_check(uuid, uuid, text, text, text, text) TO ductus_worker;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  v_from integer := pg_catalog.strpos(v_def, '  -- A withdrawal whose receipt is not bound yet keeps the next attempt closed:');
  v_to integer := pg_catalog.strpos(v_def, '  v_attempt := coalesce(v_existing.attempt, 0) + 1;');
BEGIN
  IF v_from = 0 OR v_to <= v_from
     OR pg_catalog.strpos(pg_catalog.substr(v_def, v_from, v_to - v_from), '''withdrawal_unsigned''::text') = 0 THEN
    RAISE EXCEPTION 'R-203: request_submission does not contain the expected block';
  END IF;
  EXECUTE pg_catalog.left(v_def, v_from - 1) || pg_catalog.substr(v_def, v_to);
END
$$;

-- A submission with a final state is not listed again.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.worker_submissions_to_reconstruct(uuid,integer,uuid)'::regprocedure);
  v_line constant text :=
    '       AND NOT EXISTS (SELECT 1 FROM evidence.submission_reconstruction r WHERE r.submission_id = s.id)' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-203: worker_submissions_to_reconstruct does not contain the expected line once';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '       AND NOT EXISTS (SELECT 1 FROM evidence.submission_record_check c' || E'\n'
    || '                        WHERE c.submission_id = s.id AND c.state <> ''unavailable'')' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line constant text := '    (''evidence.submission_reconstruction'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-203: institution_exit_sources does not contain the expected line once';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''evidence.submission_record_check'', 16, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line constant text := '    (''evidence.submission_record_check'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.strpos(v_def, v_line) = 0 THEN
    RAISE EXCEPTION 'R-203: institution_exit_sources does not contain the added line';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.worker_submissions_to_reconstruct(uuid,integer,uuid)'::regprocedure);
  v_added constant text := '       AND NOT EXISTS (SELECT 1 FROM evidence.submission_record_check c' || E'\n'
    || '                        WHERE c.submission_id = s.id AND c.state <> ''unavailable'')' || E'\n';
BEGIN
  IF pg_catalog.strpos(v_def, v_added) = 0 THEN
    RAISE EXCEPTION 'R-203: worker_submissions_to_reconstruct does not contain the added lines';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_added, '');
END
$$;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  v_next constant text := '  v_attempt := coalesce(v_existing.attempt, 0) + 1;';
  v_block constant text := $block$  -- A withdrawal whose receipt is not bound yet keeps the next attempt closed:
  -- withdraw_submission reaches only the latest attempt, so its retry must
  -- still find that withdrawal and sign it. The web process answers 503.
  IF FOUND AND EXISTS (
       SELECT 1 FROM evidence.submission x
         JOIN evidence.submission_withdrawal w ON w.submission_id = x.id
        WHERE x.submission_request_id = v_existing.id AND x.institution_id = v_existing.institution_id
          AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal_receipt b WHERE b.withdrawal_id = w.id)) THEN
    RETURN QUERY SELECT 'withdrawal_unsigned'::text, NULL::uuid, NULL::timestamptz, NULL::bigint, NULL::integer;
    RETURN;
  END IF;
$block$;
BEGIN
  IF pg_catalog.strpos(v_def, v_next) = 0 OR pg_catalog.strpos(v_def, 'withdrawal_unsigned') > 0 THEN
    RAISE EXCEPTION 'R-203: request_submission is not the changed one';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_next, v_block || v_next);
END
$$;
DROP FUNCTION app.worker_keep_submission_record_check(uuid, uuid, text, text, text, text);
DROP FUNCTION app.record_requested_submission(uuid);
DROP TABLE evidence.submission_record_check;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
