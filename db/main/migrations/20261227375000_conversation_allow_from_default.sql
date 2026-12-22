-- migrate:up
-- ARH-SRV-10 (owner's decision O7, 20 Dec 2026): who may start a conversation with a person who
-- has set nothing. The default of messages.allow_from (server/domain/settings/catalogue.ts) is
-- courses_and_mentors, no longer institution, and the value of the institution now counts:
--
--   1. the person's own row (level personal), as before; no stored row is changed here
--   2. the institution's row (level institution); 20261225310000 did not read it
--   3. the default, courses_and_mentors
--
-- A row whose value is not one of the three counts as no row, at either level.
--
-- The lock of the institution needs no rule here: settings.set_value removes the personal rows of
-- a locked key and refuses new ones (ZD409), so under a lock step 2 is what is left.
--
-- The narrower default also needs two relations 20261225310000 did not count:
--   - the live substitute of a mentor (institution.live_substitute), a teacher in force, writes with
--     the mentor's student either way, whatever the setting, as the mentor does
--   - a teacher of a seminar group alone, who has no course_member row, is one of the people of the
--     course (institution.is_course_team_member), as its students and its teachers are
--
-- institution.conversation_opening_allowed is as 20261225310000 in everything else: the mandatory
-- paths (mentor and student, teacher and student of a course, an official message) pass whatever
-- the setting, every relation and now both levels are read for every call, and a refusal is false
-- for start_conversation, which answers it as an unknown account (ZD404). A direct conversation
-- that already exists takes messages as before.
--
-- settings.read_institution_allow_from() lets a person see the rule that holds for them: the value
-- of the caller's own institution for this one key, or NULL when there is none that counts.
-- settings.personal.get shows it with source institution. It takes no parameter and returns
-- nothing else of the institution's level, which stays closed to a person.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.conversation_opening_allowed(p_sender uuid, p_recipient uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_known boolean;
  v_personal text;
  v_preset text;
  v_setting text;
  v_mentor boolean;
  v_teaching boolean;
  v_official boolean;
  v_course boolean;
  v_staff boolean;
BEGIN
  SELECT a.institution_id INTO v_institution FROM identity.user_account a WHERE a.id = p_sender;
  v_known := EXISTS (SELECT 1 FROM identity.user_account a
                      WHERE a.id = p_recipient AND a.institution_id = v_institution);
  -- The recipient's own value; none when there is no row or it is not one of the three.
  SELECT CASE WHEN v.value #>> '{}' IN ('institution', 'courses_and_mentors', 'staff')
                   AND jsonb_typeof(v.value) = 'string'
              THEN v.value #>> '{}' END
    INTO v_personal FROM settings.value v
   WHERE v.level = 'personal' AND v.user_id = p_recipient AND v.institution_id = v_institution
     AND v.key = 'messages.allow_from';
  -- The institution's value, read the same way and for every call, whatever the person set.
  SELECT CASE WHEN v.value #>> '{}' IN ('institution', 'courses_and_mentors', 'staff')
                   AND jsonb_typeof(v.value) = 'string'
              THEN v.value #>> '{}' END
    INTO v_preset FROM settings.value v
   WHERE v.level = 'institution' AND v.institution_id = v_institution
     AND v.key = 'messages.allow_from';
  v_setting := coalesce(v_personal, v_preset, 'courses_and_mentors');
  -- A mentor, or the mentor's live substitute, and the mentor's own student, either way. The
  -- substitute's teacher role is checked here, as live_substitute asks of its callers.
  v_mentor := EXISTS (SELECT 1 FROM institution.mentorship m
                       WHERE m.institution_id = v_institution AND m.ended_at IS NULL
                         AND ((m.mentor_id = p_sender AND m.student_id = p_recipient)
                              OR (m.mentor_id = p_recipient AND m.student_id = p_sender)))
           OR EXISTS (SELECT 1 FROM institution.mentorship m
                        JOIN institution.institution_role r ON r.institution_id = m.institution_id
                       WHERE m.institution_id = v_institution AND m.ended_at IS NULL
                         AND r.role = 'teacher' AND institution.role_in_force(r)
                         AND ((m.student_id = p_recipient AND r.user_id = p_sender)
                              OR (m.student_id = p_sender AND r.user_id = p_recipient))
                         AND institution.live_substitute(m.id, r.user_id));
  -- A teacher of a course and a student of the same course, either way.
  v_teaching := EXISTS (SELECT 1 FROM institution.course_member s
                         WHERE s.institution_id = v_institution AND s.role = 'student'
                           AND s.member_to IS NULL
                           AND ((s.user_id = p_recipient
                                 AND institution.is_course_team_member(p_sender, s.course_id))
                                OR (s.user_id = p_sender
                                    AND institution.is_course_team_member(p_recipient, s.course_id))));
  -- An official message: an administrator in force or a clerk of the registry office writes.
  v_official := EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.institution_id = v_institution AND r.user_id = p_sender
                           AND r.role = 'admin' AND institution.role_in_force(r))
             OR EXISTS (SELECT 1 FROM app.registry_clerk c
                         WHERE c.institution_id = v_institution AND c.user_id = p_sender
                           AND c.revoked_at IS NULL);
  -- Both are people of the same course: an open membership, whatever the role in it, or an open
  -- teacher of one of its seminar groups who is a team member of the course.
  v_course := EXISTS (
    WITH person AS (
      SELECT c.user_id, c.course_id FROM institution.course_member c
       WHERE c.institution_id = v_institution AND c.user_id IN (p_sender, p_recipient)
         AND c.member_to IS NULL
      UNION
      SELECT t.user_id, t.course_id FROM institution.seminar_group_teacher t
       WHERE t.institution_id = v_institution AND t.user_id IN (p_sender, p_recipient)
         AND t.valid_to IS NULL AND institution.is_course_team_member(t.user_id, t.course_id))
    SELECT 1 FROM person a JOIN person b ON b.course_id = a.course_id
     WHERE a.user_id = p_sender AND b.user_id = p_recipient);
  -- Staff: a teacher or administrator role in force.
  v_staff := EXISTS (SELECT 1 FROM institution.institution_role r
                      WHERE r.institution_id = v_institution AND r.user_id = p_sender
                        AND r.role IN ('teacher', 'admin') AND institution.role_in_force(r));
  RETURN v_known AND (v_mentor OR v_teaching OR v_official
                      OR v_setting = 'institution'
                      OR (v_setting = 'courses_and_mentors' AND v_course)
                      OR (v_setting = 'staff' AND v_staff));
END
$$;
REVOKE ALL ON FUNCTION institution.conversation_opening_allowed(uuid, uuid) FROM PUBLIC;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION settings.read_institution_allow_from()
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  -- The same three values, read the same way, as in institution.conversation_opening_allowed.
  RETURN (SELECT v.value #>> '{}' FROM settings.value v
           WHERE v.level = 'institution' AND v.institution_id = v_actor.institution_id
             AND v.key = 'messages.allow_from' AND jsonb_typeof(v.value) = 'string'
             AND v.value #>> '{}' IN ('institution', 'courses_and_mentors', 'staff'));
END
$$;
REVOKE ALL ON FUNCTION settings.read_institution_allow_from() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION settings.read_institution_allow_from() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261225310000, which this one replaces a function of.
DO $$
BEGIN
  RAISE EXCEPTION 'ARH-SRV-10 (20261227375000) does not go down; recreate the local database';
END
$$;
