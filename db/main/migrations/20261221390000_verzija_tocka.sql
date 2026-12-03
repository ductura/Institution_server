-- SRV-ED-VERZIJA-TOCKA (B74, ED-CIJELI "Spremi točku"): the student who owns
-- a work names the revision the work is saved at now. The evidence format
-- (v4) is unchanged: every committed revision already has its checkpoint;
-- this row only gives one of them the student's own name ("Prije
-- preslagivanja Analize").
--
-- The client never names the revision. It sends the name; the server takes
-- the current revision of the document of the actor and keeps the name
-- against its checkpoint. One name per revision, append-only: a second save
-- at the same revision keeps the first name (already_saved), so a retry after
-- a lost answer never writes twice. A work with nothing saved yet keeps
-- nothing (no_saved_revision).
--
-- Only the owning student names; every other caller, a malformed id and a
-- missing document get the same not_found (C-23). The owner and the teacher
-- of the assignment read the names of the checkpoints of one versions page
-- through app.read_work_version_points, with the access of the versions list
-- (owner or course teacher) and its cut at the submitted revision. The
-- teacher's access log row is written by app.read_work_versions, which the
-- server calls first in the same transaction.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.revision_point (
  document_id text NOT NULL,
  institution_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  -- The name rule, the same in app.record_revision_point, the contract
  -- (POINT_NAME) and isPointName: NFC, 1 to 80 characters, no control
  -- character (C0, DEL, C1), no bidi embedding, override or isolate
  -- (U+202A-U+202E, U+2066-U+2069; as work_plan and comments) and no space at
  -- either end, Unicode spaces included (as JavaScript's trim). A row the
  -- reader would refuse can never be written.
  name text NOT NULL CHECK (
    name IS NFC NORMALIZED AND char_length(name) BETWEEN 1 AND 80
    AND name !~ '[\u0001-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]'
    AND name !~ '^[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
    AND name !~ '[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
  ),
  principal_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (document_id, institution_id, revision),
  -- The revision, as evidence.revision_restore: every committed revision has
  -- its checkpoint, and a key to the checkpoint would turn the ZD403 of its
  -- TRUNCATE guard into 0A000.
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);

CREATE TRIGGER revision_point_immutable BEFORE UPDATE OR DELETE ON evidence.revision_point
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER revision_point_no_truncate BEFORE TRUNCATE ON evidence.revision_point
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.revision_point ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.revision_point FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_revision_point_owner ON evidence.revision_point
  TO ductus_evidence USING (true) WITH CHECK (true);

-- The name on the actor's own document: identity and institution come from
-- current_actor(), never a parameter. The caller has already checked that the
-- actor is the owning student and that the name is well formed. The document
-- row is locked so the revision named is the one the work is at.
CREATE FUNCTION app.revision_point_record(p_document_id text, p_name text,
                                          OUT o_outcome text, OUT o_revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.institution_id, a.user_id INTO v_actor FROM app.current_actor() a;
  SELECT d.current_revision INTO o_revision
    FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
     FOR SHARE;
  IF o_revision IS NULL OR o_revision < 1 THEN
    o_outcome := 'no_saved_revision';
    o_revision := NULL;
    RETURN;
  END IF;
  INSERT INTO evidence.revision_point (document_id, institution_id, revision, name, principal_id)
  VALUES (p_document_id, v_actor.institution_id, o_revision, p_name, v_actor.user_id)
  ON CONFLICT (document_id, institution_id, revision) DO NOTHING;
  o_outcome := CASE WHEN FOUND THEN 'saved' ELSE 'already_saved' END;
END
$$;
REVOKE ALL ON FUNCTION app.revision_point_record(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revision_point_record(text, text) TO ductus_identity;

-- The names of the given checkpoints of a document in the actor's
-- institution, cut at the submitted revision as app.work_version_rows. The
-- caller has already checked access (owner or course teacher).
CREATE FUNCTION app.work_version_point_rows(p_document_id text, p_revisions bigint[])
RETURNS TABLE(revision bigint, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.revision
      FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
      JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
     WHERE r.document_id = p_document_id
       AND NOT evidence.submission_withdrawn(s.id)
  )
  SELECT p.revision, p.name
    FROM app.current_actor() a
    JOIN evidence.revision_point p ON p.institution_id = a.institution_id
   WHERE p.document_id = p_document_id AND p.revision = ANY (p_revisions)
     AND NOT EXISTS (SELECT 1 FROM submitted s WHERE p.revision > s.revision)
   ORDER BY p.revision DESC
$$;
REVOKE ALL ON FUNCTION app.work_version_point_rows(text, bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_version_point_rows(text, bigint[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session, whatever is asked; ZD422 for a name outside
-- the rule of the table's check (NFC, 1 to 80 characters, no control or bidi
-- character, no space at either end). One row not_found for every refusal, a
-- malformed id and a missing document alike (C-23): only the owning student
-- names.
CREATE FUNCTION app.record_revision_point(p_document_id text, p_name text)
RETURNS TABLE (outcome text, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  IF NOT coalesce(
    p_name IS NFC NORMALIZED AND char_length(p_name) BETWEEN 1 AND 80
      AND p_name !~ '[\u0001-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]'
      AND p_name !~ '^[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
      AND p_name !~ '[ \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$', false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
        IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
    RETURN;
  END IF;
  RETURN QUERY SELECT r.o_outcome, r.o_revision
    FROM app.revision_point_record(p_document_id, p_name) r;
END
$$;
REVOKE ALL ON FUNCTION app.record_revision_point(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_revision_point(text, text) TO ductus_app;

-- ZD401 without an open session; ZD422 for more revisions than one page of
-- versions holds (201) or a NULL list. One not_found row for every refusal, a
-- malformed id and a missing document alike (C-23); otherwise one found row
-- per named checkpoint among p_revisions (none when no checkpoint is named).
-- Access is that of app.read_work_versions: the owner or the teacher of the
-- assignment. It writes no access log row; the versions read it goes with has.
CREATE FUNCTION app.read_work_version_points(p_document_id text, p_revisions bigint[])
RETURNS TABLE (outcome text, revision bigint, name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revisions IS NULL OR cardinality(p_revisions) > 201 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, w.revision, w.name
    FROM app.work_version_point_rows(p_document_id, p_revisions) w;
END
$$;
REVOKE ALL ON FUNCTION app.read_work_version_points(text, bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_work_version_points(text, bigint[]) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION app.read_work_version_points(text, bigint[]);
DROP FUNCTION app.record_revision_point(text, text);
DROP FUNCTION app.work_version_point_rows(text, bigint[]);
DROP FUNCTION app.revision_point_record(text, text);
DROP TABLE evidence.revision_point;
