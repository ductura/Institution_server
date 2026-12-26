-- migrate:up
-- IDN-17-SRV: a person may be a student and hold a teacher role at once (an
-- assistant on doctoral study). The student side of mentorship asked for "no
-- teacher role" because no student status existed when it was written
-- (20261203100000, 20261216130000). Since 20261221080000 the login says who is
-- a student (identity.student_affiliation), so that is now the condition, as
-- for enrolment by code. No table and no right on a table changes.
--
--   app.open_mentorship    the body of 20261224320000; the student must hold
--                   the student status in the caller's institution. Whether
--                   they also teach no longer matters. Nobody mentors oneself.
--   app.student_mentorships, app.student_mentorship_requests  the bodies of
--                   20261216130000 and 20261203100000; a teacher who is also a
--                   student reads the own rows, a teacher who is not is ZD403.
--
-- app.student_mentor_candidates and who may ask for a mentor stay as they are
-- (owner decision of 12 Dec 2026, docs/contracts/mentorship-eligibility-v1.md).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.open_mentorship(p_student_id uuid, p_work_type text, p_topic text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  work_rule institution.faculty_work_rule;
  v_mentorship uuid;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.lock_teacher_role(actor.user_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL
     OR p_work_type NOT IN ('bachelor_thesis', 'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR (p_topic IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_topic, 1, 300), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_student_id IS NULL OR p_student_id = actor.user_id
     OR NOT EXISTS (SELECT 1 FROM identity.user_account u
                    WHERE u.id = p_student_id AND u.institution_id = actor.institution_id)
     OR NOT EXISTS (SELECT 1 FROM identity.student_affiliation s
                    WHERE s.user_id = p_student_id AND s.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The lock of request_mentorship and of an approval: one decision about a
  -- student's kind of work at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.mentorship_request:' || actor.institution_id || ':' || p_student_id || ':' || p_work_type, 0));
  IF EXISTS (SELECT 1 FROM institution.mentorship m
             WHERE m.institution_id = actor.institution_id AND m.student_id = p_student_id
               AND m.work_type = p_work_type AND m.ended_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT * INTO work_rule FROM institution.faculty_work_rule r
  WHERE r.institution_id = actor.institution_id AND r.work_type = p_work_type
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not set up' USING ERRCODE = 'ZD503';
  END IF;

  INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
  VALUES (actor.institution_id, actor.user_id, p_student_id, p_work_type, actor.user_id)
  RETURNING id INTO v_mentorship;
  INSERT INTO institution.mentorship_opening (mentorship_id, institution_id, teacher_id, student_id, topic)
  VALUES (v_mentorship, actor.institution_id, actor.user_id, p_student_id, p_topic);
  INSERT INTO institution.assignment (institution_id, mentorship_id, created_by)
  VALUES (actor.institution_id, v_mentorship, actor.user_id)
  RETURNING id INTO v_assignment;
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
    ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
  ) VALUES (
    v_assignment, 1,
    CASE p_work_type
      WHEN 'bachelor_thesis' THEN 'Završni rad'
      WHEN 'master_thesis' THEN 'Diplomski rad'
      WHEN 'specialist_thesis' THEN 'Specijalistički rad'
      WHEN 'doctoral_thesis' THEN 'Doktorski rad'
    END,
    '', p_work_type, now(), now() + interval '365 days',
    work_rule.ai_policy, work_rule.ai_purposes, work_rule.evidence_profile, work_rule.import_allowed, actor.user_id
  );
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  VALUES (actor.institution_id, p_student_id, 'mentorship_opened', 'mentorship_opened:' || v_mentorship, v_mentorship)
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_mentorship;
END
$$;

CREATE OR REPLACE FUNCTION app.student_mentorships()
RETURNS TABLE (
  mentorship_id uuid, assignment_id uuid, work_type text, topic text, mentor_id uuid,
  given_name text, family_name text, started_at timestamptz, opened_by text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_has_role('teacher') AND NOT app.actor_student_affiliated() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT m.id, a.id, m.work_type, o.topic, m.mentor_id, n.given_name, n.family_name, m.started_at,
         CASE WHEN o.mentorship_id IS NULL THEN 'request' ELSE 'teacher' END
  FROM institution.mentorship m
  LEFT JOIN institution.assignment a ON a.mentorship_id = m.id AND a.institution_id = m.institution_id
  LEFT JOIN institution.mentorship_opening o ON o.mentorship_id = m.id AND o.institution_id = m.institution_id
  LEFT JOIN identity.person_name n ON n.institution_id = m.institution_id AND n.user_id = m.mentor_id
  WHERE m.institution_id = actor.institution_id AND m.student_id = actor.user_id AND m.ended_at IS NULL
  ORDER BY m.started_at DESC, m.id;
END
$$;

CREATE OR REPLACE FUNCTION app.student_mentorship_requests()
RETURNS TABLE (
  request_id uuid, teacher_id uuid, given_name text, family_name text, work_type text,
  state text, requested_at timestamptz, ended_at timestamptz, mentorship_id uuid
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_has_role('teacher') AND NOT app.actor_student_affiliated() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT r.id, r.teacher_id, n.given_name, n.family_name, r.work_type,
         CASE
           WHEN r.approved_at IS NOT NULL THEN 'approved'
           WHEN r.declined_at IS NOT NULL THEN 'declined'
           WHEN r.withdrawn_at IS NOT NULL THEN 'withdrawn'
           ELSE 'requested'
         END,
         r.requested_at, coalesce(r.approved_at, r.declined_at, r.withdrawn_at), r.mentorship_id
  FROM institution.mentorship_request r
  LEFT JOIN identity.person_name n ON n.institution_id = r.institution_id AND n.user_id = r.teacher_id
  WHERE r.institution_id = actor.institution_id AND r.student_id = actor.user_id
  ORDER BY r.requested_at DESC, r.id;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only. Restores the exact previous bodies; the grants stay.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.open_mentorship(p_student_id uuid, p_work_type text, p_topic text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  work_rule institution.faculty_work_rule;
  v_mentorship uuid;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.lock_teacher_role(actor.user_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL
     OR p_work_type NOT IN ('bachelor_thesis', 'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR (p_topic IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_topic, 1, 300), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_student_id IS NULL OR p_student_id = actor.user_id
     OR NOT EXISTS (SELECT 1 FROM identity.user_account u
                    WHERE u.id = p_student_id AND u.institution_id = actor.institution_id)
     OR EXISTS (SELECT 1 FROM institution.institution_role r
                WHERE r.institution_id = actor.institution_id AND r.user_id = p_student_id
                  AND r.role = 'teacher' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The lock of request_mentorship and of an approval: one decision about a
  -- student's kind of work at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.mentorship_request:' || actor.institution_id || ':' || p_student_id || ':' || p_work_type, 0));
  IF EXISTS (SELECT 1 FROM institution.mentorship m
             WHERE m.institution_id = actor.institution_id AND m.student_id = p_student_id
               AND m.work_type = p_work_type AND m.ended_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT * INTO work_rule FROM institution.faculty_work_rule r
  WHERE r.institution_id = actor.institution_id AND r.work_type = p_work_type
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not set up' USING ERRCODE = 'ZD503';
  END IF;

  INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
  VALUES (actor.institution_id, actor.user_id, p_student_id, p_work_type, actor.user_id)
  RETURNING id INTO v_mentorship;
  INSERT INTO institution.mentorship_opening (mentorship_id, institution_id, teacher_id, student_id, topic)
  VALUES (v_mentorship, actor.institution_id, actor.user_id, p_student_id, p_topic);
  INSERT INTO institution.assignment (institution_id, mentorship_id, created_by)
  VALUES (actor.institution_id, v_mentorship, actor.user_id)
  RETURNING id INTO v_assignment;
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
    ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
  ) VALUES (
    v_assignment, 1,
    CASE p_work_type
      WHEN 'bachelor_thesis' THEN 'Završni rad'
      WHEN 'master_thesis' THEN 'Diplomski rad'
      WHEN 'specialist_thesis' THEN 'Specijalistički rad'
      WHEN 'doctoral_thesis' THEN 'Doktorski rad'
    END,
    '', p_work_type, now(), now() + interval '365 days',
    work_rule.ai_policy, work_rule.ai_purposes, work_rule.evidence_profile, work_rule.import_allowed, actor.user_id
  );
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  VALUES (actor.institution_id, p_student_id, 'mentorship_opened', 'mentorship_opened:' || v_mentorship, v_mentorship)
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_mentorship;
END
$$;

CREATE OR REPLACE FUNCTION app.student_mentorships()
RETURNS TABLE (
  mentorship_id uuid, assignment_id uuid, work_type text, topic text, mentor_id uuid,
  given_name text, family_name text, started_at timestamptz, opened_by text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT m.id, a.id, m.work_type, o.topic, m.mentor_id, n.given_name, n.family_name, m.started_at,
         CASE WHEN o.mentorship_id IS NULL THEN 'request' ELSE 'teacher' END
  FROM institution.mentorship m
  LEFT JOIN institution.assignment a ON a.mentorship_id = m.id AND a.institution_id = m.institution_id
  LEFT JOIN institution.mentorship_opening o ON o.mentorship_id = m.id AND o.institution_id = m.institution_id
  LEFT JOIN identity.person_name n ON n.institution_id = m.institution_id AND n.user_id = m.mentor_id
  WHERE m.institution_id = actor.institution_id AND m.student_id = actor.user_id AND m.ended_at IS NULL
  ORDER BY m.started_at DESC, m.id;
END
$$;

CREATE OR REPLACE FUNCTION app.student_mentorship_requests()
RETURNS TABLE (
  request_id uuid, teacher_id uuid, given_name text, family_name text, work_type text,
  state text, requested_at timestamptz, ended_at timestamptz, mentorship_id uuid
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT r.id, r.teacher_id, n.given_name, n.family_name, r.work_type,
         CASE
           WHEN r.approved_at IS NOT NULL THEN 'approved'
           WHEN r.declined_at IS NOT NULL THEN 'declined'
           WHEN r.withdrawn_at IS NOT NULL THEN 'withdrawn'
           ELSE 'requested'
         END,
         r.requested_at, coalesce(r.approved_at, r.declined_at, r.withdrawn_at), r.mentorship_id
  FROM institution.mentorship_request r
  LEFT JOIN identity.person_name n ON n.institution_id = r.institution_id AND n.user_id = r.teacher_id
  WHERE r.institution_id = actor.institution_id AND r.student_id = actor.user_id
  ORDER BY r.requested_at DESC, r.id;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
