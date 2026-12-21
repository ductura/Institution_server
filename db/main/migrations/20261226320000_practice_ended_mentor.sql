-- migrate:up
-- ARH-S1 (docs/plan/ARHITEKTURA-ULOGA.md, decision O6, 20. 12. 2026.): the
-- journal of a practice follows the same relation as a work
-- (institution.work_relation): the mentor reads, lists and signs only while the
-- mentorship is open. A former mentor (the mentorship ended or moved to another
-- mentor) keeps no part; the student keeps the whole journal. Only the mentor
-- part of institution.practice_context and of app.practice_placements changes;
-- the signatures, the arguments and the grants stay as they were.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.practice_context(
  p_placement_id uuid,
  OUT o_institution_id uuid, OUT o_user_id uuid, OUT o_part text,
  OUT o_starts_on date, OUT o_ends_on date, OUT o_mentorship_open boolean
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_placement record;
BEGIN
  SELECT r.user_id, r.institution_id INTO o_user_id, o_institution_id FROM institution.require_actor() r;
  IF p_placement_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT p.student_id, p.starts_on, p.ends_on, m.mentor_id, m.ended_at IS NULL AS open
    INTO v_placement
    FROM institution.practice_placement p
    JOIN institution.mentorship m ON m.id = p.mentorship_id AND m.institution_id = p.institution_id
   WHERE p.id = p_placement_id AND p.institution_id = o_institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The mentor part needs an open mentorship and a confirmed, unrevoked teacher
  -- role (as institution.work_relation): a revoked teacher and a former mentor
  -- keep no access (ARH-S1, O6).
  o_part := CASE WHEN v_placement.student_id = o_user_id THEN 'student'
                 WHEN v_placement.mentor_id = o_user_id AND v_placement.open
                      AND institution.actor_has_role('teacher') THEN 'mentor' END;
  IF o_part IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  o_starts_on := v_placement.starts_on;
  o_ends_on := v_placement.ends_on;
  o_mentorship_open := v_placement.open;
END
$$;

CREATE OR REPLACE FUNCTION app.practice_placements()
RETURNS TABLE (
  placement_id uuid, mentorship_id uuid, student_id uuid, student_given_name text, student_family_name text,
  organisation_name text, starts_on date, ends_on date, entry_count integer, signed_through date
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
    SELECT p.id, p.mentorship_id, p.student_id, n.given_name, n.family_name, p.organisation_name, p.starts_on,
           p.ends_on,
           (SELECT count(*)::integer FROM institution.practice_entry e WHERE e.placement_id = p.id),
           (SELECT s.through_date FROM institution.practice_signoff s WHERE s.placement_id = p.id
             ORDER BY s.seq DESC LIMIT 1)
      FROM institution.practice_placement p
      JOIN institution.mentorship m ON m.id = p.mentorship_id AND m.institution_id = p.institution_id
      LEFT JOIN identity.person_name n ON n.user_id = p.student_id AND n.institution_id = p.institution_id
     WHERE p.institution_id = v_actor.institution_id
       AND (p.student_id = v_actor.user_id
            OR (m.mentor_id = v_actor.user_id AND m.ended_at IS NULL AND institution.actor_has_role('teacher')))
     ORDER BY p.starts_on DESC, p.created_at DESC, p.id;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.practice_context(
  p_placement_id uuid,
  OUT o_institution_id uuid, OUT o_user_id uuid, OUT o_part text,
  OUT o_starts_on date, OUT o_ends_on date, OUT o_mentorship_open boolean
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_placement record;
BEGIN
  SELECT r.user_id, r.institution_id INTO o_user_id, o_institution_id FROM institution.require_actor() r;
  IF p_placement_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT p.student_id, p.starts_on, p.ends_on, m.mentor_id, m.ended_at IS NULL AS open
    INTO v_placement
    FROM institution.practice_placement p
    JOIN institution.mentorship m ON m.id = p.mentorship_id AND m.institution_id = p.institution_id
   WHERE p.id = p_placement_id AND p.institution_id = o_institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The mentor part needs the mentorship and a confirmed, unrevoked teacher role
  -- (as institution.actor_mentorship_role): a revoked teacher keeps no access.
  o_part := CASE WHEN v_placement.student_id = o_user_id THEN 'student'
                 WHEN v_placement.mentor_id = o_user_id AND institution.actor_has_role('teacher') THEN 'mentor' END;
  IF o_part IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  o_starts_on := v_placement.starts_on;
  o_ends_on := v_placement.ends_on;
  o_mentorship_open := v_placement.open;
END
$$;

CREATE OR REPLACE FUNCTION app.practice_placements()
RETURNS TABLE (
  placement_id uuid, mentorship_id uuid, student_id uuid, student_given_name text, student_family_name text,
  organisation_name text, starts_on date, ends_on date, entry_count integer, signed_through date
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
    SELECT p.id, p.mentorship_id, p.student_id, n.given_name, n.family_name, p.organisation_name, p.starts_on,
           p.ends_on,
           (SELECT count(*)::integer FROM institution.practice_entry e WHERE e.placement_id = p.id),
           (SELECT s.through_date FROM institution.practice_signoff s WHERE s.placement_id = p.id
             ORDER BY s.seq DESC LIMIT 1)
      FROM institution.practice_placement p
      JOIN institution.mentorship m ON m.id = p.mentorship_id AND m.institution_id = p.institution_id
      LEFT JOIN identity.person_name n ON n.user_id = p.student_id AND n.institution_id = p.institution_id
     WHERE p.institution_id = v_actor.institution_id
       AND (p.student_id = v_actor.user_id
            OR (m.mentor_id = v_actor.user_id AND institution.actor_has_role('teacher')))
     ORDER BY p.starts_on DESC, p.created_at DESC, p.id;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
