-- migrate:up
-- ARH-S8c (follows 20261227220000): while a student's name is hidden, an answer carries a label
-- per assignment instead of the person's id. A work has a label of its own in the same way.
--
--   collaboration.anonymous_work_label       one label per work and enabled event, random, so
--                                            nothing can be computed from it or about it. Turning
--                                            anonymous grading off and on again gives new ones.
--   collaboration.works_of_assignment        every work of an assignment, also of a student who
--                                            has left the course.
--   collaboration.anonymous_work_shown_ids   what the caller's answer carries for each work: the
--                                            label while the names are hidden from the caller,
--                                            otherwise the id itself. Only for ids the server read
--                                            itself, never for one that came with a request.
--                                            It takes no lock: call it only in the statement that
--                                            reads the id and the name, or under the shared lock of
--                                            the assignment. Otherwise anonymous grading may be
--                                            turned on in between, and a name read before gets a label.
--   collaboration.anonymous_work_of_label    the way back. While hidden only the label of the
--                                            latest enabled event finds its work; after the reveal
--                                            every label does; after anonymous grading was turned
--                                            off none does. Anything else is null.
--
-- A label is written in two places: when anonymous grading is turned on, for the works that
-- exist, and when a work begins while it is on. Both hold the lock of the assignment that
-- collaboration.set_anonymous_grading takes (shared for a new work) and read the state in a
-- later statement, so a work that begins at the same moment is seen by one of the two.
--
-- Who may comes from relations only (C-23): collaboration.anonymous_grading_relation decides, so
-- only a teacher of the assignment gets or resolves a label. A resolved id gives no access: every
-- read still checks the caller's relation to that work. Hidden without a label is an error
-- (ZD500), never a fall back to the id. ZD401 without a session.
-- Retention: the label belongs to the assignment, like the trail of anonymous grading (data
-- class 16, Ductus docs/privacy/06-klase-podataka.md); D-30 decides its period.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- No access check of its own, so only the functions below may call it.
CREATE FUNCTION collaboration.works_of_assignment(p_assignment_id uuid, p_institution_id uuid)
RETURNS TABLE (document_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id
    FROM evidence.project p
    JOIN evidence.document d ON d.project_id = p.id AND d.institution_id = p.institution_id
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION collaboration.works_of_assignment(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.works_of_assignment(uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- event_id is the enabled event's id. As for collaboration.anonymous_grading_key no foreign key
-- says so; the trigger below checks it, and that the work is one of the assignment.
CREATE TABLE collaboration.anonymous_work_label (
  label uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  event_id bigint NOT NULL,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (event_id, document_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX anonymous_work_label_assignment_idx
  ON collaboration.anonymous_work_label (assignment_id, institution_id);
CREATE INDEX anonymous_work_label_document_idx ON collaboration.anonymous_work_label (document_id);
COMMENT ON TABLE collaboration.anonymous_work_label IS
  'Label that stands for a work while an assignment is graded anonymously (ARH-S8c), one per work and enabled event, append-only, read by no runtime role. Data class 16; retention waits for D-30.';
CREATE TRIGGER anonymous_work_label_append_only
  BEFORE UPDATE OR DELETE ON collaboration.anonymous_work_label
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER anonymous_work_label_no_truncate
  BEFORE TRUNCATE ON collaboration.anonymous_work_label
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE collaboration.anonymous_work_label ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.anonymous_work_label FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the table.
CREATE POLICY anonymous_work_label_owner ON collaboration.anonymous_work_label
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.anonymous_work_label FROM PUBLIC, ductus_app, ductus_auth;

-- A label never equals the id of a work, so a value is one or the other. The new-work trigger
-- below checks the same the other way round.
CREATE FUNCTION collaboration.anonymous_work_label_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM collaboration.anonymous_grading_event e
                  WHERE e.id = NEW.event_id AND e.assignment_id = NEW.assignment_id
                    AND e.institution_id = NEW.institution_id AND e.kind = 'enabled')
     OR NOT EXISTS (SELECT 1 FROM collaboration.works_of_assignment(NEW.assignment_id, NEW.institution_id) w
                     WHERE w.document_id = NEW.document_id) THEN
    RAISE EXCEPTION 'work label of another assignment' USING ERRCODE = 'ZD500';
  END IF;
  IF (collaboration.document_scope(NEW.label::text)).institution_id IS NOT NULL THEN
    RAISE EXCEPTION 'work label is taken' USING ERRCODE = 'ZD500';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER anonymous_work_label_checked
  BEFORE INSERT ON collaboration.anonymous_work_label
  FOR EACH ROW EXECUTE FUNCTION collaboration.anonymous_work_label_check();

CREATE FUNCTION collaboration.anonymous_grading_add_work_labels() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO collaboration.anonymous_work_label (event_id, assignment_id, institution_id, document_id)
  SELECT NEW.id, NEW.assignment_id, NEW.institution_id, w.document_id
    FROM collaboration.works_of_assignment(NEW.assignment_id, NEW.institution_id) w;
  RETURN NULL;
END
$$;
CREATE TRIGGER anonymous_grading_event_add_work_labels
  AFTER INSERT ON collaboration.anonymous_grading_event
  FOR EACH ROW WHEN (NEW.kind = 'enabled')
  EXECUTE FUNCTION collaboration.anonymous_grading_add_work_labels();

-- Whoever begins a work holds the assignment FOR SHARE (app.lock_student_assignment), which
-- collaboration.set_anonymous_grading never waits for, so the lock here cannot deadlock with it.
CREATE FUNCTION collaboration.anonymous_work_label_new_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_assignment_id uuid;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF NEW.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     AND EXISTS (SELECT 1 FROM collaboration.anonymous_work_label l WHERE l.label = NEW.id::uuid) THEN
    RAISE EXCEPTION 'the id of the work is taken' USING ERRCODE = 'ZD500';
  END IF;
  SELECT s.assignment_id INTO STRICT v_assignment_id FROM collaboration.document_scope(NEW.id) s;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'anonymous_grading:' || v_assignment_id::text, 0));
  v_latest := collaboration.anonymous_grading_latest(v_assignment_id, NEW.institution_id);
  IF v_latest.kind = 'enabled' THEN
    INSERT INTO collaboration.anonymous_work_label (event_id, assignment_id, institution_id, document_id)
    VALUES (v_latest.id, v_assignment_id, NEW.institution_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION collaboration.anonymous_work_shown_ids(p_assignment_id uuid, p_document_ids text[])
RETURNS TABLE (document_id text, shown_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_event_id bigint;
  v_rel record;
BEGIN
  PERFORM institution.require_actor();
  IF NOT collaboration.anonymous_grading_hides(p_assignment_id) THEN
    RETURN QUERY SELECT DISTINCT d.id, d.id FROM pg_catalog.unnest(p_document_ids) AS d(id) WHERE d.id IS NOT NULL;
    RETURN;
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  v_event_id := (collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id)).id;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_document_ids) AS d(id)
              WHERE d.id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM collaboration.anonymous_work_label l
                                 WHERE l.event_id = v_event_id AND l.document_id = d.id)) THEN
    RAISE EXCEPTION 'anonymous work label missing' USING ERRCODE = 'ZD500';
  END IF;
  RETURN QUERY
  SELECT l.document_id, l.label::text FROM collaboration.anonymous_work_label l
   WHERE l.event_id = v_event_id AND l.document_id = ANY (p_document_ids);
