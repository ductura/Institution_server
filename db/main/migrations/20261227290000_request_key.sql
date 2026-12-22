-- migrate:up
-- ARH-C1 (ductura/.github docs/plan/ARHITEKTURA-ULOGA.md, phase 3): one request key for the whole
-- server, so that a repeated request does not write twice. The first two routes are the teacher's
-- grade and the teacher's rubric mark.
--
--   institution.request_key            one row per institution, account, action and key: the digest of
--                                      the content and the id of the record it made (or none). Never
--                                      a text, a mark, a grade or a personal datum.
--   institution.take_request_key       takes the key, or answers the outcome of the same content;
--                                      another content is ZD409. Called after the access check and
--                                      in the transaction and under the lock of the write.
--   institution.record_request_key     records the outcome of the key just taken.
--   app.purge_request_keys             removes the keys older than 24 hours (ductus_retention).
--   collaboration.put_work_grade_with_key
--   collaboration.save_work_rubric_mark_with_key
--                                      the two writes with a key; the functions without one stay.
--
-- A key holds for 24 hours. An older row counts as none even before the purge removes it. A write
-- that is refused rolls its key back, so the same key may be sent again. The key of another account
-- is a new key: nothing tells that it exists. Rights come only from the relation to the work (C-23)
-- and are checked again on every repeat, before the key.
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD409 the key was used for another
-- content or the submission is not the expected one, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.request_key (
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9.-]{0,99}$'),
  request_key uuid NOT NULL,
  content_digest bytea NOT NULL CHECK (octet_length(content_digest) = 32),
  outcome_id uuid,
  recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (outcome_id IS NULL OR recorded_at IS NOT NULL),
  PRIMARY KEY (institution_id, user_id, action, request_key),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX request_key_created_idx ON institution.request_key (created_at);
ALTER TABLE institution.request_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.request_key FORCE ROW LEVEL SECURITY;
CREATE POLICY request_key_owner ON institution.request_key
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.request_key FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.request_key_retention() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT interval '24 hours' $$;

-- Private to the owner. Two requests with one key wait for each other on the primary key: the second
-- sees the row of the first once that commits, or takes the key when the first was rolled back.
CREATE FUNCTION institution.take_request_key(p_action text, p_key uuid, p_content jsonb)
RETURNS TABLE (replayed boolean, outcome_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  held institution.request_key;
  v_digest bytea;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_action IS NULL OR p_key IS NULL OR p_content IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_digest := pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_key, p_content)::text, 'UTF8'));
  INSERT INTO institution.request_key AS k (institution_id, user_id, action, request_key, content_digest)
  VALUES (actor.institution_id, actor.user_id, p_action, p_key, v_digest)
  ON CONFLICT (institution_id, user_id, action, request_key) DO UPDATE
    SET content_digest = EXCLUDED.content_digest, outcome_id = NULL, recorded_at = NULL,
        created_at = EXCLUDED.created_at
    WHERE k.created_at <= pg_catalog.now() - institution.request_key_retention();
  IF FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid;
    RETURN;
  END IF;
  -- The conflict above holds the row, so the purge cannot remove it in between.
  SELECT * INTO STRICT held FROM institution.request_key k
   WHERE k.institution_id = actor.institution_id AND k.user_id = actor.user_id
     AND k.action = p_action AND k.request_key = p_key;
  -- Without a recorded outcome the key was taken twice in one transaction.
  IF held.content_digest <> v_digest OR held.recorded_at IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT true, held.outcome_id;
END
$$;

