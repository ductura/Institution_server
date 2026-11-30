-- migrate:up
-- FUN-KOPIJA-BAZA (kopija-kolegija-baza): a teacher copies the assignments of one course they
-- teach into another, for example last year's course into this year's, which an administrator
-- made (institution.admin_create_course, unchanged).
--
-- 1. institution.copy_assignment (20261202190400, 20261219260000, 20261221120000) now also carries
--    the source's milestones (institution.work_milestone, 20261221140000): position, title,
--    description and submits. With a new deadline (p_due_at) each milestone moves by as much as
--    the deadline: by the same number of calendar days in Europe/Zagreb (the local time of day
--    stays, across a change of summer time as well), plus what is left of the difference as
--    elapsed seconds, whatever the session's TimeZone;
--    without one it keeps its date; no date stays none.
--    Not carried, as nothing else about a student: the deadlines per work
--    (work_milestone_deadline), the states (work_milestone_progress) and the events
--    (work_milestone_event); the copy's milestones start 'open'. A milestone that the move would
--    take outside the table's range, or outside the copy's [opens_at, due_at] (a new opens_at
--    alone, or a narrower window), is ZD422 and nothing is written (orchestrator's decision on
--    Ductus#2063); copy_course_assignments moves both dates alike. So is a move that would change
--    the order of the milestones, the deadline and the opening moved alike: across a change of
--    summer time a local time the new day skips is read an hour later and one it repeats is the
--    later of the two, so 02:45 and 03:15 would become 03:45 and 03:15 (Codex on SRV#1133). The
--    replay check of the key is unchanged: the
--    milestones, like the rubric, are carried once, when the copy is made.
--
-- 2. institution.copy_course_assignments(source, target, key, shift_days) copies every
--    assignment of the source course that is not a mentorship's, ordered by deadline, title and
--    id, each through copy_assignment with the key md5(key || source id) and both dates moved by
--    shift_days calendar days in Europe/Zagreb (the local time of day stays, also across a change
--    of summer time, whatever the session's TimeZone), and the milestones move alike. It answers
--    the pairs (source_id, copy_id) in that order.
--      - Who may (C-23, from relations only): the caller teaches both courses, in the caller's
--        institution. Every other refusal, a course that does not exist or of another
--        institution included, is one ZD403.
--      - ZD422: the same course twice, no key, shift_days null or outside 0..731, more than 100
--        assignments, or any copy that copy_assignment refuses (an AI rule wider than the
--        target's, for one): the whole call writes nothing.
--      - The same key again answers the same pairs (the derived keys replay each copy). The
--        request is recorded (institution.course_copy_request: source, target, shift and the
--        source assignments, in order) even when the source has none, so a replay with other
--        arguments, or after an assignment was added to the source, is ZD409, not a new copy.
--        A refused call records nothing.
--      - Races (READ COMMITTED): the set copied is the set of rows locked FOR SHARE (by id), taken
--        by the locking statement itself, and their versions are read by a later statement, once
--        the locks are held; copy_assignment locks its source the same way. So neither an
--        assignment published meanwhile, nor a new version or a new list of milestones
--        (app.replace_assignment_milestones, FOR UPDATE on the assignment), lands between the
--        checks and the copy.
--    Groups stay with the source's course: the copy of a group's assignment is an assignment
--    of the whole target course (assignment_group is not carried).
--
-- institution.course_copy_request has RLS forced, an owner policy and no grant: only the
-- function reads and writes it. It holds no row about a student.
--
-- EXECUTE only for ductus_app. Errors carry no input: ZD401 no session, ZD403 no relation,
-- ZD409 a key replayed with other content, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One row per request of copy_course_assignments that wrote its copies: the key of its
-- creator, what it was asked, and the source assignments it copied, in the order answered.
CREATE TABLE institution.course_copy_request (
  institution_id uuid NOT NULL,
  created_by uuid NOT NULL,
  request_id uuid NOT NULL,
  source_course uuid NOT NULL,
  target_course uuid NOT NULL,
  shift_days integer NOT NULL CHECK (shift_days BETWEEN 0 AND 731),
  source_ids uuid[] NOT NULL CHECK (cardinality(source_ids) <= 100 AND array_position(source_ids, NULL) IS NULL),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (created_by, request_id),
  CHECK (source_course <> target_course),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (source_course, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (target_course, institution_id) REFERENCES institution.course (id, institution_id)
);
ALTER TABLE institution.course_copy_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_copy_request FORCE ROW LEVEL SECURITY;
CREATE POLICY course_copy_request_owner ON institution.course_copy_request TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.course_copy_request FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.copy_assignment(
  p_assignment_id uuid, p_course_id uuid, p_request_id uuid, p_opens_at timestamptz, p_due_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  src record;
  existing record;
  v_opens_at timestamptz;
  v_due_at timestamptz;
  v_assignment uuid;
  v_days integer := 0;
  v_rest interval := interval '0';
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- One reading of the source: its row is locked first, as app.replace_assignment_milestones
  -- locks it to write the list (FOR UPDATE), so neither a new version nor a new list of
  -- milestones lands between the checks below and the copy. The version is read by a second
  -- statement: a locking join would recheck a new current_version against the old version row.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id AND a.course_id IS NOT NULL
     AND institution.actor_course_role(a.course_id) = 'teacher'
     FOR SHARE;
  -- The source's current version, only of a course assignment of the
  -- caller's institution that the caller teaches.
  SELECT v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy, v.ai_purposes,
         v.evidence_profile, v.import_allowed, v.word_min, v.word_max, v.purpose_catalog_version,
         v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO src
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id AND a.course_id IS NOT NULL
     AND institution.actor_course_role(a.course_id) = 'teacher';
  IF NOT FOUND OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  v_opens_at := coalesce(p_opens_at, src.opens_at);
  v_due_at := coalesce(p_due_at, src.due_at);
  -- Checked here, before the table constraint, whose error quotes the row.
  IF p_request_id IS NULL
     OR NOT institution.is_assignment_content(src.title, src.instructions, src.work_type, v_opens_at, v_due_at,
                                              src.ai_policy, src.ai_purposes, src.evidence_profile,
                                              src.import_allowed, src.purpose_catalog_version)
     OR NOT institution.is_word_range(src.word_min, src.word_max)
     OR (src.ai_summary_only AND (src.ai_policy = 'prohibited' OR coalesce(cardinality(src.ai_purposes), 0) > 0))
     OR institution.ai_policy_rank(src.ai_policy)
        > (SELECT institution.ai_policy_rank(c.ai_policy) FROM institution.course c
            WHERE c.id = p_course_id AND c.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.assignment (course_id, institution_id, created_by, request_id, is_practice,
                                      external_tools_allowed, ai_summary_only)
  VALUES (p_course_id, actor.institution_id, actor.user_id, p_request_id, src.is_practice,
          src.external_tools_allowed, src.ai_summary_only)
  ON CONFLICT (created_by, request_id) WHERE request_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_assignment;

  IF v_assignment IS NOT NULL THEN
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, work_language, created_by
    )
    VALUES (v_assignment, 1, src.title, src.instructions, src.work_type, v_opens_at, v_due_at, src.ai_policy,
            src.ai_purposes, src.evidence_profile, src.import_allowed, src.word_min, src.word_max,
            src.purpose_catalog_version, src.work_language, actor.user_id);
    -- The latest version of the source's rubric, as version 1 of the copy's own; none without one.
    INSERT INTO institution.assignment_rubric_version (institution_id, assignment_id, version, criteria, created_by)
    SELECT actor.institution_id, v_assignment, 1, r.criteria, actor.user_id
      FROM institution.assignment_rubric_version r
     WHERE r.assignment_id = p_assignment_id AND r.institution_id = actor.institution_id
     ORDER BY r.version DESC
     LIMIT 1;
    -- The source's milestones as the teacher set them: no deadline per work, no state, no event.
    -- A new deadline of the assignment moves them by as much; without one they keep theirs.
    -- The move is in calendar days of Europe/Zagreb, as copy_course_assignments moves both
    -- dates, plus the rest of the difference as elapsed time (none when the deadline moved by
    -- whole days). An elapsed interval alone would be an hour short or long across a change of
    -- summer time, and a milestone at the opening would fall before the copy's opening.
    -- The rest is seconds only: a difference of timestamptz past 24 hours (an hour longer across
    -- the end of summer time) has a day, which + adds as a calendar day in the session's
    -- TimeZone, so the copy would depend on it (Codex on SRV#1134). Every other step is in
    -- Europe/Zagreb's local time (AT TIME ZONE, ::date, whole days on a timestamp), whatever the
    -- session's TimeZone.
    IF p_due_at IS NOT NULL THEN
      v_days := (v_due_at AT TIME ZONE 'Europe/Zagreb')::date - (src.due_at AT TIME ZONE 'Europe/Zagreb')::date;
      v_rest := make_interval(secs => extract(epoch FROM v_due_at)
                                      - extract(epoch FROM CASE WHEN v_days = 0 THEN src.due_at
                                                                ELSE ((src.due_at AT TIME ZONE 'Europe/Zagreb')
                                                                      + v_days * interval '1 day')
                                                                     AT TIME ZONE 'Europe/Zagreb' END));
    END IF;
    -- Two rules, checked here, before the table constraint, whose error quotes the row; either
    -- broken is ZD422 and nothing is written:
    -- (a) Every moved milestone falls in the copy's [opens_at, due_at], the rule of
    --     app.replace_assignment_milestones (20261221140000), or the teacher could not save the
    --     copy's list unchanged: a new opens_at alone or a narrower window breaks it.
    -- (b) The move keeps the source's order. A local time that the new day does not have (the
    --     hour skipped when summer time starts) is read in the offset before the change, so an
    --     hour later (02:45 becomes 03:45), and one it has twice (the hour repeated when summer
    --     time ends) is the later of the two, in standard time; either way, whatever the session's
    --     TimeZone. So dates an hour or less apart across a change can swap or meet: 02:45 and
    --     03:15 become 03:45 and 03:15. Of the dated milestones, the deadline and the opening
    --     (when the copy's opening is the source's moved alike, as copy_course_assignments moves
    --     it), every pair keeps its order: an earlier one stays strictly earlier, two at the same
    --     time stay together. The deadline is moved alike by construction (v_days and v_rest).
    IF EXISTS (WITH moved AS (
                 SELECT m.due_at AS before,
                        CASE WHEN v_days = 0 THEN m.due_at
                             ELSE ((m.due_at AT TIME ZONE 'Europe/Zagreb') + v_days * interval '1 day')
                                  AT TIME ZONE 'Europe/Zagreb' END + v_rest AS after,
                        true AS milestone
                   FROM institution.work_milestone m
                  WHERE m.assignment_id = p_assignment_id AND m.institution_id = actor.institution_id
                    AND m.due_at IS NOT NULL
                 UNION ALL
                 SELECT src.due_at, v_due_at, false
                 UNION ALL
                 SELECT src.opens_at, v_opens_at, false
                  WHERE v_opens_at = CASE WHEN v_days = 0 THEN src.opens_at
                                          ELSE ((src.opens_at AT TIME ZONE 'Europe/Zagreb') + v_days * interval '1 day')
                                               AT TIME ZONE 'Europe/Zagreb' END + v_rest)
               SELECT 1 FROM moved x
                WHERE (x.milestone
                       AND (NOT (x.after >= '0001-01-01T00:00:00Z' AND x.after < '10000-01-01T00:00:00Z')
                            OR x.after < v_opens_at OR x.after > v_due_at))
                   OR EXISTS (SELECT 1 FROM moved y WHERE x.before < y.before AND NOT x.after < y.after)) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, description, due_at, submits)
    SELECT actor.institution_id, v_assignment, m.position, m.title, m.description, moved.due_at, m.submits
      FROM institution.work_milestone m
     CROSS JOIN LATERAL (SELECT CASE WHEN v_days = 0 THEN m.due_at
                                     ELSE ((m.due_at AT TIME ZONE 'Europe/Zagreb') + v_days * interval '1 day')
                                          AT TIME ZONE 'Europe/Zagreb' END + v_rest AS due_at) moved
     WHERE m.assignment_id = p_assignment_id AND m.institution_id = actor.institution_id;
    RETURN v_assignment;
  END IF;

  -- A key belongs to one creator. A replay answers the earlier copy only when
  -- its course and its first version are what this call would write. The
  -- rubric and the milestones are not compared: they were carried once, when
  -- the copy was made.
  SELECT a.id, a.course_id, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
         v.ai_purposes, v.evidence_profile, v.import_allowed, v.word_min, v.word_max,
         v.purpose_catalog_version, v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO existing
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = 1
   WHERE a.created_by = actor.user_id AND a.request_id = p_request_id;
  IF existing.id IS NULL
     OR existing.course_id IS DISTINCT FROM p_course_id
     OR existing.title IS DISTINCT FROM src.title
     OR existing.instructions IS DISTINCT FROM src.instructions
     OR existing.work_type IS DISTINCT FROM src.work_type
     OR existing.opens_at IS DISTINCT FROM v_opens_at
     OR existing.due_at IS DISTINCT FROM v_due_at
     OR existing.ai_policy IS DISTINCT FROM src.ai_policy
     OR existing.ai_purposes IS DISTINCT FROM src.ai_purposes
     OR existing.evidence_profile IS DISTINCT FROM src.evidence_profile
     OR existing.import_allowed IS DISTINCT FROM src.import_allowed
     OR existing.word_min IS DISTINCT FROM src.word_min
     OR existing.word_max IS DISTINCT FROM src.word_max
     OR existing.purpose_catalog_version IS DISTINCT FROM src.purpose_catalog_version
     OR existing.work_language IS DISTINCT FROM src.work_language
     OR existing.is_practice IS DISTINCT FROM src.is_practice
     OR existing.external_tools_allowed IS DISTINCT FROM src.external_tools_allowed
     OR existing.ai_summary_only IS DISTINCT FROM src.ai_summary_only THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN existing.id;
END
$$;


CREATE FUNCTION institution.copy_course_assignments(
  p_source_course uuid, p_target_course uuid, p_request_id uuid, p_shift_days integer
) RETURNS TABLE (source_id uuid, copy_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  earlier record;
  v_ids uuid[];
  v_id uuid;
  v_opens_at timestamptz;
  v_due_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- One answer for every refusal: no such course, another institution's, or not taught.
  IF p_source_course IS NULL OR p_target_course IS NULL
     OR NOT EXISTS (SELECT 1 FROM institution.course c
                     WHERE c.id = p_source_course AND c.institution_id = actor.institution_id)
     OR NOT EXISTS (SELECT 1 FROM institution.course c
                     WHERE c.id = p_target_course AND c.institution_id = actor.institution_id)
     OR institution.actor_course_role(p_source_course) IS DISTINCT FROM 'teacher'
     OR institution.actor_course_role(p_target_course) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_source_course = p_target_course OR p_request_id IS NULL
     OR p_shift_days IS NULL OR p_shift_days NOT BETWEEN 0 AND 731 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The source's course assignments are locked (in one order, by id), and the set copied is the
  -- set this statement locked: under READ COMMITTED an assignment published after it is not in
  -- the set, so nothing below reads a row that is not locked. The versions are read by the
  -- next statement, once the locks are held (a locking join would recheck a new
  -- current_version against the old version row), so every version and every list of
  -- milestones copied below is the one checked here: a new version and
  -- app.replace_assignment_milestones lock the assignment FOR UPDATE.
  SELECT coalesce(array_agg(l.id), '{}')
    INTO v_ids
    FROM (SELECT a.id FROM institution.assignment a
           WHERE a.course_id = p_source_course AND a.institution_id = actor.institution_id
             AND a.mentorship_id IS NULL
           ORDER BY a.id
             FOR SHARE) l;
  SELECT coalesce(array_agg(a.id ORDER BY v.due_at, v.title, a.id), '{}')
    INTO v_ids
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = ANY (v_ids) AND a.institution_id = actor.institution_id;
  IF cardinality(v_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The request is recorded before any copy, also when the source has nothing to copy: a
  -- replay of the key then answers the same pairs, or is ZD409 when it asks something else
  -- (another course, shift or set of source assignments, one added since included). A call
  -- running with the same key waits here for the first one and then reads its row. A refusal
  -- below ends the statement and the row goes with it.
  INSERT INTO institution.course_copy_request
    (institution_id, created_by, request_id, source_course, target_course, shift_days, source_ids)
  VALUES (actor.institution_id, actor.user_id, p_request_id, p_source_course, p_target_course, p_shift_days, v_ids)
  ON CONFLICT (created_by, request_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT r.institution_id, r.source_course, r.target_course, r.shift_days, r.source_ids
      INTO earlier
      FROM institution.course_copy_request r
     WHERE r.created_by = actor.user_id AND r.request_id = p_request_id;
    IF earlier.institution_id IS DISTINCT FROM actor.institution_id
       OR earlier.source_course IS DISTINCT FROM p_source_course
       OR earlier.target_course IS DISTINCT FROM p_target_course
       OR earlier.shift_days IS DISTINCT FROM p_shift_days
       OR NOT (earlier.source_ids @> v_ids AND v_ids @> earlier.source_ids) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    -- The same pairs in the same order as the first answer.
    v_ids := earlier.source_ids;
  END IF;

  -- Any refusal of one copy ends the call, and the statement writes nothing. On a replay each
  -- copy_assignment answers its earlier copy, or ZD409 if the source has changed since.
  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT v.opens_at, v.due_at INTO v_opens_at, v_due_at
      FROM institution.assignment a
      JOIN institution.assignment_version v
        ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
     WHERE a.id = v_id AND a.institution_id = actor.institution_id;
    -- p_shift_days calendar days in Europe/Zagreb, whatever the session's TimeZone: the local
    -- time of day stays across a change of summer time, and copy_assignment moves the
    -- milestones by the same days. No shift leaves both dates exactly as they are.
    IF p_shift_days <> 0 THEN
      v_opens_at := ((v_opens_at AT TIME ZONE 'Europe/Zagreb') + p_shift_days * interval '1 day') AT TIME ZONE 'Europe/Zagreb';
      v_due_at := ((v_due_at AT TIME ZONE 'Europe/Zagreb') + p_shift_days * interval '1 day') AT TIME ZONE 'Europe/Zagreb';
    END IF;
    source_id := v_id;
    copy_id := institution.copy_assignment(v_id, p_target_course, md5(p_request_id::text || v_id::text)::uuid,
                                           v_opens_at, v_due_at);
    RETURN NEXT;
  END LOOP;
END
$$;

REVOKE ALL ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_app;
REVOKE ALL ON FUNCTION institution.copy_course_assignments(uuid, uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.copy_course_assignments(uuid, uuid, uuid, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.copy_course_assignments(uuid, uuid, uuid, integer);
DROP TABLE institution.course_copy_request;

-- The body of 20261221120000_assignment_copy_rubric.sql.
CREATE OR REPLACE FUNCTION institution.copy_assignment(
  p_assignment_id uuid, p_course_id uuid, p_request_id uuid, p_opens_at timestamptz, p_due_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  src record;
  existing record;
  v_opens_at timestamptz;
  v_due_at timestamptz;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The source's current version, only of a course assignment of the
  -- caller's institution that the caller teaches.
  SELECT v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy, v.ai_purposes,
         v.evidence_profile, v.import_allowed, v.word_min, v.word_max, v.purpose_catalog_version,
         v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO src
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id AND a.course_id IS NOT NULL
     AND institution.actor_course_role(a.course_id) = 'teacher';
  IF NOT FOUND OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  v_opens_at := coalesce(p_opens_at, src.opens_at);
  v_due_at := coalesce(p_due_at, src.due_at);
  -- Checked here, before the table constraint, whose error quotes the row.
  IF p_request_id IS NULL
     OR NOT institution.is_assignment_content(src.title, src.instructions, src.work_type, v_opens_at, v_due_at,
                                              src.ai_policy, src.ai_purposes, src.evidence_profile,
                                              src.import_allowed, src.purpose_catalog_version)
     OR NOT institution.is_word_range(src.word_min, src.word_max)
     OR (src.ai_summary_only AND (src.ai_policy = 'prohibited' OR coalesce(cardinality(src.ai_purposes), 0) > 0))
     OR institution.ai_policy_rank(src.ai_policy)
        > (SELECT institution.ai_policy_rank(c.ai_policy) FROM institution.course c
            WHERE c.id = p_course_id AND c.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.assignment (course_id, institution_id, created_by, request_id, is_practice,
                                      external_tools_allowed, ai_summary_only)
  VALUES (p_course_id, actor.institution_id, actor.user_id, p_request_id, src.is_practice,
          src.external_tools_allowed, src.ai_summary_only)
  ON CONFLICT (created_by, request_id) WHERE request_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_assignment;

  IF v_assignment IS NOT NULL THEN
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, work_language, created_by
    )
    VALUES (v_assignment, 1, src.title, src.instructions, src.work_type, v_opens_at, v_due_at, src.ai_policy,
            src.ai_purposes, src.evidence_profile, src.import_allowed, src.word_min, src.word_max,
            src.purpose_catalog_version, src.work_language, actor.user_id);
    -- The latest version of the source's rubric, as version 1 of the copy's own; none without one.
    INSERT INTO institution.assignment_rubric_version (institution_id, assignment_id, version, criteria, created_by)
    SELECT actor.institution_id, v_assignment, 1, r.criteria, actor.user_id
      FROM institution.assignment_rubric_version r
     WHERE r.assignment_id = p_assignment_id AND r.institution_id = actor.institution_id
     ORDER BY r.version DESC
     LIMIT 1;
    RETURN v_assignment;
  END IF;

  -- A key belongs to one creator. A replay answers the earlier copy only when
  -- its course and its first version are what this call would write. The
  -- rubric is not compared: it was carried once, when the copy was made.
  SELECT a.id, a.course_id, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
         v.ai_purposes, v.evidence_profile, v.import_allowed, v.word_min, v.word_max,
         v.purpose_catalog_version, v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO existing
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = 1
   WHERE a.created_by = actor.user_id AND a.request_id = p_request_id;
  IF existing.id IS NULL
     OR existing.course_id IS DISTINCT FROM p_course_id
     OR existing.title IS DISTINCT FROM src.title
     OR existing.instructions IS DISTINCT FROM src.instructions
     OR existing.work_type IS DISTINCT FROM src.work_type
     OR existing.opens_at IS DISTINCT FROM v_opens_at
     OR existing.due_at IS DISTINCT FROM v_due_at
     OR existing.ai_policy IS DISTINCT FROM src.ai_policy
     OR existing.ai_purposes IS DISTINCT FROM src.ai_purposes
     OR existing.evidence_profile IS DISTINCT FROM src.evidence_profile
     OR existing.import_allowed IS DISTINCT FROM src.import_allowed
     OR existing.word_min IS DISTINCT FROM src.word_min
     OR existing.word_max IS DISTINCT FROM src.word_max
     OR existing.purpose_catalog_version IS DISTINCT FROM src.purpose_catalog_version
     OR existing.work_language IS DISTINCT FROM src.work_language
     OR existing.is_practice IS DISTINCT FROM src.is_practice
     OR existing.external_tools_allowed IS DISTINCT FROM src.external_tools_allowed
     OR existing.ai_summary_only IS DISTINCT FROM src.ai_summary_only THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN existing.id;
END
$$;

REVOKE ALL ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
