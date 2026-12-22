-- migrate:up
-- The shared request key (20261227380000) on sending a student's score to the linked platforms.
-- What cannot be undone here is not a row but the sending itself, so the key is taken in the same
-- transaction that writes the pending records, before anything is sent, and is never given back:
--   the caller may send for this student now, on a repeat too and again after the wait;
--   the key; a repeat answers how the records of that sending stand, and the server sends nothing;
--   the pending records; the id of the first one, kept with the key.
-- A repeat while the first request is still sending, or after a crash between the sending and the record of
-- its outcome, finds a pending record. Whether the platform has the score is then not known, and
-- "confirmed" is false. A new attempt is a new decision and takes a new key.
-- Without a student account or a link there is nothing to send: ZD404, and the key stays free.
--
-- The records of one sending share attempt_id, the id of the first of them, and are written by one
-- statement. Records from before this migration have none. There is no foreign key: one function writes
-- the column and the trigger below lets nobody change it.
-- The score itself is still kept nowhere; the key holds only a digest and lives 24 hours.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE audit.lti_score_event ADD COLUMN attempt_id uuid;
COMMENT ON COLUMN audit.lti_score_event.attempt_id IS
  'Id of the first record of the same sending; NULL on records older than the request key.';

-- As 20261226260000, and the sending a record belongs to does not change either.
CREATE OR REPLACE FUNCTION audit.refuse_lti_score_event_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP = 'UPDATE' AND OLD.outcome = 'pending' AND NEW.outcome <> 'pending'
     AND NEW.decided_at IS NOT NULL
     AND (NEW.id, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.actor_id, NEW.issuer,
          NEW.client_id, NEW.occurred_at, NEW.attempt_id)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.actor_id, OLD.issuer,
          OLD.client_id, OLD.occurred_at, OLD.attempt_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'lti score event is append-only' USING ERRCODE = 'ZD409';
END
$$;

