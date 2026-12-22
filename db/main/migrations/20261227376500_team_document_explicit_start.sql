-- migrate:up
-- ARH-SRV-7 (docs/contracts/work-team-v1.md, "Zajednički dokument"): the
-- team's shared document begins with an explicit start by a current member.
--   no document yet, start false        not_started, nothing is bound
--   start true, no own work             a new work becomes the team's document
--   start true, own work not submitted  that work becomes the team's document
--   start true, own work with a request not_accepting, nothing is bound
-- A team that has its document, and a student without a team, read as before.
-- The shape of the answer, signature, owner and grants stay.
-- app.team_document_not_started(assignment) is new: whether the caller's team
-- still has to start its document. The readers of the caller's work state ask
-- it, so a state says the same as an opening without a start.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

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

-- Only of the caller, from the session; false without a session, without a
-- team that shares a document, and once the team has its document.
CREATE FUNCTION app.team_document_not_started(p_assignment_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT a.institution_id, app.shared_document_team_of(p_assignment_id, a.user_id) AS team_id
              FROM app.current_actor() a) c
     WHERE c.team_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM evidence.team_document t
                        WHERE t.team_id = c.team_id AND t.institution_id = c.institution_id))
$$;
REVOKE ALL ON FUNCTION app.team_document_not_started(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_not_started(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
DO $$
BEGIN
  RAISE EXCEPTION 'forward-only migration: correct it with a new one';
END
$$;