END
$$;

CREATE FUNCTION collaboration.anonymous_work_of_label(p_label uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_label collaboration.anonymous_work_label;
  v_latest collaboration.anonymous_grading_event;
  v_rel record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_label FROM collaboration.anonymous_work_label l WHERE l.label = p_label;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(v_label.assignment_id);
  IF v_rel.relation IS NULL THEN
    RETURN NULL;
  END IF;
  v_latest := collaboration.anonymous_grading_latest(v_label.assignment_id, v_label.institution_id);
  IF v_latest.kind = 'revealed' OR (v_latest.kind = 'enabled' AND v_latest.id = v_label.event_id) THEN
    RETURN v_label.document_id;
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION collaboration.anonymous_work_label_check(), collaboration.anonymous_grading_add_work_labels(),
  collaboration.anonymous_work_label_new_work(), collaboration.anonymous_work_shown_ids(uuid, text[]),
  collaboration.anonymous_work_of_label(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.anonymous_work_label_new_work() TO ductus_evidence;
GRANT EXECUTE ON FUNCTION collaboration.anonymous_work_shown_ids(uuid, text[]),
  collaboration.anonymous_work_of_label(uuid) TO ductus_app;

SET LOCAL ROLE ductus_evidence;
CREATE TRIGGER document_add_anonymous_work_label
  AFTER INSERT ON evidence.document
  FOR EACH ROW EXECUTE FUNCTION collaboration.anonymous_work_label_new_work();

-- Assignments that are hidden now. Both triggers are in place and hold their tables until this
-- commits, so no work or event is missed.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.anonymous_work_label (event_id, assignment_id, institution_id, document_id)
SELECT e.id, e.assignment_id, e.institution_id, w.document_id
  FROM (SELECT DISTINCT ON (l.assignment_id) l.* FROM collaboration.anonymous_grading_event l
         ORDER BY l.assignment_id, l.id DESC) e
  CROSS JOIN LATERAL collaboration.works_of_assignment(e.assignment_id, e.institution_id) w
 WHERE e.kind = 'enabled';

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT USAGE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP TRIGGER document_add_anonymous_work_label ON evidence.document;
SET LOCAL ROLE ductus_identity;
DROP TRIGGER anonymous_grading_event_add_work_labels ON collaboration.anonymous_grading_event;
DROP FUNCTION collaboration.anonymous_work_of_label(uuid);
DROP FUNCTION collaboration.anonymous_work_shown_ids(uuid, text[]);
DROP FUNCTION collaboration.anonymous_work_label_new_work();
DROP FUNCTION collaboration.anonymous_grading_add_work_labels();
DROP TABLE collaboration.anonymous_work_label;
DROP FUNCTION collaboration.anonymous_work_label_check();
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION collaboration.works_of_assignment(uuid, uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE USAGE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;
