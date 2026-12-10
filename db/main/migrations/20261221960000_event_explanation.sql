-- migrate:up
-- NF-STUDENT-OBJASNJENJE (student-objasnjava-proces; Daniel 8. 12. 2026.): the
-- student who owns a work adds context to any event of its timeline or any
-- checkpoint (a paste, an import, a large jump of text): one of a closed list
-- of contexts ("from my notes", "dictated", ...) and, optionally, a text of
-- their own. An explanation is part of the evidence: it is only ever added,
-- never changed or deleted, for the owner too. To change what they said, the
-- student adds a new explanation that names the one it replaces
-- (supersedes); the replaced one stays, so the teacher reads the whole trail
-- beside the event. There is no verdict: an explanation never changes the
-- event, the summary, the signed receipt or the accepted evidence, and the
-- database says nothing about whether it is true.
--
--   evidence.event_explanation      the explanations; forced RLS with only
--                                   the owner's policy, no privilege for any
--                                   other role
--   app.event_explanation_append    the one writer; no access check,
--                                   executable only by ductus_identity; keeps
--                                   one linear trail per event
--   app.event_explanations_of       the one reader of a student's
--                                   explanations on an assignment; the same
--   app.add_work_event_explanation  the caller adds an explanation to a work
--                                   they own and are the student of
--   app.work_event_explanations     the explanations of a work for its owner
--                                   or a reader of it (the teacher of the
--                                   course, holder or collaborator, the
--                                   teacher of the student's seminar group,
--                                   the mentor: the readers of
--                                   app.event_disputes, 20261210140000)
--
-- The trail of one event is linear: the first explanation of an event
-- supersedes nothing, and each later one supersedes the newest. One unique
-- index allows one first explanation per event, a unique supersedes allows
-- one successor per explanation, and the composite self reference keeps a
-- successor on the same work and event. A first explanation of an event that
-- has one, and a supersedes that is not the newest explanation of that event
-- of the caller's work, are ZD409 (also an id of another work: the caller
-- only ever learns about their own). The writer serialises the explanations
-- of one event, so two tabs cannot fork the trail.
--
-- As for the disputes, the web role reaches the table only through the two
-- RPCs (the client never writes evidence directly), and the identity role has
-- no right on the evidence schema: it calls the two helpers, which belong to
-- the evidence role. The institution and the student come from the session,
-- never from a parameter. Errors carry no input: ZD401 no session, ZD403 no
-- relation (a work that does not exist, of another institution or an id that
-- cannot be one alike, C-23), ZD409 the trail moved on, ZD422 invalid input.
-- The input is checked before the work, so a refusal of the input says
-- nothing of the work. Reading writes nothing to audit.access_log (as the
-- disputes: an explanation is none of the log's surfaces).
--
-- The input: the event id as the timeline names it, 1 to 128 characters of
-- [a-z0-9_.:/-] starting with a letter (kept as given, as for the disputes);
-- the context one of own_notes, dictated, own_earlier_text,
-- moved_within_work, other; the text null or 1 to 1000 characters (code
-- points), NFC, with one that is not blank, no control character but newline
-- and tab and no bidirectional control; other needs a text.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT USAGE ON SCHEMA institution, identity TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
GRANT REFERENCES ON institution.assignment, identity.user_account TO ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.event_explanation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^[a-z][a-z0-9_.:/-]{0,127}$'),
  context text NOT NULL
    CHECK (context IN ('own_notes', 'dictated', 'own_earlier_text', 'moved_within_work', 'other')),
  text text CHECK (text IS NULL OR (char_length(text) BETWEEN 1 AND 1000 AND text ~ '[^[:space:]]')),
  supersedes uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (context <> 'other' OR text IS NOT NULL),
  CHECK (supersedes IS DISTINCT FROM id),
  UNIQUE (id, institution_id, assignment_id, student_id, event_id),
  FOREIGN KEY (supersedes, institution_id, assignment_id, student_id, event_id)
    REFERENCES evidence.event_explanation (id, institution_id, assignment_id, student_id, event_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
-- One first explanation per event of a work.
CREATE UNIQUE INDEX event_explanation_one_first
  ON evidence.event_explanation (institution_id, assignment_id, student_id, event_id)
  WHERE supersedes IS NULL;
CREATE INDEX event_explanation_work_idx
  ON evidence.event_explanation (institution_id, assignment_id, student_id, created_at, id);

-- The same refusal as for the notes and the disputes.
CREATE TRIGGER event_explanation_append_only BEFORE UPDATE OR DELETE ON evidence.event_explanation
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER event_explanation_no_truncate BEFORE TRUNCATE ON evidence.event_explanation
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.event_explanation ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.event_explanation FORCE ROW LEVEL SECURITY;
CREATE POLICY event_explanation_owner ON evidence.event_explanation TO ductus_evidence USING (true) WITH CHECK (true);

-- The writer. No access check: only app.add_work_event_explanation calls it,
-- after its own. It keeps the trail of one event linear (see above).
CREATE FUNCTION app.event_explanation_append(p_assignment_id uuid, p_student_id uuid, p_event_id text,
                                             p_context text, p_text text, p_supersedes uuid)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_institution uuid;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = 'ZD401';
  END IF;
  -- One writer at a time per event of a work: the check below and the insert
  -- see every explanation committed before.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'event_explanation/' || v_institution::text || '/' || p_assignment_id::text || '/'
      || p_student_id::text || '/' || p_event_id, 0));
  IF p_supersedes IS NULL THEN
    IF EXISTS (SELECT 1 FROM evidence.event_explanation e
                WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
                  AND e.student_id = p_student_id AND e.event_id = p_event_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM evidence.event_explanation e
     WHERE e.id = p_supersedes AND e.institution_id = v_institution AND e.assignment_id = p_assignment_id
       AND e.student_id = p_student_id AND e.event_id = p_event_id
       AND NOT EXISTS (SELECT 1 FROM evidence.event_explanation n WHERE n.supersedes = e.id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY
    INSERT INTO evidence.event_explanation AS x
      (institution_id, assignment_id, student_id, event_id, context, text, supersedes, created_at)
    -- The time of the insert itself, not of the transaction: a replacement is
    -- always later than what it replaces, so the trail reads in order.
    VALUES (v_institution, p_assignment_id, p_student_id, p_event_id, p_context, p_text, p_supersedes,
            pg_catalog.clock_timestamp())
    RETURNING x.id, x.event_id, x.context, x.text, x.supersedes, x.created_at;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
REVOKE ALL ON FUNCTION app.event_explanation_append(uuid, uuid, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_explanation_append(uuid, uuid, text, text, text, uuid) TO ductus_identity;

-- Oldest first, then by id; the whole trail, replaced explanations included.
CREATE FUNCTION app.event_explanations_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id, e.event_id, e.context, e.text, e.supersedes, e.created_at
    FROM app.current_actor() a
    JOIN evidence.event_explanation e
      ON e.institution_id = a.institution_id AND e.assignment_id = p_assignment_id
     AND e.student_id = p_student_id
   ORDER BY e.created_at, e.id
$$;
REVOKE ALL ON FUNCTION app.event_explanations_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.event_explanations_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The input rule, shared by the check below. NFC, not only blanks, no control
-- character but newline and tab, no bidirectional control (U+202A to U+202E,
-- U+2066 to U+2069): the same text rule as the comments.
CREATE FUNCTION app.is_event_explanation_input(p_event_id text, p_context text, p_text text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_event_id IS NOT NULL AND p_event_id ~ '^[a-z][a-z0-9_.:/-]{0,127}$'
     AND p_context IS NOT NULL
     AND p_context IN ('own_notes', 'dictated', 'own_earlier_text', 'moved_within_work', 'other')
     AND (p_context <> 'other' OR p_text IS NOT NULL)
     AND (p_text IS NULL OR (
           p_text IS NFC NORMALIZED
       AND char_length(p_text) BETWEEN 1 AND 1000
       AND p_text ~ '[^[:space:]]'
       AND pg_catalog.translate(p_text, E'\n\t', '') !~ '[[:cntrl:]]'
       AND p_text !~ '[‪-‮⁦-⁩]'))
$$;
REVOKE ALL ON FUNCTION app.is_event_explanation_input(text, text, text) FROM PUBLIC;

-- The caller adds an explanation to a work (by its document id) they own and
-- are the student of (collaboration.actor_role's student branch, as
-- app.add_event_dispute). A reader who is not the owner, a removed student and
-- anyone else: ZD403. Returns the stored row.
CREATE FUNCTION app.add_work_event_explanation(p_document_id text, p_event_id text, p_context text,
                                               p_text text, p_supersedes uuid)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(app.is_event_explanation_input(p_event_id, p_context, p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_institution OR v_scope.principal_id IS DISTINCT FROM v_user
     OR collaboration.actor_role(v_institution, v_scope.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.event_explanation_append(v_scope.assignment_id, v_user, p_event_id,
                                                          p_context, p_text, p_supersedes);
END
$$;
REVOKE ALL ON FUNCTION app.add_work_event_explanation(text, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_work_event_explanation(text, text, text, text, uuid) TO ductus_app;

-- The explanations of a work: for its owner while they are its student, and
-- for a reader of that student's work, checked as app.event_disputes does
-- (audit.reader_role, and the student is or was a student of the course or
-- is the student of the mentorship). Every refusal is ZD403. One STABLE read;
-- writes nothing.
CREATE FUNCTION app.work_event_explanations(p_document_id text)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_institution OR v_scope.assignment_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_scope.principal_id = v_user THEN
    IF collaboration.actor_role(v_institution, v_scope.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSIF audit.reader_role(v_institution, v_scope.assignment_id, v_scope.principal_id) IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM institution.assignment s
        WHERE s.id = v_scope.assignment_id AND s.institution_id = v_institution
          AND (EXISTS (SELECT 1 FROM institution.course_member m
                        WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                          AND m.user_id = v_scope.principal_id AND m.role = 'student')
               OR EXISTS (SELECT 1 FROM institution.mentorship t
                           WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                             AND t.student_id = v_scope.principal_id))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.event_explanations_of(v_scope.assignment_id, v_scope.principal_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_event_explanations(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_event_explanations(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
REVOKE REFERENCES ON institution.assignment, identity.user_account FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE USAGE ON SCHEMA institution, identity FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_event_explanations(text);
DROP FUNCTION app.add_work_event_explanation(text, text, text, text, uuid);
DROP FUNCTION app.is_event_explanation_input(text, text, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.event_explanations_of(uuid, uuid);
DROP FUNCTION app.event_explanation_append(uuid, uuid, text, text, text, uuid);
DROP TABLE evidence.event_explanation;
RESET ROLE;
