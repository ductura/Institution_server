-- migrate:up
-- FUN-ASISTENT-POVRATNA-BAZA (asistent-povratna-vjezba-baza; Daniel 29. 11.
-- 2026., FUN2-P4 to P7): a new purpose of the assistant, feedback to the
-- student on a practice assignment, purpose key 'practice_feedback'.
--
--   P5  only an assignment marked as practice (institution.assignment.is_practice,
--       20261201100000, already on main and immutable) may have it;
--   P4  off by default; a teacher of the assignment's course switches it on or
--       off per assignment;
--   P7  every request for it is recorded in assistant.request through
--       assistant.begin_request, exactly as every other request (the same
--       ledger, limits, idempotency and refusals); nothing here writes a
--       request of its own.
--
--   institution.assignment.practice_feedback_enabled
--                      the switch; NOT NULL DEFAULT false, so every existing
--                      assignment keeps it off; a CHECK holds it to practice
--                      assignments, so the rule lives in the row itself
--   audit.assistant_practice_feedback_event
--                      append-only trail of every change, written in the call
--                      that makes it
--   app.assignment_practice_feedback_switch(assignment, on)
--                      only a teacher of the assignment's course sets it
--   app.assignment_practice_feedback_read(assignment)
--                      the same teacher reads it
--   app.my_practice_feedback_available(assignment)
--                      a student of the assignment reads whether the purpose
--                      is open now; anyone else not_found
--   assistant.policy_allows
--                      the purpose passes exactly when the assignment is a
--                      practice one with the switch on, its AI policy is not
--                      prohibited, it is not "summary only", and the request
--                      names the assignment's own catalogue version. It is
--                      not listed on a version's ai_purposes (no released
--                      catalogue holds it, so the key cannot be listed there);
--                      every other purpose passes exactly as before.
--
-- The purpose catalogue is not changed: purpose_catalog_keys, the CHECKs on
-- the catalogue version and begin_request stay as they are (catalogue 3 is
-- not released here; its content belongs to the code catalogue,
-- server/domain/assistant/purpose-catalog.ts). A request for the purpose
-- carries the catalogue version of its assignment, as every request does.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation (also an
-- unknown assignment or one of a mentorship, C-23), ZD422 invalid input or an
-- assignment that is not a practice one.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA assistant, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A constant default keeps every existing assignment off.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.assignment ADD COLUMN practice_feedback_enabled boolean NOT NULL DEFAULT false;
-- Every existing row is off, so the check holds at once.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.assignment ADD CONSTRAINT assignment_practice_feedback_check
  CHECK (NOT practice_feedback_enabled OR is_practice);

CREATE TABLE audit.assistant_practice_feedback_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  assignment_id uuid NOT NULL,
  enabled boolean NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX assistant_practice_feedback_event_assignment_idx
  ON audit.assistant_practice_feedback_event (institution_id, assignment_id, occurred_at);
CREATE INDEX assistant_practice_feedback_event_actor_idx
  ON audit.assistant_practice_feedback_event (actor_id, institution_id);
CREATE TRIGGER assistant_practice_feedback_event_append_only
  BEFORE UPDATE OR DELETE ON audit.assistant_practice_feedback_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER assistant_practice_feedback_event_no_truncate
  BEFORE TRUNCATE ON audit.assistant_practice_feedback_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.assistant_practice_feedback_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.assistant_practice_feedback_event FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_practice_feedback_event_owner ON audit.assistant_practice_feedback_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- The course of a course assignment in the actor's institution, after the
