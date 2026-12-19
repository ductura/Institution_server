-- migrate:up
-- PRISTUP-SAMODODJELA-SRV (Daniel 17. 12. 2026., t. 3): a course holder must be
-- someone other than the creating administrator (two-person rule). The holder
-- becomes the course's first teacher and so reads and grades its works; an
-- administrator who also holds the teacher role gets that relation only when
-- another administrator names them (institution.hand_over_course,
-- institution.mentorship_transfer and app.decide_mentor_substitution already
-- refuse the caller in the same way). They cannot open a course as a teacher
-- (20261224870000); one opened before they became an administrator is
-- resolved by another administrator (20261224850000).
--
-- institution.admin_create_course is redeclared from its latest definition
-- (20261224320000, which redeclared that of 20261119150000). The only change: a holder
-- equal to the caller is the same ZD422 as any other holder who cannot be
-- named, checked before the holder's role row is locked. Input, return, the
-- other answers and the privileges stay as they are (CREATE OR REPLACE keeps
-- the grants). No new table, no new code on the route.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.admin_create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_holder uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, as hand_over_course
  -- (20261111233000): a revocation waits for this transaction, and one that
  -- committed first, even while this call waited for the row, leaves no row.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false)
     -- Two-person rule: the holder is someone other than the creating
     -- administrator, who may also hold the teacher role.
     OR p_holder_id IS NOT DISTINCT FROM actor.user_id
     -- A confirmed, unrevoked teacher of the caller's institution, held FOR
     -- SHARE so the role cannot be revoked until this commits.
     OR institution.lock_teacher_role(p_holder_id) IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy INTO v_course, v_ai_policy
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    SELECT h.user_id INTO v_holder FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.valid_to IS NULL;
    IF v_ai_policy <> p_ai_policy OR v_holder IS DISTINCT FROM p_holder_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, p_holder_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, p_holder_id, actor.user_id);
  RETURN v_course;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.admin_create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_holder uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, as hand_over_course
  -- (20261111233000): a revocation waits for this transaction, and one that
  -- committed first, even while this call waited for the row, leaves no row.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false)
     -- A confirmed, unrevoked teacher of the caller's institution, held FOR
     -- SHARE so the role cannot be revoked until this commits.
     OR institution.lock_teacher_role(p_holder_id) IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy INTO v_course, v_ai_policy
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    SELECT h.user_id INTO v_holder FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.valid_to IS NULL;
    IF v_ai_policy <> p_ai_policy OR v_holder IS DISTINCT FROM p_holder_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, p_holder_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, p_holder_id, actor.user_id);
  RETURN v_course;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
