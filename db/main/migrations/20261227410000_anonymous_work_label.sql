-- migrate:up
-- ARH-S8c (follows 20261227400000): while a student's name is hidden, an answer carries a label
-- per assignment instead of the person's id. A work has a label of its own in the same way.
--
--   collaboration.anonymous_work_label       one label per work and enabled event, random, so
--                                            nothing can be computed from it or about it. Turning
--                                            anonymous grading off and on again gives new ones.
--   collaboration.works_of_assignment        every work of an assignment, also of a student who
--                                            has left the course.
--   app.open_student_work                    unchanged, except that beginning a work takes the lock
--                                            of anonymous grading before the assignment's row.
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

-- Whoever begins a work (app.open_student_work, below) already holds this lock, taken before the
-- assignment's row, so the trigger never waits for it while holding a row.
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
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The body of 20261227376500, with the lock of anonymous grading added.
CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
 RETURNS TABLE(outcome text, document_id text, evidence_profile_id text, current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
  v_team uuid;
  v_holder uuid;
  v_link boolean := false;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- NF-S-TIM-DOK-SRV-2: with a shared document a member of a team opens the
  -- team's one document, held by the member who started it. The team lock comes before the assignment
  -- row, in the order of app.team_action and app.set_assignment_team_setting.
  -- A holder who is no longer a member opens nothing of it (not_found).
  v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  IF v_team IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  END IF;
  -- Only an explicit start can begin a work. The new work's label needs this lock, so it is taken
  -- here, after the team's lock and before the assignment's row: the order of
  -- app.set_assignment_team_setting. Taken later, in the trigger, the two could wait for each other.
  IF p_start IS TRUE THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('anonymous_grading:' || p_assignment_id::text, 0));
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT t.holder_id INTO v_holder FROM evidence.team_document t
   WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
     AND (t.team_id = v_team OR t.holder_id = v_actor.user_id)
   ORDER BY (t.team_id = v_team) DESC NULLS LAST
   LIMIT 1;
  IF v_holder IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM evidence.team_document t
                    WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
                      AND t.holder_id = v_holder AND t.team_id = v_team) THEN
      -- The own work is another team's document, or the team's document of a
      -- team the actor has left.
      RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_actor.user_id := v_holder;
  ELSIF v_team IS NOT NULL THEN
    -- The team has no document yet: only an explicit start makes one. An
    -- opening binds nothing, also when the member has a work of their own.
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_link := true;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document_v4() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  IF v_link THEN
    -- A work with a submission request, whatever became of it (awaiting its
    -- record, submitted or withdrawn), stays its author's own; another member
    -- starts the team's document. The document row is locked first, as
    -- app.request_submission locks it, and the requests are read after the wait.
    PERFORM 1 FROM evidence.document d
     WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_actor.user_id
     ORDER BY d.id
       FOR UPDATE;
    IF EXISTS (SELECT 1 FROM evidence.submission_request q
                WHERE q.project_id = v_project_id AND q.institution_id = v_actor.institution_id
                  AND q.principal_id = v_actor.user_id) THEN
      RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
    SELECT d.id, d.institution_id, p_assignment_id, v_team, d.principal_id
      FROM evidence.document d
     WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_actor.user_id
     ORDER BY d.created_at, d.id
     LIMIT 1;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$function$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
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
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The body of 20261227376500.
CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
 RETURNS TABLE(outcome text, document_id text, evidence_profile_id text, current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
  v_team uuid;
  v_holder uuid;
  v_link boolean := false;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- NF-S-TIM-DOK-SRV-2: with a shared document a member of a team opens the
  -- team's one document, held by the member who started it. The team lock comes before the assignment
  -- row, in the order of app.team_action and app.set_assignment_team_setting.
  -- A holder who is no longer a member opens nothing of it (not_found).
  v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  IF v_team IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT t.holder_id INTO v_holder FROM evidence.team_document t
   WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
     AND (t.team_id = v_team OR t.holder_id = v_actor.user_id)
   ORDER BY (t.team_id = v_team) DESC NULLS LAST
   LIMIT 1;
  IF v_holder IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM evidence.team_document t
                    WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
                      AND t.holder_id = v_holder AND t.team_id = v_team) THEN
      -- The own work is another team's document, or the team's document of a
      -- team the actor has left.
      RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_actor.user_id := v_holder;
  ELSIF v_team IS NOT NULL THEN
    -- The team has no document yet: only an explicit start makes one. An
    -- opening binds nothing, also when the member has a work of their own.
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_link := true;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document_v4() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  IF v_link THEN
    -- A work with a submission request, whatever became of it (awaiting its
    -- record, submitted or withdrawn), stays its author's own; another member
    -- starts the team's document. The document row is locked first, as
    -- app.request_submission locks it, and the requests are read after the wait.
    PERFORM 1 FROM evidence.document d
     WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_actor.user_id
     ORDER BY d.id
       FOR UPDATE;
    IF EXISTS (SELECT 1 FROM evidence.submission_request q
                WHERE q.project_id = v_project_id AND q.institution_id = v_actor.institution_id
                  AND q.principal_id = v_actor.user_id) THEN
      RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
    SELECT d.id, d.institution_id, p_assignment_id, v_team, d.principal_id
      FROM evidence.document d
     WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_actor.user_id
     ORDER BY d.created_at, d.id
     LIMIT 1;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$function$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE USAGE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;
