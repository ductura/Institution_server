-- migrate:up
-- ARH-D4 (plan ARHITEKTURA-ULOGA, O8): a course handover ends the previous
-- holder's teacher membership of the course, and their group teaching in it,
-- in the handover's transaction. audit.course_handover stays the trail (who,
-- to whom, when). Signature, owner, SECURITY DEFINER, search_path and grants
-- are unchanged (CREATE OR REPLACE keeps the ACL).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.hand_over_course(p_course_id uuid, p_holder_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from uuid;
  v_ended timestamptz;
  v_handover uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, taken before the
  -- course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND OR p_holder_id IS NOT DISTINCT FROM actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Two handovers, or a handover and a first naming, of the same course wait
  -- for each other here; course_holder_open_idx is the last barrier.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The new holder's teacher role row FOR SHARE until the end, taken after
  -- the course (the course is already known to be in the actor's institution):
  -- a revocation waits for this transaction, and one that committed first,
  -- even while this call waited for the row, leaves no row to find.
  -- revoke_teacher_role locks only that row, so the order cannot deadlock.
  IF institution.lock_teacher_role(p_holder_id) IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.course_member m
       WHERE m.course_id = p_course_id AND m.user_id = p_holder_id AND m.role = 'teacher' AND m.member_to IS NULL
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT h.user_id INTO v_from FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
  IF v_from = p_holder_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL
  RETURNING h.valid_to INTO v_ended;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_course_id, actor.institution_id, p_holder_id, actor.user_id, greatest(now(), v_ended));
  -- O8 (ARHITEKTURA-ULOGA): the previous holder leaves the course in the same
  -- transaction. Their open teacher membership and their open group teaching
  -- end; audit.course_handover below keeps who, to whom and when. Other
  -- relations (mentorship, work grants) are not touched. The group lock is the
  -- one the group routines take, after the course row, as they do.
  IF v_from IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || p_course_id, 0));
    UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
     WHERE t.course_id = p_course_id AND t.user_id = v_from AND t.valid_to IS NULL;
    UPDATE institution.course_member m SET member_to = greatest(now(), m.member_from)
     WHERE m.course_id = p_course_id AND m.user_id = v_from AND m.role = 'teacher' AND m.member_to IS NULL;
  END IF;
  INSERT INTO audit.course_handover (institution_id, course_id, from_holder_id, to_holder_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, v_from, p_holder_id, actor.user_id, now())
  RETURNING id INTO v_handover;
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT m.institution_id, m.user_id, 'course_handover', 'course_handover:' || v_handover::text, p_course_id
  FROM institution.course_member m
  WHERE m.course_id = p_course_id AND m.role = 'student' AND m.member_to IS NULL
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_handover;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- The body of 20261224320000_role_in_force.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.hand_over_course(p_course_id uuid, p_holder_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from uuid;
  v_ended timestamptz;
  v_handover uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, taken before the
  -- course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND OR p_holder_id IS NOT DISTINCT FROM actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Two handovers, or a handover and a first naming, of the same course wait
  -- for each other here; course_holder_open_idx is the last barrier.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The new holder's teacher role row FOR SHARE until the end, taken after
  -- the course (the course is already known to be in the actor's institution):
  -- a revocation waits for this transaction, and one that committed first,
  -- even while this call waited for the row, leaves no row to find.
  -- revoke_teacher_role locks only that row, so the order cannot deadlock.
  IF institution.lock_teacher_role(p_holder_id) IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.course_member m
       WHERE m.course_id = p_course_id AND m.user_id = p_holder_id AND m.role = 'teacher' AND m.member_to IS NULL
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT h.user_id INTO v_from FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
  IF v_from = p_holder_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL
  RETURNING h.valid_to INTO v_ended;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_course_id, actor.institution_id, p_holder_id, actor.user_id, greatest(now(), v_ended));
  INSERT INTO audit.course_handover (institution_id, course_id, from_holder_id, to_holder_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, v_from, p_holder_id, actor.user_id, now())
  RETURNING id INTO v_handover;
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT m.institution_id, m.user_id, 'course_handover', 'course_handover:' || v_handover::text, p_course_id
  FROM institution.course_member m
  WHERE m.course_id = p_course_id AND m.role = 'student' AND m.member_to IS NULL
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_handover;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