-- The checks and locks of app.lti_score_begin (20261227205000), unchanged. Answers the institution.
CREATE FUNCTION app.require_lti_score_sender(p_assignment_id uuid, p_student_id uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The assignment first, as every action that locks it before the caller's
  -- rows does; the attempt below refers to it. Then the caller's own rows, held
  -- until the attempt is written, and the work.
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR KEY SHARE;
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND OR NOT institution.actor_student_work(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_institution;
END
$$;

-- One pending record per linked platform of the caller's institution, all in one statement, before anything
-- is sent. Only after app.require_lti_score_sender.
CREATE FUNCTION app.write_lti_score_attempt(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  WITH actor AS MATERIALIZED (
    SELECT a.user_id, a.institution_id FROM institution.require_actor() a
  ), target AS MATERIALIZED (
    SELECT pg_catalog.gen_random_uuid() AS id, pg_catalog.row_number() OVER (ORDER BY l.linked_at, l.link_id) AS n,
           l.issuer, l.client_id, l.lineitem_url, l.platform_user_id
      FROM (SELECT r.linked_at, r.id AS link_id, r.issuer, r.client_id, r.lineitem_url, k.platform_user_id
              FROM actor a
              JOIN institution.lti_resource_link r ON r.institution_id = a.institution_id
              JOIN institution.lti_account_link k ON k.institution_id = r.institution_id AND k.issuer = r.issuer
             WHERE r.assignment_id = p_assignment_id
               AND r.lineitem_url IS NOT NULL AND k.user_id = p_student_id
             ORDER BY r.linked_at, r.id LIMIT 20) l
  ), written AS (
    INSERT INTO audit.lti_score_event (id, institution_id, assignment_id, student_id, actor_id, issuer,
                                       client_id, attempt_id)
    SELECT t.id, a.institution_id, p_assignment_id, p_student_id, a.user_id, t.issuer, t.client_id,
           (SELECT f.id FROM target f WHERE f.n = 1)
      FROM actor a CROSS JOIN target t
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'eventId', t.id, 'issuer', t.issuer, 'clientId', t.client_id,
           'lineitemUrl', t.lineitem_url, 'platformUserId', t.platform_user_id) ORDER BY t.n), '[]'::jsonb)
    FROM target t
$$;

-- As 20261227205000; the records of one sending are now bound together.
CREATE OR REPLACE FUNCTION app.lti_score_begin(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM app.require_lti_score_sender(p_assignment_id, p_student_id);
  RETURN app.write_lti_score_attempt(p_assignment_id, p_student_id);
END
$$;

CREATE FUNCTION app.lti_score_begin_with_key(
  p_assignment_id uuid, p_student_id uuid, p_request_key uuid,
  p_score_given integer, p_score_maximum integer, p_comment text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'lti.scores.post';
  v_institution uuid;
  v_key record;
  v_targets jsonb;
BEGIN
  v_institution := app.require_lti_score_sender(p_assignment_id, p_student_id);
  IF p_score_given IS NULL OR p_score_maximum IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('assignment', p_assignment_id, 'student', p_student_id,
      'given', p_score_given, 'maximum', p_score_maximum, 'comment', p_comment));
  IF v_key.replayed THEN
    v_institution := app.require_lti_score_sender(p_assignment_id, p_student_id);
    RETURN (SELECT pg_catalog.jsonb_build_object('repeated', true, 'sent', pg_catalog.count(*),
                     'confirmed', COALESCE(pg_catalog.bool_and(e.outcome = 'sent'), false))
              FROM audit.lti_score_event e
             WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
               AND e.attempt_id = v_key.outcome_id);
  END IF;
  v_targets := app.write_lti_score_attempt(p_assignment_id, p_student_id);
  IF v_targets = '[]'::jsonb THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM institution.record_request_key(c_action, p_request_key, (v_targets -> 0 ->> 'eventId')::uuid);
  RETURN pg_catalog.jsonb_build_object('repeated', false, 'targets', v_targets);
END
$$;

REVOKE ALL ON FUNCTION app.require_lti_score_sender(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.write_lti_score_attempt(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_score_begin_with_key(uuid, uuid, uuid, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lti_score_begin_with_key(uuid, uuid, uuid, integer, integer, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.lti_score_begin_with_key(uuid, uuid, uuid, integer, integer, text);
CREATE OR REPLACE FUNCTION app.lti_score_begin(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_targets jsonb := '[]'::jsonb;
  v_target record;
  v_event uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The assignment first, as every action that locks it before the caller's
  -- rows does; the attempt below refers to it. Then the caller's own rows, held
  -- until the attempt is written, and the work.
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR KEY SHARE;
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND OR NOT institution.actor_student_work(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  FOR v_target IN
    SELECT r.issuer, r.client_id, r.lineitem_url, k.platform_user_id
      FROM institution.lti_resource_link r
      JOIN institution.lti_account_link k ON k.institution_id = r.institution_id AND k.issuer = r.issuer
     WHERE r.institution_id = v_actor.institution_id AND r.assignment_id = p_assignment_id
       AND r.lineitem_url IS NOT NULL AND k.user_id = p_student_id
     ORDER BY r.linked_at, r.id LIMIT 20
  LOOP
    INSERT INTO audit.lti_score_event (institution_id, assignment_id, student_id, actor_id, issuer, client_id)
    VALUES (v_actor.institution_id, p_assignment_id, p_student_id, v_actor.user_id, v_target.issuer,
            v_target.client_id)
    RETURNING id INTO v_event;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object(
      'eventId', v_event, 'issuer', v_target.issuer, 'clientId', v_target.client_id,
      'lineitemUrl', v_target.lineitem_url, 'platformUserId', v_target.platform_user_id));
  END LOOP;
  RETURN v_targets;
END
$$;
DROP FUNCTION app.write_lti_score_attempt(uuid, uuid);
DROP FUNCTION app.require_lti_score_sender(uuid, uuid);
CREATE OR REPLACE FUNCTION audit.refuse_lti_score_event_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP = 'UPDATE' AND OLD.outcome = 'pending' AND NEW.outcome <> 'pending'
     AND NEW.decided_at IS NOT NULL
     AND (NEW.id, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.actor_id, NEW.issuer,
          NEW.client_id, NEW.occurred_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.actor_id, OLD.issuer,
          OLD.client_id, OLD.occurred_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'lti score event is append-only' USING ERRCODE = 'ZD409';
END
$$;
ALTER TABLE audit.lti_score_event DROP COLUMN attempt_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit FROM ductus_identity;
RESET ROLE;
