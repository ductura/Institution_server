-- migrate:up
-- The one place where an id that came in with a request becomes a work or a student (anonymous
-- grading, S8c). In an assignment whose names are hidden, the request carries a label, not the
-- permanent id. Rules:
--   * the student of the work, and every work whose names are not hidden: the id itself;
--   * anybody else while names are hidden: only the label of the current enabling;
--   * after the reveal: every label of the assignment and the id itself.
-- What does not resolve is answered with an id that no work and no student has, so the caller's own
-- query says "not found" in the same way as for an unknown id.
--
-- Both resolvers are the first statement of the transaction. They take the assignment's lock
-- shared, which enabling, disabling and the reveal take exclusively, and read the state in a later
-- statement: until the transaction ends the state is the one that was read. They are VOLATILE so
-- that each statement in them has its own snapshot. The wait is bounded; 55P03 can be retried.
--
-- work_refs_use_labels() is the one switch for all of this. Until it says true a reference is the id
-- for everybody and nothing is held, so routes can move over one by one without a list ever giving a
-- label that another route does not read yet. The migration that turns it on is the last of the row.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT false $$;

-- Whether names are hidden in the assignment, whoever asks. Not callable by any runtime role.
CREATE FUNCTION collaboration.anonymous_grading_on(p_assignment_id uuid, p_institution_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((collaboration.anonymous_grading_latest(p_assignment_id, p_institution_id)).kind = 'enabled', false)
$$;

CREATE FUNCTION collaboration.hold_anonymous_grading(p_assignment_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = '' SET lock_timeout = '3s'
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('anonymous_grading:' || p_assignment_id::text, 0))
$$;

-- A label is a lowercase uuid, as the converter writes it. Any other spelling is not a label.
CREATE FUNCTION collaboration.anonymous_work_ref_label(p_ref text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN p_ref ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN p_ref::uuid END
$$;

-- document_id: for the queries of this transaction. shown_id: the only one that may leave the server.
CREATE FUNCTION collaboration.resolve_work_ref(p_ref text)
RETURNS TABLE (document_id text, shown_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_scope record;
  v_label uuid := collaboration.anonymous_work_ref_label(p_ref);
  v_assignment uuid;
  v_document text;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT collaboration.work_refs_use_labels() THEN
    RETURN QUERY SELECT p_ref, p_ref;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_ref);
  IF v_scope.institution_id = v_actor.institution_id THEN
    v_assignment := v_scope.assignment_id;
  ELSIF v_scope.institution_id IS NULL AND v_label IS NOT NULL THEN
    SELECT l.assignment_id INTO v_assignment FROM collaboration.anonymous_work_label l
     WHERE l.label = v_label AND l.institution_id = v_actor.institution_id;
  END IF;
  IF v_assignment IS NULL THEN
    RETURN QUERY SELECT p_ref, p_ref;
    RETURN;
  END IF;

  PERFORM collaboration.hold_anonymous_grading(v_assignment);

  IF v_scope.institution_id IS NOT NULL THEN
    IF v_scope.principal_id IS DISTINCT FROM v_actor.user_id
       AND collaboration.anonymous_grading_on(v_assignment, v_actor.institution_id) THEN
      RETURN QUERY SELECT pg_catalog.gen_random_uuid()::text, p_ref;
      RETURN;
    END IF;
    RETURN QUERY SELECT p_ref, p_ref;
    RETURN;
  END IF;

  v_document := collaboration.anonymous_work_of_label(v_label);
  IF v_document IS NULL THEN
    -- No work has a label for its id, so the label itself is an unknown id.
    RETURN QUERY SELECT p_ref, p_ref;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_document,
    CASE WHEN collaboration.anonymous_grading_on(v_assignment, v_actor.institution_id) THEN p_ref ELSE v_document END;
END
$$;

CREATE FUNCTION collaboration.resolve_student_ref(p_assignment_id uuid, p_ref uuid)
RETURNS TABLE (student_id uuid, shown_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_student uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT collaboration.work_refs_use_labels() OR p_ref IS NULL OR p_ref = v_actor.user_id OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT p_ref, p_ref;
    RETURN;
  END IF;

  PERFORM collaboration.hold_anonymous_grading(p_assignment_id);

  IF collaboration.anonymous_grading_on(p_assignment_id, v_actor.institution_id) THEN
    IF collaboration.anonymous_grading_hides(p_assignment_id) THEN
      v_student := collaboration.anonymous_grading_student(p_assignment_id, p_ref);
    END IF;
    RETURN QUERY SELECT coalesce(v_student, pg_catalog.gen_random_uuid()), p_ref;
    RETURN;
  END IF;
  v_student := collaboration.anonymous_grading_student(p_assignment_id, p_ref);
  RETURN QUERY SELECT v_student, v_student;
END
$$;

-- The ids to show for works of any assignments, for lists. STABLE: called in the statement that reads
-- the ids and the names, it sees the same state as that statement. A work outside the caller's
-- institution, or one that does not exist, has no row. Only for ids that the server's own query found.
CREATE FUNCTION collaboration.shown_work_refs(p_document_ids text[])
RETURNS TABLE (document_id text, shown_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  WITH work AS MATERIALIZED (
    SELECT d.id, s.assignment_id, s.principal_id
      FROM (SELECT DISTINCT u.id FROM pg_catalog.unnest(p_document_ids) AS u(id)) d
      CROSS JOIN LATERAL collaboration.document_scope(d.id) s
     WHERE s.institution_id = v_actor.institution_id
  ), assignment AS MATERIALIZED (
    SELECT a.assignment_id FROM (SELECT DISTINCT w.assignment_id FROM work w WHERE w.assignment_id IS NOT NULL) a
     WHERE collaboration.work_refs_use_labels()
       AND collaboration.anonymous_grading_on(a.assignment_id, v_actor.institution_id)
  ), closed AS (
    SELECT w.assignment_id, pg_catalog.array_agg(w.id) AS ids
      FROM work w JOIN assignment a ON a.assignment_id = w.assignment_id
     WHERE w.principal_id IS DISTINCT FROM v_actor.user_id
     GROUP BY w.assignment_id
  )
  SELECT w.id, w.id FROM work w
   WHERE w.principal_id IS NOT DISTINCT FROM v_actor.user_id
      OR NOT EXISTS (SELECT 1 FROM assignment a WHERE a.assignment_id = w.assignment_id)
  UNION ALL
  -- Someone without a teaching relation gets no row: neither the id nor a label.
  SELECT x.document_id, x.shown_id FROM closed c
    CROSS JOIN LATERAL collaboration.anonymous_work_shown_ids(c.assignment_id, c.ids) x
   WHERE collaboration.anonymous_grading_hides(c.assignment_id);
END
$$;

-- The same for students of one assignment. An assignment outside the caller's institution has no rows.
CREATE FUNCTION collaboration.shown_student_refs(p_assignment_id uuid, p_student_ids uuid[])
RETURNS TABLE (student_id uuid, shown_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id) THEN
    RETURN;
  END IF;
  IF NOT (collaboration.work_refs_use_labels()
          AND collaboration.anonymous_grading_on(p_assignment_id, v_actor.institution_id)) THEN
    RETURN QUERY SELECT DISTINCT u.id, u.id FROM pg_catalog.unnest(p_student_ids) AS u(id) WHERE u.id IS NOT NULL;
    RETURN;
  END IF;
  IF v_actor.user_id = ANY (p_student_ids) THEN
    RETURN QUERY SELECT v_actor.user_id, v_actor.user_id;
  END IF;
  IF collaboration.anonymous_grading_hides(p_assignment_id) THEN
    RETURN QUERY SELECT x.student_id, x.shown_id
      FROM collaboration.anonymous_grading_shown_ids(p_assignment_id,
             pg_catalog.array_remove(p_student_ids, v_actor.user_id)) x;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION collaboration.work_refs_use_labels(), collaboration.anonymous_grading_on(uuid, uuid), collaboration.hold_anonymous_grading(uuid),
  collaboration.anonymous_work_ref_label(text), collaboration.resolve_work_ref(text),
  collaboration.resolve_student_ref(uuid, uuid), collaboration.shown_work_refs(text[]),
  collaboration.shown_student_refs(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.resolve_work_ref(text), collaboration.resolve_student_ref(uuid, uuid),
  collaboration.shown_work_refs(text[]), collaboration.shown_student_refs(uuid, uuid[]) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.shown_student_refs(uuid, uuid[]);
DROP FUNCTION collaboration.shown_work_refs(text[]);
DROP FUNCTION collaboration.resolve_student_ref(uuid, uuid);
DROP FUNCTION collaboration.resolve_work_ref(text);
DROP FUNCTION collaboration.anonymous_work_ref_label(text);
DROP FUNCTION collaboration.hold_anonymous_grading(uuid);
DROP FUNCTION collaboration.anonymous_grading_on(uuid, uuid);
DROP FUNCTION collaboration.work_refs_use_labels();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