-- caller is a teacher of that course; anything else (NULL, unknown, another
-- institution, a mentorship assignment, no relation) is ZD403 (C-23).
CREATE FUNCTION app.practice_feedback_teacher_assignment(
  p_assignment_id uuid, OUT user_id uuid, OUT institution_id uuid, OUT is_practice boolean, OUT enabled boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_row record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  SELECT a.course_id, a.is_practice, a.practice_feedback_enabled INTO v_row
    FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF v_row.course_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM institution.require_course_teacher(v_row.course_id);
  user_id := v_actor.user_id;
  institution_id := v_actor.institution_id;
  is_practice := v_row.is_practice;
  enabled := v_row.practice_feedback_enabled;
END
$$;

-- Only a teacher of the course sets it, only on a practice assignment.
-- Setting the value in force writes nothing.
CREATE FUNCTION app.assignment_practice_feedback_switch(p_assignment_id uuid, p_enabled boolean)
RETURNS TABLE (enabled boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per assignment at a time, so the trail follows the row.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.assignment.practice_feedback:' || coalesce(p_assignment_id::text, ''), 0));
  SELECT * INTO v_scope FROM app.practice_feedback_teacher_assignment(p_assignment_id);
  IF NOT v_scope.is_practice THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_scope.enabled IS DISTINCT FROM p_enabled THEN
    UPDATE institution.assignment a SET practice_feedback_enabled = p_enabled
     WHERE a.id = p_assignment_id AND a.institution_id = v_scope.institution_id;
    INSERT INTO audit.assistant_practice_feedback_event (institution_id, assignment_id, enabled, actor_id)
    VALUES (v_scope.institution_id, p_assignment_id, p_enabled, v_scope.user_id);
  END IF;
  RETURN QUERY SELECT p_enabled;
END
$$;

CREATE FUNCTION app.assignment_practice_feedback_read(p_assignment_id uuid)
RETURNS TABLE (is_practice boolean, enabled boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM app.practice_feedback_teacher_assignment(p_assignment_id);
  RETURN QUERY SELECT v_scope.is_practice, v_scope.enabled;
END
$$;

-- As server/domain/assistant/policy.ts for every purpose but the new one,
-- which passes only on a practice assignment with the switch on (P4, P5),
-- under a policy that is not prohibited and not summary only, for the
-- catalogue version of the assignment.
CREATE OR REPLACE FUNCTION assistant.policy_allows(
  p_assignment_id uuid, p_version integer, p_purpose_catalog_version integer, p_purpose_key text
) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT least(coalesce(institution.ai_policy_rank(c.ai_policy), 99), institution.ai_policy_rank(v.ai_policy)) > 1
       AND v.purpose_catalog_version = p_purpose_catalog_version
       AND CASE WHEN p_purpose_key = 'practice_feedback'
                THEN a.is_practice AND a.practice_feedback_enabled AND NOT a.ai_summary_only
                ELSE p_purpose_key = ANY (institution.purpose_catalog_keys(v.purpose_catalog_version))
                     AND p_purpose_key = ANY (v.ai_purposes)
                     AND p_purpose_key <> 'transcription'
           END
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = p_version
      LEFT JOIN institution.course c ON c.id = a.course_id
     WHERE a.id = p_assignment_id), false)
$$;

-- For a student of the assignment: the purpose passes the policy now, the
-- institution has a published cost configuration and the course did not
-- switch the assistant off (as app.my_assistant_available). Anyone else, an
-- unknown and a null assignment: not_found.
CREATE FUNCTION app.my_practice_feedback_available(p_assignment_id uuid)
RETURNS TABLE (outcome text, available boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_row record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  SELECT a.course_id, a.current_version, v.purpose_catalog_version INTO v_row
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF v_row.course_id IS NULL OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text,
    assistant.policy_allows(p_assignment_id, v_row.current_version, v_row.purpose_catalog_version, 'practice_feedback')
    AND app.assistant_cost_published(v_row.course_id)
    AND app.course_assistant_on(v_row.course_id);
END
$$;

REVOKE ALL ON FUNCTION app.practice_feedback_teacher_assignment(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assignment_practice_feedback_switch(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assignment_practice_feedback_read(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_practice_feedback_available(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_practice_feedback_switch(uuid, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.assignment_practice_feedback_read(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_practice_feedback_available(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA assistant, app, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA assistant TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- As 20261122110000.
CREATE OR REPLACE FUNCTION assistant.policy_allows(
  p_assignment_id uuid, p_version integer, p_purpose_catalog_version integer, p_purpose_key text
) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT least(coalesce(institution.ai_policy_rank(c.ai_policy), 99), institution.ai_policy_rank(v.ai_policy)) > 1
       AND v.purpose_catalog_version = p_purpose_catalog_version
       AND p_purpose_key = ANY (institution.purpose_catalog_keys(v.purpose_catalog_version))
       AND p_purpose_key = ANY (v.ai_purposes)
       AND p_purpose_key <> 'transcription'
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = p_version
      LEFT JOIN institution.course c ON c.id = a.course_id
     WHERE a.id = p_assignment_id), false)
$$;
DROP FUNCTION app.my_practice_feedback_available(uuid);
DROP FUNCTION app.assignment_practice_feedback_read(uuid);
DROP FUNCTION app.assignment_practice_feedback_switch(uuid, boolean);
DROP FUNCTION app.practice_feedback_teacher_assignment(uuid);
DROP TABLE audit.assistant_practice_feedback_event;
ALTER TABLE institution.assignment DROP CONSTRAINT assignment_practice_feedback_check;
ALTER TABLE institution.assignment DROP COLUMN practice_feedback_enabled;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;
