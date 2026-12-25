-- migrate:up
-- replay_authors: who sent each segment of a work's evidence record, for the
-- replay with authors (IP-13). Read only: no table, right on a table or
-- existing function changes. Same people and the same submission cut as
-- app.read_replay_source. The author is the person whose session sent the
-- segment (evidence.segment_author); a segment without that record was sent by
-- the holder of the record. While the assignment hides names from its teacher,
-- the teacher gets nothing here, as for a work that does not exist.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.replay_segment_authors(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, session_id text, accepted_at text, author_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.segment_hash,
         s.session_id,
         pg_catalog.to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"'),
         coalesce(w.author_id, s.principal_id)
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s
      ON s.evidence_package_id = p.id
     AND s.institution_id = p.institution_id
    LEFT JOIN evidence.segment_author w
      ON w.segment_id = s.id
     AND w.evidence_package_id = s.evidence_package_id
     AND w.institution_id = s.institution_id
   WHERE p.document_id = p_document_id
     -- A set, not = ANY: with a parameter that compares every pair.
     AND s.segment_hash IN (SELECT h FROM pg_catalog.unnest(p_segment_hashes) h)
   ORDER BY s.sequence_from
$$;
REVOKE ALL ON FUNCTION app.replay_segment_authors(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_segment_authors(text, text[]) TO ductus_identity;
RESET ROLE;

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_replay_authors(p_document_id text)
RETURNS TABLE (
  segment_hash text,
  session_id text,
  accepted_at text,
  author_id uuid,
  given_name text,
  family_name text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_packages integer := 0;
BEGIN
  PERFORM institution.require_actor();
  IF p_document_id IS NULL
     OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]'
     OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(
    v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    -- No names, and no trace of an opening that showed nothing.
    IF collaboration.anonymous_grading_hides(v_scope.assignment_id) THEN
      RETURN;
    END IF;
    PERFORM audit.record_work_opening(
      v_scope.institution_id, p_document_id, v_scope.assignment_id,
      v_scope.principal_id, 'replay');
  END IF;
  -- The segments the replay lists for this caller, with its submission cut.
  FOR v_record IN SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.segment_hash, m.session_id, m.accepted_at, m.author_id, n.given_name, n.family_name
      FROM app.replay_segment_authors(p_document_id, v_hashes) m
      LEFT JOIN identity.person_name n
        ON n.user_id = m.author_id
       AND n.institution_id = v_scope.institution_id;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_authors(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_authors(text) TO ductus_app;
RESET ROLE;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_authors(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_segment_authors(text, text[]);
RESET ROLE;