CREATE FUNCTION institution.record_request_key(p_action text, p_key uuid, p_outcome_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  UPDATE institution.request_key k
     SET outcome_id = p_outcome_id, recorded_at = pg_catalog.now()
   WHERE k.institution_id = actor.institution_id AND k.user_id = actor.user_id
     AND k.action = p_action AND k.request_key = p_key AND k.recorded_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

CREATE FUNCTION app.purge_request_keys(p_before timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_before IS NULL OR NOT pg_catalog.isfinite(p_before)
     OR p_before > pg_catalog.now() - institution.request_key_retention() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  DELETE FROM institution.request_key k WHERE k.created_at < p_before;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;

-- As collaboration.put_work_grade_for_submission, with the key; the expected submission is optional.
-- True when a new grade was written. On a repeat false: the caller reads the grade history anyway.
CREATE FUNCTION collaboration.put_work_grade_with_key(
  p_document_id text, p_request_key uuid, p_expected_submission_id uuid, p_grade text, p_reason text,
  p_publish boolean, p_keep_points boolean, p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.work-grade.put';
  v_created boolean;
BEGIN
  -- The teacher of the work, with the assignment and the relation held.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  IF p_request_key IS NULL OR p_keep_points IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (SELECT t.replayed FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
        'document', p_document_id, 'submission', p_expected_submission_id, 'grade', p_grade,
        'reason', p_reason, 'publish', p_publish, 'keepPoints', p_keep_points,
        'points', pg_catalog.trim_scale(p_points), 'maxPoints', pg_catalog.trim_scale(p_max_points))) t) THEN
    RETURN false;
  END IF;
  IF p_expected_submission_id IS NOT NULL THEN
    PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  END IF;
  v_created := collaboration.write_work_grade(
    p_document_id, p_grade, p_reason, p_publish, p_keep_points, p_points, p_max_points);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
  RETURN v_created;
END
$$;

-- As collaboration.save_work_rubric_mark_for_submission, with the key. The answer is true on a repeat;
-- nothing is written then and the caller reads the mark stored now, which may be a newer one.
CREATE FUNCTION collaboration.save_work_rubric_mark_with_key(
  p_document_id text, p_request_key uuid, p_expected_submission_id uuid, p_criterion_id text,
  p_level smallint, p_note text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.work-rubric-mark-for-submission.put';
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_request_key IS NULL OR p_expected_submission_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.assignment a
    WHERE a.id = scope.assignment_id AND a.institution_id = scope.institution_id
    FOR SHARE OF a;
  -- Assignment, then relation, as in work_grade_teacher: the relation is held until the write, so it
  -- cannot end while a repeat waits on the key.
  IF NOT institution.lock_assignment_teacher(scope.assignment_id)
     OR NOT institution.actor_course_work(scope.assignment_id, scope.principal_id) THEN
    PERFORM institution.lock_teacher_role(actor.user_id);
    PERFORM 1
      FROM institution.seminar_group_teacher t
      JOIN institution.seminar_group_member m
        ON m.group_id = t.group_id AND m.course_id = t.course_id AND m.institution_id = t.institution_id
      JOIN institution.assignment a ON a.course_id = t.course_id AND a.institution_id = t.institution_id
     WHERE a.id = scope.assignment_id AND t.institution_id = scope.institution_id
       AND t.user_id = actor.user_id AND t.valid_to IS NULL
       AND m.user_id = scope.principal_id AND m.valid_to IS NULL
     FOR SHARE OF t, m;
    PERFORM institution.lock_assignment_student(scope.assignment_id, scope.principal_id);
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  -- A relation that ended while this waited must not learn from the key.
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF (SELECT t.replayed FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
        'document', p_document_id, 'submission', p_expected_submission_id, 'criterion', p_criterion_id,
        'level', p_level, 'note', p_note)) t) THEN
    RETURN true;
  END IF;
  PERFORM collaboration.save_work_rubric_mark_for_submission(
    p_document_id, p_expected_submission_id, p_criterion_id, p_level, p_note);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
  RETURN false;
END
$$;

REVOKE ALL ON FUNCTION
  institution.request_key_retention(),
  institution.take_request_key(text, uuid, jsonb),
  institution.record_request_key(text, uuid, uuid),
  app.purge_request_keys(timestamptz),
  collaboration.put_work_grade_with_key(text, uuid, uuid, text, text, boolean, boolean, numeric, numeric),
  collaboration.save_work_rubric_mark_with_key(text, uuid, uuid, text, smallint, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.put_work_grade_with_key(text, uuid, uuid, text, text, boolean, boolean, numeric, numeric),
  collaboration.save_work_rubric_mark_with_key(text, uuid, uuid, text, smallint, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION app.purge_request_keys(timestamptz) TO ductus_retention;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Only a local database goes down; the keys are short-lived technical rows.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.save_work_rubric_mark_with_key(text, uuid, uuid, text, smallint, text);
DROP FUNCTION collaboration.put_work_grade_with_key(text, uuid, uuid, text, text, boolean, boolean, numeric, numeric);
DROP FUNCTION app.purge_request_keys(timestamptz);
DROP FUNCTION institution.record_request_key(text, uuid, uuid);
DROP FUNCTION institution.take_request_key(text, uuid, jsonb);
DROP TABLE institution.request_key;
DROP FUNCTION institution.request_key_retention();
RESET ROLE;
