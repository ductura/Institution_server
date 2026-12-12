-- migrate:up
-- NF-A-TRAG-PRISTUPA-SRV (orchestrator 6. 12. 2026., Ductus#2071; PRODUCT §3,
-- §6): the institution's audit trail of the openings of works, for a
-- confirmed administrator of the institution. It reads the rows the read
-- functions already write into audit.access_log (DAN-228, DAN-294): who
-- opened a work (name and role), which work (the assignment's title and the
-- owner's name, the course) and when (the stored five-minute interval). No
-- text of a work, no total of visits, no duration and no count of any kind
-- (D-274 MQ10): a page carries rows, and only whether a next page exists.
--
-- app.institution_work_access: ZD401 without a session, ZD403 for anybody
-- but a confirmed, unrevoked administrator of the session's institution, then
-- ZD422 for a limit outside 1..101, a negative or too large offset, or from
-- not before to, and then ZD404 for a work filter that is malformed, unknown
-- or of another institution, and for a person filter that is not an account
-- of the institution (C-23: another's is the same as none). The input check
-- runs before the filters are looked up, so it tells nothing about them.
--
-- A peer reviewer is a student of the same course and stays anonymous here
-- as in the owner's log (#730, OP-V19-6): the role is shown, the reader's id
-- and name never, and a person filter never matches a peer review opening.
--
-- It writes nothing: the administrator opens no work. The read of the trail
-- itself is recorded by the server as log_read on the institution in the
-- action record, as institution.action-log.get.
--
-- Owned by the identity role, which owns audit.access_log,
-- identity.person_name, identity.user_account and the institution tables,
-- and executes collaboration.document_scope. In the app schema: no runtime
-- role has USAGE on audit.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.institution_work_access(
  p_document_id text, p_person_id uuid, p_from timestamptz, p_to timestamptz, p_limit integer, p_offset integer
)
RETURNS TABLE (
  entry_id uuid, opened_at timestamptz, surface text, reader_role text, reader_id uuid,
  reader_given_name text, reader_family_name text, document_id text, assignment_title text,
  owner_given_name text, owner_family_name text, course_id uuid, course_name text, academic_year text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101
     OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000000
     OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from >= p_to) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NOT NULL THEN
    IF pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
       OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
    IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;
  IF p_person_id IS NOT NULL THEN
    PERFORM 1 FROM identity.user_account u
     WHERE u.id = p_person_id AND u.institution_id = v_actor.institution_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;
  -- The newest first; id breaks a tie, so LIMIT and OFFSET cut one sequence.
  RETURN QUERY
  WITH page AS (
    SELECT l.id, l.opened_at, l.surface, l.reader_role, l.reader_id, l.owner_id, l.document_id,
           l.assignment_id, l.institution_id
      FROM audit.access_log l
     WHERE l.institution_id = v_actor.institution_id
       AND (p_document_id IS NULL OR l.document_id = p_document_id)
       AND (p_person_id IS NULL OR (l.reader_id = p_person_id AND l.reader_role <> 'peer_reviewer'))
       AND (p_from IS NULL OR l.opened_at >= p_from)
       AND (p_to IS NULL OR l.opened_at < p_to)
     ORDER BY l.opened_at DESC, l.id DESC
     LIMIT p_limit OFFSET p_offset
  )
  SELECT p.id, p.opened_at, p.surface, p.reader_role,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE p.reader_id END,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE rn.given_name END,
         CASE WHEN p.reader_role = 'peer_reviewer' THEN NULL ELSE rn.family_name END,
         p.document_id, v.title, onm.given_name, onm.family_name, c.id, c.name, c.academic_year
    FROM page p
    JOIN institution.assignment s ON s.id = p.assignment_id AND s.institution_id = p.institution_id
    JOIN institution.course c ON c.id = s.course_id
    LEFT JOIN institution.assignment_version v ON v.assignment_id = s.id AND v.version_no = s.current_version
    LEFT JOIN identity.person_name rn ON rn.user_id = p.reader_id AND rn.institution_id = p.institution_id
    LEFT JOIN identity.person_name onm ON onm.user_id = p.owner_id AND onm.institution_id = p.institution_id
   ORDER BY p.opened_at DESC, p.id DESC;
END
$$;
REVOKE ALL ON FUNCTION app.institution_work_access(text, uuid, timestamptz, timestamptz, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_work_access(text, uuid, timestamptz, timestamptz, integer, integer)
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_work_access(text, uuid, timestamptz, timestamptz, integer, integer);
