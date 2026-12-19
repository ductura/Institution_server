-- migrate:up
-- POST-SRV-PORUKE-POSTAVKE (Daniel 12 Dec 2026, settings and sounds): who may start a conversation
-- with a person, inside what PORUKE-SRV (20261223330000) allows. The person sets it as the personal
-- key messages.allow_from (server/domain/settings/catalogue.ts) in settings.value:
--
--   institution          anyone of the institution (the default; PORUKE-SRV as it was)
--   courses_and_mentors  people who share an open course membership with the person, and the
--                        person's mentor or mentee
--   staff                people with a teacher or administrator role in force, and registry clerks
--
-- Paths that no setting closes (the mandatory paths):
--   * a mentor and the mentor's own student, either way (an open institution.mentorship);
--   * a teacher of a course (institution.is_course_team_member) and a student with an open
--     membership of the same course, either way;
--   * an official message of the institution: an administrator in force or a registry clerk who is
--     not revoked writes to anyone. Only that way: the setting of an administrator or a clerk
--     still holds for those who write to them.
--
--   institution.conversation_opening_allowed  may the sender start a conversation with the
--                                             recipient of the sender's own institution
--                                             (helper; no grant)
--   institution.start_conversation            as 20261223330000, the check of the accounts named
--                                             now also asks the recipient's messages.allow_from
--
-- Only the creation path changes. A refused recipient is the same as an unknown one: the same
-- error (ZD404 'not found'), raised in the same statement and place (after the ZD422 input checks,
-- before the sender's lock and the ZD429 bounds), and the same work is done for every id named,
-- known or not (the helper reads every relation for each, whatever the setting), so neither the
-- answer nor its timing class tells a refusal from an account that does not exist. A group is
-- refused whole when the setting of any one of the others refuses the sender, as for an unknown
-- account. A direct conversation the two already have takes the message as before: the sender is
-- a member of it and post_conversation_message is open to every member, so the setting governs
-- whom one may start a conversation with, not the conversations one is in.
--
-- The setting is read as settings.personal.get shows it: a personal row whose value is one of the
-- three, else the default (institution). The key has the personal level alone, so no higher level
-- bounds it.
--
-- Left out here (see the PR): messages.notify waits for POST-SRV-PORUKE-UTISAJ (it changes
-- institution.write_conversation_message) and POST-SRV-SAZETAK (the digest);
-- messages.read_receipts and messages.enter_sends are stored only (nothing in main shows another
-- member's read mark, and the Enter key is the interface's).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- May p_sender start a conversation with p_recipient? The institution is the sender's own, read
-- from the sender's account, never a parameter (033, U1); an account of another institution is
-- false. Every relation is read for every call, whatever the setting, so the work does not depend
-- on who the recipient is. Not callable by the application: the definer start_conversation passes
-- the session's own account.
CREATE FUNCTION institution.conversation_opening_allowed(p_sender uuid, p_recipient uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_known boolean;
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
  -- The recipient's own value, or the default when there is none or it is not one of the three.
  SELECT CASE WHEN v.value #>> '{}' IN ('institution', 'courses_and_mentors', 'staff')
                   AND jsonb_typeof(v.value) = 'string'
              THEN v.value #>> '{}' END
    INTO v_setting FROM settings.value v
   WHERE v.level = 'personal' AND v.user_id = p_recipient AND v.institution_id = v_institution
     AND v.key = 'messages.allow_from';
  v_setting := coalesce(v_setting, 'institution');
  -- A mentor and the mentor's own student, either way.
  v_mentor := EXISTS (SELECT 1 FROM institution.mentorship m
                       WHERE m.institution_id = v_institution AND m.ended_at IS NULL
                         AND ((m.mentor_id = p_sender AND m.student_id = p_recipient)
                              OR (m.mentor_id = p_recipient AND m.student_id = p_sender)));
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
  -- Both have an open membership of the same course, whatever their roles in it.
  v_course := EXISTS (SELECT 1 FROM institution.course_member a
                        JOIN institution.course_member b ON b.course_id = a.course_id
                       WHERE a.institution_id = v_institution AND a.user_id = p_sender
                         AND a.member_to IS NULL
                         AND b.institution_id = v_institution AND b.user_id = p_recipient
                         AND b.member_to IS NULL);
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

-- As 20261223330000, but an account named is unknown (ZD404) also when its messages.allow_from
-- refuses the caller, unless the two already have the direct conversation that takes the message.
CREATE OR REPLACE FUNCTION institution.start_conversation(p_participants uuid[], p_title text,
                                                          p_body text)
RETURNS TABLE (conversation_id uuid, message_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_others uuid[];
  v_conversation uuid;
  v_low uuid;
  v_high uuid;
  v_known integer;
  v_allowed integer;
  v_existing boolean := false;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_participants IS NULL OR array_position(p_participants, NULL) IS NOT NULL
     OR cardinality(p_participants) > 200 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}') INTO v_others
    FROM unnest(p_participants) p WHERE p <> v_user;
  IF cardinality(v_others) NOT BETWEEN 1 AND 99
     OR (p_title IS NOT NULL AND NOT coalesce(length(p_title) <= 120 AND institution.is_plain_label(p_title), false))
     OR NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Another institution's account is the same as an unknown one, and so is an account whose
  -- setting refuses the caller (see the head). All three are read for every call.
  SELECT count(*) INTO v_known FROM identity.user_account a
   WHERE a.id = ANY (v_others) AND a.institution_id = v_institution;
  SELECT count(*) INTO v_allowed FROM unnest(v_others) o (id)
   WHERE institution.conversation_opening_allowed(v_user, o.id);
  IF cardinality(v_others) = 1 AND p_title IS NULL THEN
    v_existing := EXISTS (SELECT 1 FROM institution.conversation c
                           WHERE c.institution_id = v_institution AND c.kind = 'direct'
                             AND c.direct_low = least(v_user, v_others[1])
                             AND c.direct_high = greatest(v_user, v_others[1]));
  END IF;
  IF v_known <> cardinality(v_others) OR (v_allowed <> cardinality(v_others) AND NOT v_existing) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation_sender:' || v_user, 0));
  IF cardinality(v_others) = 1 AND p_title IS NULL THEN
    v_low := least(v_user, v_others[1]);
    v_high := greatest(v_user, v_others[1]);
    SELECT c.id INTO v_conversation FROM institution.conversation c
     WHERE c.institution_id = v_institution AND c.kind = 'direct'
       AND c.direct_low = v_low AND c.direct_high = v_high;
  END IF;
  IF v_conversation IS NULL THEN
    IF (SELECT count(*) FROM institution.conversation c
         WHERE c.created_by = v_user AND c.institution_id = v_institution
           AND c.created_at > statement_timestamp() - interval '24 hours') >= 30 THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    -- Two callers starting the same direct conversation at once: one inserts, the other reads it.
    INSERT INTO institution.conversation (institution_id, kind, title, created_by, direct_low, direct_high)
    VALUES (v_institution, CASE WHEN v_low IS NULL THEN 'group' ELSE 'direct' END, p_title, v_user,
            v_low, v_high)
    ON CONFLICT (institution_id, direct_low, direct_high) WHERE kind = 'direct' DO NOTHING
    RETURNING id INTO v_conversation;
    IF v_conversation IS NULL THEN
      SELECT c.id INTO STRICT v_conversation FROM institution.conversation c
       WHERE c.institution_id = v_institution AND c.kind = 'direct'
         AND c.direct_low = v_low AND c.direct_high = v_high;
    ELSE
      INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
      SELECT v_conversation, v_institution, u FROM unnest(array_append(v_others, v_user)) u;
    END IF;
  END IF;
  conversation_id := v_conversation;
  message_id := institution.write_conversation_message(v_user, v_conversation, p_body);
  RETURN NEXT;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223330000, which this one builds on and which does not go down either.
DO $$
BEGIN
  RAISE EXCEPTION 'POST-SRV-PORUKE-POSTAVKE (20261225300000) does not go down; recreate the local database';
END
$$;
