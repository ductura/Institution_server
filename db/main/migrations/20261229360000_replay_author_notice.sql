-- migrate:up
-- D-342: no names on a shared replay until the assignment, the current
-- viewer and each sender are covered by the new notice. No rollout here.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_evidence;
-- The displayed minute cannot establish the order of acknowledgment and
-- receipt. Use the same attribution and hashes, but compare the exact times
-- privately. No additional precision reaches ductus_app.
CREATE FUNCTION app.replay_sender_starts(p_document_id text, p_hashes text[])
RETURNS TABLE(sender_id uuid, first_received timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT x.author_id, min(s.accepted_at)
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.institution_id = p.institution_id AND s.evidence_package_id = p.id
    JOIN app.replay_segment_authors(p_document_id, p_hashes) x ON x.segment_hash = s.segment_hash
   WHERE p.document_id = p_document_id
   GROUP BY x.author_id
$$;
REVOKE ALL ON FUNCTION app.replay_sender_starts(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_sender_starts(text, text[]) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
-- The proof and the names RPC use one cut. The latter is VOLATILE for
-- its audit write, so looking up the hashes twice could expose a later cut.
-- Only this owner's routines can request a cut. Never take hashes from a caller.
CREATE FUNCTION app.replay_author_hashes(p_document_id text, p_proof_only boolean) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_role text;
  v_version integer;
  v_hashes text[];
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(
    v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR v_role IS NULL OR v_role NOT IN ('student', 'teacher')
     OR (v_role = 'teacher' AND collaboration.anonymous_grading_hides(v_scope.assignment_id)) THEN
    RETURN NULL;
  END IF;
  -- Same submission cut as the caller's replay. Reject ambiguous records.
  SELECT r.segment_hashes INTO STRICT v_hashes FROM app.process_summary_record(p_document_id) r;
  IF v_hashes IS NULL THEN RETURN NULL; END IF;
  IF app.team_document_team(v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN CASE WHEN NOT p_proof_only THEN v_hashes END;
  END IF;
  SELECT a.current_version INTO v_version FROM institution.assignment a
   WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
     AND a.notice_template_version = 4;
  -- A later revision must not erase a valid earlier acknowledgment. A
  -- student opening the replay must also have acknowledged the current one.
  IF v_version IS NOT NULL AND EXISTS (
    WITH senders AS MATERIALIZED (
      SELECT * FROM app.replay_sender_starts(p_document_id, v_hashes)
    ), valid AS MATERIALIZED (
      SELECT n.student_id, n.version_no, n.acknowledged_at
        FROM institution.notice_acknowledgment n
        JOIN institution.assignment_version v
          ON v.assignment_id = n.assignment_id AND v.version_no = n.version_no
         AND v.institution_id = n.institution_id
       WHERE n.assignment_id = v_scope.assignment_id AND n.institution_id = v_scope.institution_id
         AND (n.student_id = v_actor.user_id OR n.student_id IN (SELECT s.sender_id FROM senders s))
         AND n.notice_binding = 'bound' AND n.notice_template_version = 4
         AND n.notice_fingerprint = institution.notice_fingerprint(
           4, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
           v.ai_purposes, v.evidence_profile, v.word_min, v.word_max, v.ai_purpose_reasons)
    )
    SELECT 4
     WHERE (v_role = 'teacher' OR EXISTS (
       SELECT 1 FROM valid n WHERE n.student_id = v_actor.user_id AND n.version_no = v_version))
       AND NOT EXISTS (
         SELECT 1 FROM senders s
          -- No proof for an unknown sender. On the names path preserve
          -- IP-13: the null author makes the entire HTTP response unavailable.
          WHERE (s.sender_id IS NOT NULL OR p_proof_only) AND NOT EXISTS (
            SELECT 1 FROM valid n WHERE n.student_id = s.sender_id
              AND n.acknowledged_at <= s.first_received))
  ) THEN RETURN v_hashes; END IF;
  IF p_proof_only THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.replay_author_hashes(text, boolean) FROM PUBLIC;

CREATE FUNCTION app.replay_author_notice(p_document_id text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN app.replay_author_hashes(p_document_id, true) IS NOT NULL THEN 4 END
$$;
REVOKE ALL ON FUNCTION app.replay_author_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_author_notice(text) TO ductus_app;

-- Guard the existing names RPC itself, including direct callers. No proof
-- from a client or a previous call suffices. Preserve the solo replay.
DO $$
DECLARE
  original text := pg_catalog.pg_get_functiondef('app.read_replay_authors(text)'::regprocedure);
  prior text := 'SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r';
  guarded text := 'SELECT app.replay_author_hashes(p_document_id, false) AS segment_hashes';
BEGIN
  IF cardinality(string_to_array(original, prior)) <> 2 THEN RAISE EXCEPTION 'unexpected replay definition'; END IF;
  EXECUTE replace(original, prior, guarded);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  original text := pg_catalog.pg_get_functiondef('app.read_replay_authors(text)'::regprocedure);
  prior text := 'SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r';
  guarded text := 'SELECT app.replay_author_hashes(p_document_id, false) AS segment_hashes';
BEGIN
  IF cardinality(string_to_array(original, guarded)) <> 2 THEN RAISE EXCEPTION 'unexpected replay definition'; END IF;
  EXECUTE replace(original, guarded, prior);
END
$$;
DROP FUNCTION app.replay_author_notice(text);
DROP FUNCTION app.replay_author_hashes(text, boolean);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_sender_starts(text, text[]);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
