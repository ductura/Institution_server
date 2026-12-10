-- migrate:up
-- NF-PRAVEDNOST pravednost-prilagodbe-evidencije (owner's extension of
-- 8. 12. 2026., Ductus#2064): the accommodation mark of a work (D-50,
-- 20261108130000, 20261126100500) gets the kinds of the accommodation that the
-- view of the evidence takes into account: dictation, a screen reader,
-- dyslexia and a language that is not the writer's first. Dictated text, for
-- one, is then not shown to the teacher as an unexplained jump.
--
-- Sensitive data, so the least that can be kept: a closed list of codes on the
-- mark row and nothing else. No free text, reason, note, date or source of the
-- kind; the list is checked here (CHECK) and again in each call. The kinds live
-- and die with the mark: unmarking deletes the row and the kinds with it.
--
-- Who reads them is exactly who reads the mark (institution.work_accommodation,
-- as narrowed by 20261126100500): the student of the work and its holder, a
-- teacher of the course within the earlier-work rule or the mentor. Nobody
-- else: no assistant of a seminar group, co-mentor, other student, admin or
-- another institution. Who writes them is the student of the work, for
-- themselves, until their submission request (ZD409), through the same checks
-- and locks as the mark: set_work_accommodation_kinds runs set_work_accommodation
-- first, so its refusals and their order are those of the mark.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The kinds of p_kinds in the order of the closed list, each once; unknown
-- codes and nulls are dropped. The one order in which kinds are stored and read.
CREATE FUNCTION institution.accommodation_kinds_in_order(p_kinds text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(array_agg(l.kind ORDER BY l.n), '{}'::text[])
    FROM unnest(ARRAY['dictation', 'screen_reader', 'dyslexia', 'non_native_language']::text[])
         WITH ORDINALITY AS l(kind, n)
   WHERE l.kind = ANY (coalesce(p_kinds, '{}'::text[]))
$$;
REVOKE ALL ON FUNCTION institution.accommodation_kinds_in_order(text[]) FROM PUBLIC;

-- True when p_kinds is a list of known kinds, each once, without a null, in
-- the order of the closed list: exactly what accommodation_kinds_in_order gives back.
CREATE FUNCTION institution.accommodation_kinds_valid(p_kinds text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_kinds IS NOT NULL
     AND array_position(p_kinds, NULL) IS NULL
     AND p_kinds = institution.accommodation_kinds_in_order(p_kinds)
$$;
REVOKE ALL ON FUNCTION institution.accommodation_kinds_valid(text[]) FROM PUBLIC;

ALTER TABLE institution.work_accommodation
  ADD COLUMN kinds text[] NOT NULL DEFAULT '{}'::text[]
  CONSTRAINT work_accommodation_kinds_check CHECK (institution.accommodation_kinds_valid(kinds));

-- The kinds of the work of p_student_id on the assignment, for exactly the
-- readers of the mark; '{}' when the work is not marked or marked without a
-- kind, null for anyone else, so that nobody else learns whether a kind exists.
CREATE FUNCTION institution.work_accommodation_kinds(p_assignment_id uuid, p_student_id uuid) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  IF institution.work_accommodation(p_assignment_id, p_student_id) IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  RETURN coalesce(
    (SELECT w.kinds FROM institution.work_accommodation w
      WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id
        AND w.institution_id = v_institution),
    '{}'::text[]);
END
$$;

-- The caller marks or unmarks their own work, as set_work_accommodation, and
-- with p_kinds not null also sets the kinds of the mark (an empty list keeps
-- the mark without a kind). p_kinds null keeps the kinds in force, so a call
-- that only marks never erases them. Unmarking with a kind is a contradiction
-- (ZD422). Answers the kinds in force afterwards, '{}' when unmarked.
CREATE FUNCTION institution.set_work_accommodation_kinds(p_assignment_id uuid, p_marked boolean, p_kinds text[])
RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_kinds text[];
BEGIN
  -- Role, input, lock, membership and submission request, in that order (ZD403,
  -- ZD422, ZD409); nothing of the kinds is looked at before the caller passed them.
  PERFORM institution.set_work_accommodation(p_assignment_id, p_marked);
  -- A null, an unknown code or a repeated one makes the ordered list shorter.
  IF p_kinds IS NOT NULL AND (array_position(p_kinds, NULL) IS NOT NULL
       OR cardinality(p_kinds) <> cardinality(institution.accommodation_kinds_in_order(p_kinds))
       OR (NOT p_marked AND cardinality(p_kinds) > 0)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF p_kinds IS NOT NULL AND p_marked THEN
    UPDATE institution.work_accommodation w
       SET kinds = institution.accommodation_kinds_in_order(p_kinds)
     WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user
       AND w.kinds IS DISTINCT FROM institution.accommodation_kinds_in_order(p_kinds);
  END IF;
  SELECT w.kinds INTO v_kinds FROM institution.work_accommodation w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user;
  RETURN coalesce(v_kinds, '{}'::text[]);
END
$$;

REVOKE ALL ON FUNCTION institution.work_accommodation_kinds(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_work_accommodation_kinds(uuid, boolean, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.work_accommodation_kinds(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.set_work_accommodation_kinds(uuid, boolean, text[]) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.set_work_accommodation_kinds(uuid, boolean, text[]);
DROP FUNCTION institution.work_accommodation_kinds(uuid, uuid);
ALTER TABLE institution.work_accommodation DROP COLUMN kinds;
DROP FUNCTION institution.accommodation_kinds_valid(text[]);
DROP FUNCTION institution.accommodation_kinds_in_order(text[]);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
