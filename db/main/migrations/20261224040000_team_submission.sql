-- migrate:up
-- NF-S-TIM-DOK-SRV-3 (Ductus#2071; contract docs/contracts/work-team-v1.md,
-- "Zajednički dokument", step 3): the submission of a team's shared document.
-- Step 3 of three after 20261223380000 (the evidence chain of the document).
--
-- Who (C-23, from the relation): any current member of the team (a student of
-- the course, teams on, mode shared_document) submits, reads the receipt and
-- the record, and withdraws the team's submission; anyone else, a member who
-- left included, gets the answer for a work that is not theirs, as before.
--
-- The chain stays one (rule 14): the submission, its request, its receipt and
-- its withdrawal keep the holder of the team's document as their principal,
-- in the same format as an own work. What is new is who acted:
--   evidence.team_submission             the submission of a team's document:
--                                        the team, and the member whose session
--                                        submitted it (the clicker)
--   evidence.team_submission_member      every current member of the team at
--                                        that moment, with the server time of
--                                        the submission: the confirmation of
--                                        each member (rule 11)
--   evidence.team_submission_withdrawal  the member whose session withdrew a
--                                        submission of a team's document
--   evidence.team_submission_request     at the click that asks to submit: the
--                                        member who clicked and the current
--                                        members at that moment; the recorded
--                                        submission takes both from it, so a
--                                        member who records another's request
--                                        is not taken for the clicker
-- All four are written only inside the functions below and never changed.
--
-- The declaration (decision A of the orchestrator): the triggers of the
-- declaration key on the principal, so the holder's declaration is the team's
-- one, as before; a member's own declaration and its later addition are the
-- task IZJAVA-SRV, not this one.
--
-- The deadline (orchestrator decision): a request for the team's document is
-- judged against the team's deadline, the assignment's with the extensions
-- for all students (app.team_effective_due_at). A member's own extension or
-- late exception does not move it; an exception for a whole team is a later
-- task. Any other work keeps the student's own deadline and exception.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, collaboration, institution, assistant TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The current members of a team whose work is its shared document: for the
-- confirmation of each member at a submission.
CREATE FUNCTION app.shared_document_members_now(p_assignment_id uuid, p_team_id uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.student_id
    FROM institution.work_team_members_now(p_assignment_id) m
   WHERE m.team_id = p_team_id
     AND app.shared_document_team_of(p_assignment_id, m.student_id) = p_team_id
$$;
REVOKE ALL ON FUNCTION app.shared_document_members_now(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.shared_document_members_now(uuid, uuid) TO ductus_evidence;

-- The team's deadline on the assignment, for a student of it: the latest
-- extension for all students, else the version's deadline; no extension for
-- one student counts.
CREATE FUNCTION app.team_effective_due_at(p_assignment_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT institution.effective_due_at(a.id, NULL)
    FROM institution.assignment a
    JOIN app.current_actor() c ON a.institution_id = c.institution_id
   WHERE a.id = p_assignment_id
     AND institution.work_relation(c.user_id, a.id) = 'student'
$$;
REVOKE ALL ON FUNCTION app.team_effective_due_at(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_effective_due_at(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The key the team's withdrawal row carries the institution with.
-- squawk-ignore disallowed-unique-constraint, constraint-missing-not-valid
ALTER TABLE evidence.submission_withdrawal ADD CONSTRAINT evidence_submission_withdrawal_id_institution_key UNIQUE (id, institution_id);

CREATE TABLE evidence.team_submission (
  submission_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  -- The member whose session submitted the team's document.
  submitted_by uuid NOT NULL,
  -- The server time of the click, as the submission and its receipt hold it.
  submitted_at timestamptz NOT NULL,
  UNIQUE (submission_id, institution_id),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.submission (id, institution_id)
);

CREATE TABLE evidence.team_submission_member (
  submission_id uuid NOT NULL,
  member_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (submission_id, member_id),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.team_submission (submission_id, institution_id)
);
CREATE INDEX team_submission_member_member_idx ON evidence.team_submission_member (member_id, institution_id);

CREATE TABLE evidence.team_submission_withdrawal (
  withdrawal_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The member whose session withdrew the team's submission.
  withdrawn_by uuid NOT NULL,
  withdrawn_at timestamptz NOT NULL,
  FOREIGN KEY (withdrawal_id, institution_id) REFERENCES evidence.submission_withdrawal (id, institution_id)
);

CREATE TABLE evidence.team_submission_request (
  request_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The holder, the principal of the request.
  principal_id uuid NOT NULL,
  team_id uuid NOT NULL,
  -- The member whose session asked to submit the team's document.
  requested_by uuid NOT NULL,
  -- The current members of the team at that click, the clicker included.
  member_ids uuid[] NOT NULL,
  FOREIGN KEY (request_id, institution_id, principal_id)
    REFERENCES evidence.submission_request (id, institution_id, principal_id)
);

-- Written only inside the functions below; never changed, also not by the owner.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['team_submission', 'team_submission_member', 'team_submission_withdrawal',
                           'team_submission_request'] LOOP
    EXECUTE format('ALTER TABLE evidence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE evidence.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON evidence.%I TO ductus_evidence USING (true) WITH CHECK (true)',
                   'evidence_' || t || '_owner', t);
    EXECUTE format('REVOKE ALL ON evidence.%I FROM PUBLIC, ductus_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON evidence.%I '
                   'FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON evidence.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change()', t || '_no_truncate', t);
  END LOOP;
END
$$;

-- The holder of the team's document of the user's current team on the
-- assignment, or NULL (no shared-document team, or its document not opened).
CREATE FUNCTION app.team_submission_holder(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.holder_id FROM evidence.team_document t
   WHERE t.assignment_id = p_assignment_id
     AND t.team_id = app.shared_document_team_of(p_assignment_id, p_user_id)
$$;
REVOKE ALL ON FUNCTION app.team_submission_holder(uuid, uuid) FROM PUBLIC;

-- The principal of the user's submission on the assignment: the holder of the
-- team's document for a current member, else the user. A holder who left the
-- team of a document she held gets NULL: the chain is the team's, and its
-- state, history and code are no longer hers to read.
CREATE FUNCTION app.team_submission_principal(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(
    app.team_submission_holder(p_assignment_id, p_user_id),
    CASE WHEN EXISTS (SELECT 1 FROM evidence.team_document t
                       WHERE t.assignment_id = p_assignment_id AND t.holder_id = p_user_id)
         THEN NULL ELSE p_user_id END)
$$;
REVOKE ALL ON FUNCTION app.team_submission_principal(uuid, uuid) FROM PUBLIC;

-- The same for a document: the holder when it is the team's document of the
-- user's current team, else the user. Current membership of the document's
-- team already pins the document to the user's institution.
CREATE FUNCTION app.team_submission_principal_of_document(p_document_id text, p_user_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT t.holder_id FROM evidence.team_document t
      WHERE t.document_id = p_document_id
        AND app.shared_document_team_of(t.assignment_id, p_user_id) = t.team_id),
    p_user_id)
$$;
REVOKE ALL ON FUNCTION app.team_submission_principal_of_document(text, uuid) FROM PUBLIC;

-- Whether the user acts on a submission whose principal is p_principal_id: for
-- a team's document while a current member of its team (the holder after
-- leaving not), for any other work only its own student.
CREATE FUNCTION app.team_submission_acts_for(p_assignment_id uuid, p_principal_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN app.team_document_team(p_assignment_id, p_principal_id) IS NOT NULL
      THEN app.team_submission_holder(p_assignment_id, p_user_id) IS NOT DISTINCT FROM p_principal_id
    ELSE p_principal_id = p_user_id
  END
$$;
REVOKE ALL ON FUNCTION app.team_submission_acts_for(uuid, uuid, uuid) FROM PUBLIC;

-- At a new request to submit the team's document: the member who clicked and
-- the current members at that click. Called by app.request_submission under
-- the team lock, only when the click wrote the request; nothing for any other
-- work.
CREATE FUNCTION evidence.record_team_submission_request(p_request_id uuid, p_clicker_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  INSERT INTO evidence.team_submission_request (request_id, institution_id, principal_id, team_id, requested_by, member_ids)
  SELECT q.id, q.institution_id, q.principal_id, t.team_id, p_clicker_id,
         ARRAY(SELECT m.member_id FROM app.shared_document_members_now(t.assignment_id, t.team_id) AS m (member_id)
                ORDER BY m.member_id)
    FROM evidence.submission_request q
    JOIN evidence.team_document t
      ON t.assignment_id = q.assignment_id AND t.institution_id = q.institution_id AND t.holder_id = q.principal_id
   WHERE q.id = p_request_id;
$$;
REVOKE ALL ON FUNCTION evidence.record_team_submission_request(uuid, uuid) FROM PUBLIC;

-- At a recorded submission of a team's document: who asked to submit it, and
-- one confirmation for every member at that click, with the server time of the
-- click; both from the request, never from the member who records it. Called
-- by app.record_submission under the team lock; nothing for any other work.
CREATE FUNCTION evidence.record_team_submission(p_submission_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  INSERT INTO evidence.team_submission (submission_id, institution_id, assignment_id, team_id, submitted_by, submitted_at)
  SELECT s.id, s.institution_id, s.assignment_id, q.team_id, q.requested_by, s.requested_at
    FROM evidence.submission s
    JOIN evidence.team_submission_request q
      ON q.request_id = s.submission_request_id AND q.institution_id = s.institution_id
   WHERE s.id = p_submission_id;
  INSERT INTO evidence.team_submission_member (submission_id, member_id, institution_id, confirmed_at)
  SELECT u.submission_id, m.member_id, u.institution_id, u.submitted_at
    FROM evidence.team_submission u
    JOIN evidence.submission s ON s.id = u.submission_id AND s.institution_id = u.institution_id
    JOIN evidence.team_submission_request q
      ON q.request_id = s.submission_request_id AND q.institution_id = s.institution_id
    CROSS JOIN LATERAL unnest(q.member_ids) AS m (member_id)
   WHERE u.submission_id = p_submission_id;
$$;
REVOKE ALL ON FUNCTION evidence.record_team_submission(uuid) FROM PUBLIC;

-- At a withdrawal of a submission of a team's document: who withdrew it.
CREATE FUNCTION evidence.record_team_withdrawal(p_withdrawal_id uuid, p_withdrawer_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  INSERT INTO evidence.team_submission_withdrawal (withdrawal_id, institution_id, withdrawn_by, withdrawn_at)
  SELECT w.id, w.institution_id, p_withdrawer_id, w.withdrawn_at
    FROM evidence.submission_withdrawal w
   WHERE w.id = p_withdrawal_id
     AND app.team_document_team(w.assignment_id, w.principal_id) IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION evidence.record_team_withdrawal(uuid, uuid) FROM PUBLIC;

-- The caller's own confirmations of the team's submissions on the assignment,
-- while a current member of the team; for the history route (an additive field,
-- null for an own work).
CREATE FUNCTION app.my_team_submission_confirmations(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, confirmed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.submission_id, c.confirmed_at
    FROM app.current_actor() a
    JOIN evidence.team_submission_member c ON c.member_id = a.user_id AND c.institution_id = a.institution_id
    JOIN evidence.submission s ON s.id = c.submission_id AND s.institution_id = c.institution_id
   WHERE s.assignment_id = p_assignment_id
     AND app.team_submission_acts_for(s.assignment_id, s.principal_id, a.user_id)
$$;
REVOKE ALL ON FUNCTION app.my_team_submission_confirmations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_team_submission_confirmations(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.team_submission_principal(uuid, uuid) TO ductus_identity;

-- The submission paths, each changed in place as 20261223380000 did; the bodies
-- are not repeated, and every replacement must apply exactly once. Every
-- mismatch is collected first, so one run names all of them.
DO $do$
DECLARE
  v record;
  v_def text;
  v_bad text[] := ARRAY[]::text[];
  v_fn text[];
  v_old text[];
  v_new text[];
BEGIN
  SELECT pg_catalog.array_agg(t.fn ORDER BY t.n), pg_catalog.array_agg(t.old ORDER BY t.n),
         pg_catalog.array_agg(t.new ORDER BY t.n)
    INTO v_fn, v_old, v_new
    FROM (VALUES
    -- A current member requests the submission of the team's document in the
    -- holder's name: the principal of every row below is the holder.
    (1, 'app.request_submission(text,bigint)',
     $p$  SELECT pr.* INTO v_project
    FROM evidence.document d
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: a current member submits the team's document in the
  -- name of its holder (one chain, rule 14).
  v_actor.user_id := app.team_submission_principal_of_document(p_document_id, v_actor.user_id);
  SELECT pr.* INTO v_project
    FROM evidence.document d
$p$),
    (2, 'app.request_submission(text,bigint)',
     $p$    IF app.team_document_left(v_project.assignment_id, v_actor.user_id) THEN
$p$,
     $p$    -- NF-S-TIM-DOK-SRV-3: the clicker still a current member of the team.
    IF app.team_submission_holder(v_project.assignment_id, (SELECT a.user_id FROM app.current_actor() a))
       IS DISTINCT FROM v_actor.user_id THEN
$p$),
    (3, 'app.record_submission(uuid,text)',
     $p$     AND s.principal_id = v_actor.user_id;
$p$,
     $p$     AND app.team_submission_acts_for(s.assignment_id, s.principal_id, v_actor.user_id);
$p$),
    (4, 'app.record_submission(uuid,text)',
     $p$  IF app.team_document_team(v_request.assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_request.assignment_id);
    IF app.team_document_left(v_request.assignment_id, v_actor.user_id) THEN
$p$,
     $p$  IF app.team_document_team(v_request.assignment_id, v_request.principal_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_request.assignment_id);
    -- NF-S-TIM-DOK-SRV-3: any current member, the holder after leaving not.
    IF app.team_submission_holder(v_request.assignment_id, v_actor.user_id) IS DISTINCT FROM v_request.principal_id THEN
$p$),
    (5, 'app.record_submission(uuid,text)',
     $p$  RETURN QUERY SELECT 'recorded'::text, v_id,$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: who asked to submit the team's document, and the
  -- confirmation of every member at that click (rule 11), from the request.
  PERFORM evidence.record_team_submission(v_id);
  RETURN QUERY SELECT 'recorded'::text, v_id,$p$),
    (6, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$s.principal_id=v_actor.user_id;
$p$,
     $p$app.team_submission_acts_for(s.assignment_id,s.principal_id,v_actor.user_id);
$p$),
    (7, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$VALUES(v_submission.id,v_actor.institution_id,v_actor.user_id,$p$,
     $p$VALUES(v_submission.id,v_actor.institution_id,v_submission.principal_id,$p$),
    (8, 'app.attach_submission_receipt(uuid,text,jsonb)',
     $p$i.principal_id=v_actor.user_id;
$p$,
     $p$app.team_submission_acts_for(
      (SELECT s.assignment_id FROM evidence.submission s WHERE s.id=i.submission_id),i.principal_id,v_actor.user_id);
$p$),
    (9, 'app.read_submission_record(uuid)',
     $p$     AND s.principal_id = v_actor.user_id
     -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
     AND NOT app.team_document_left(s.assignment_id, s.principal_id);
$p$,
     $p$     -- NF-S-TIM-DOK-SRV-3: of a team's document for any current member.
     AND app.team_submission_acts_for(s.assignment_id, s.principal_id, v_actor.user_id);
$p$),
    (10, 'app.read_submission_receipt(uuid)',
     $p$s.principal_id=v_actor.user_id
      AND NOT evidence.submission_withdrawn(s.id)
      -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
      AND NOT app.team_document_left(s.assignment_id, s.principal_id);
$p$,
     $p$app.team_submission_acts_for(s.assignment_id,s.principal_id,v_actor.user_id)
      AND NOT evidence.submission_withdrawn(s.id);
$p$),
    (11, 'app.read_submission_receipt(uuid)',
     $p$      AND r.principal_id=v_actor.user_id;
$p$,
     $p$      AND r.principal_id=(SELECT s.principal_id FROM evidence.submission s WHERE s.id=p_submission_id);
$p$),
    (12, 'app.my_submission_reconstruction(uuid)',
     $p$  IF p_assignment_id IS NULL OR app.team_document_left(p_assignment_id, v_actor.user_id) THEN
$p$,
     $p$  IF p_assignment_id IS NULL THEN
$p$),
    (13, 'app.my_submission_reconstruction(uuid)',
     $p$     AND s.principal_id = v_actor.user_id AND NOT evidence.submission_withdrawn(s.id)
$p$,
     $p$     AND app.team_submission_acts_for(s.assignment_id, s.principal_id, v_actor.user_id)
     AND NOT evidence.submission_withdrawn(s.id)
$p$),
    -- Any current member withdraws the team's submission in the holder's name.
    (14, 'app.withdraw_submission(uuid,text,text)',
     $p$  IF app.team_document_team(p_assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    IF app.team_document_left(p_assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;
    END IF;
  END IF;
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: any current member withdraws the team's submission
  -- in the name of the holder; the holder after leaving the team does not.
  IF app.team_document_team(p_assignment_id, v_actor.user_id) IS NOT NULL
     OR app.team_submission_holder(p_assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    IF app.team_submission_holder(p_assignment_id, v_actor.user_id) IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;
    END IF;
    v_actor.user_id := app.team_submission_holder(p_assignment_id, v_actor.user_id);
  END IF;
$p$),
    (15, 'app.withdraw_submission(uuid,text,text)',
     $p$  -- The packages the submission closed accept again (keep_submitted_package_closed
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: who withdrew a submission of the team's document.
  PERFORM evidence.record_team_withdrawal(v_id, (SELECT a.user_id FROM app.current_actor() a));
  -- The packages the submission closed accept again (keep_submitted_package_closed
$p$),
    (16, 'app.attach_withdrawal_receipt(uuid,text,jsonb)',
     $p$     AND w.principal_id = v_actor.user_id;
$p$,
     $p$     AND app.team_submission_acts_for(w.assignment_id, w.principal_id, v_actor.user_id);
$p$),
    -- The teacher's acceptance (20261223930000): read by any current member, the
    -- holder after leaving not; decided by the teacher only, as before.
    (17, 'app.submission_acceptance(text,uuid)',
     $p$  IF ctx.relation IS NULL OR ctx.student_is_student IS NOT TRUE THEN RAISE SQLSTATE 'ZD404'; END IF;
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: of a team's document for any current member.
  IF ctx.student_is_student IS NOT TRUE
     OR (ctx.relation IS DISTINCT FROM 'teacher'
         AND app.team_submission_acts_for(req.assignment_id, req.principal_id, actor.user_id) IS NOT TRUE) THEN
    RAISE SQLSTATE 'ZD404';
  END IF;
$p$),
    (18, 'app.submission_acceptance(text,uuid)',
     $p$    IF ctx.relation <> 'teacher' OR$p$,
     $p$    IF ctx.relation IS DISTINCT FROM 'teacher' OR$p$),
    -- The team's document is judged against the team's deadline; a member's
    -- own extension or late exception does not move it.
    (19, 'app.request_submission(text,bigint)',
     $p$  v_due := app.student_effective_due_at(v_project.assignment_id);
$p$,
     $p$  v_due := app.student_effective_due_at(v_project.assignment_id);
  -- NF-S-TIM-DOK-SRV-3: the team's deadline for the team's document.
  IF v_due IS NOT NULL AND app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NOT NULL THEN
    v_due := app.team_effective_due_at(v_project.assignment_id);
  END IF;
$p$),
    (20, 'app.request_submission(text,bigint)',
     $p$coalesce(app.student_late_exception_until(v_project.assignment_id), '-infinity'::timestamptz)$p$,
     $p$coalesce(CASE WHEN app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NULL
                     THEN app.student_late_exception_until(v_project.assignment_id) END, '-infinity'::timestamptz)$p$),
    -- The member who clicked and the members at the click, once, by the click
    -- that wrote the request; a later click finds the request and adds nothing.
    (21, 'app.request_submission(text,bigint)',
     $p$  RETURN QUERY SELECT 'requested'::text, v_id, v_now, v_named.revision, v_assignment.current_version;
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-3: the clicker and the members at the click.
  PERFORM evidence.record_team_submission_request(v_id, (SELECT a.user_id FROM app.current_actor() a));
  RETURN QUERY SELECT 'requested'::text, v_id, v_now, v_named.revision, v_assignment.current_version;
$p$)
    ) AS t (n, fn, old, new);

  FOR i IN 1 .. pg_catalog.cardinality(v_fn) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn[i]::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old[i], '')))
       / pg_catalog.length(v_old[i]) <> 1 THEN
      v_bad := v_bad || (i || ' ' || v_fn[i]);
    END IF;
  END LOOP;
  IF pg_catalog.cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-3: the expected text is not there once in: %',
      pg_catalog.array_to_string(v_bad, ', ');
  END IF;
  FOR i IN 1 .. pg_catalog.cardinality(v_fn) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn[i]::regprocedure);
    EXECUTE pg_catalog.replace(v_def, v_old[i], v_new[i]);
  END LOOP;
END
$do$;
-- CREATE OR REPLACE keeps the grants; restated so none is executable by PUBLIC.
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_submission(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.prepare_submission_receipt(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.attach_submission_receipt(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_record(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_receipt(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_submission_reconstruction(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.withdraw_submission(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.attach_withdrawal_receipt(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.submission_acceptance(text, uuid) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The readers of the student's own submission: for a current member, those of
-- the team's submission. Their gate (collaboration.actor_role on the caller's
-- own work) is unchanged; the holder after leaving the team is refused by it.
DO $do$
DECLARE
  v record;
  v_def text;
  v_bad text[] := ARRAY[]::text[];
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.my_submission_state(uuid)',
     $p$app.submission_state_of(p_assignment_id, v_user)$p$,
     $p$app.submission_state_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$),
    ('app.my_submission_history(uuid)',
     $p$app.submission_history_of(p_assignment_id, v_user)$p$,
     $p$app.submission_history_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$),
    ('app.my_submission_confirmation_code(uuid)',
     $p$app.submission_confirmation_code_of(p_assignment_id, v_user)$p$,
     $p$app.submission_confirmation_code_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$)
  ) AS t (fn, old, new) LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> 1 THEN
      v_bad := v_bad || v.fn;
    END IF;
  END LOOP;
  IF pg_catalog.cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-3: the expected text is not there once in: %',
      pg_catalog.array_to_string(v_bad, ', ');
  END IF;
  FOR v IN SELECT * FROM (VALUES
    ('app.my_submission_state(uuid)',
     $p$app.submission_state_of(p_assignment_id, v_user)$p$,
     $p$app.submission_state_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$),
    ('app.my_submission_history(uuid)',
     $p$app.submission_history_of(p_assignment_id, v_user)$p$,
     $p$app.submission_history_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$),
    ('app.my_submission_confirmation_code(uuid)',
     $p$app.submission_confirmation_code_of(p_assignment_id, v_user)$p$,
     $p$app.submission_confirmation_code_of(p_assignment_id, app.team_submission_principal(p_assignment_id, v_user))$p$)
  ) AS t (fn, old, new) LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
REVOKE ALL ON FUNCTION app.my_submission_state(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_submission_history(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_submission_confirmation_code(uuid) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app, collaboration, institution, assistant FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6),
-- and a team's submission recorded in the holder's name by another member
-- cannot go back to a chain only the holder submits. A local database is made
-- again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-3 (20261224040000) does not go down; recreate the local database';
END
$$;
