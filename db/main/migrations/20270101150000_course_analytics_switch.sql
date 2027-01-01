-- migrate:up
-- EF-217: the teacher switches an analytic of a course off, and the student
-- reads which ones are shown for an assignment. What is off is answered to
-- nobody, neither the teacher nor the student; the record itself is untouched
-- and nothing stored is deleted. Three kinds are switched here:
--
--   origin_composition  the composition and the shares by kind of origin and
--                       the comparison with the faculty's thresholds
--   review_flags        the review flags; they are computed from the
--                       composition, so they are also off while it is off
--   autotyper_flag      the autotyper flag
--
-- The rhythm of typing keeps its own switch (20261214120000) and is only
-- listed for the student.
--
--   institution.course_analytics_setting    one row per course and kind a teacher
--                                           ever switched; no row means on
--   audit.course_analytics_switch_event     append-only, in the same call
--   app.course_analytics_read(course)       only a teacher of the course
--   app.course_analytics_switch(course, kind, on)  the same; switching on is
--     refused (ZD409) once a student read or confirmed a notice of the course
--     while the kind was off: what the student agreed to may only be narrowed
--     (Ustav, rule 14)
--   app.student_assignment_analytics(assignment)   only its own student
--   app.work_analytics_shown(document, kind)       whoever may read the work
--
-- One answer, ZD403, for every refusal of access (C-23). A work of a
-- mentorship has no course, so nothing is switched off for it.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.course_analytics_setting (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('origin_composition', 'review_flags', 'autotyper_flag')),
  enabled boolean NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id, course_id, kind),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (changed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX course_analytics_setting_by_idx
  ON institution.course_analytics_setting (changed_by, institution_id);
ALTER TABLE institution.course_analytics_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_analytics_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY course_analytics_setting_owner ON institution.course_analytics_setting
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE audit.course_analytics_switch_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  course_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('origin_composition', 'review_flags', 'autotyper_flag')),
  enabled boolean NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX course_analytics_switch_event_course_idx
  ON audit.course_analytics_switch_event (institution_id, course_id, occurred_at);
CREATE INDEX course_analytics_switch_event_actor_idx
  ON audit.course_analytics_switch_event (actor_id, institution_id);
CREATE TRIGGER course_analytics_switch_event_append_only
  BEFORE UPDATE OR DELETE ON audit.course_analytics_switch_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER course_analytics_switch_event_no_truncate
  BEFORE TRUNCATE ON audit.course_analytics_switch_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.course_analytics_switch_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.course_analytics_switch_event FORCE ROW LEVEL SECURITY;
CREATE POLICY course_analytics_switch_event_owner ON audit.course_analytics_switch_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- Both tables leave with the institution, next to the other settings of a course.
DO $$
DECLARE
  v_line text;
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  FOREACH v_line IN ARRAY ARRAY['    (''audit.course_member_event'', 26, ''{}''::text[]),' || E'\n',
    '    (''institution.course_assistant_setting'', 10, ''{}''::text[]),' || E'\n'] LOOP
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
      RAISE EXCEPTION 'EF-217: institution_exit_sources does not contain the expected line once: %', v_line;
    END IF;
  END LOOP;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_def,
    '    (''audit.course_member_event'', 26, ''{}''::text[]),' || E'\n',
    '    (''audit.course_member_event'', 26, ''{}''::text[]),' || E'\n'
      || '    (''audit.course_analytics_switch_event'', 26, ''{}''::text[]),' || E'\n'),
    '    (''institution.course_assistant_setting'', 10, ''{}''::text[]),' || E'\n',
    '    (''institution.course_assistant_setting'', 10, ''{}''::text[]),' || E'\n'
      || '    (''institution.course_analytics_setting'', 10, ''{}''::text[]),' || E'\n');
END
$$;

-- The three kinds of a course in their fixed order; shown is what holds. No
-- course (a mentorship) has no setting, so everything is on.
CREATE FUNCTION institution.course_analytics_view(p_course_id uuid)
RETURNS TABLE (kind text, enabled boolean, shown boolean, changed_by uuid, changed_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH k AS (
    SELECT x.kind, x.position, coalesce(s.enabled, true) AS enabled, s.changed_by, s.changed_at
      FROM unnest(ARRAY['origin_composition', 'review_flags', 'autotyper_flag'])
           WITH ORDINALITY AS x (kind, position)
      LEFT JOIN institution.course c ON c.id = p_course_id
      LEFT JOIN institution.course_analytics_setting s
        ON s.institution_id = c.institution_id AND s.course_id = c.id AND s.kind = x.kind
  )
  SELECT k.kind, k.enabled,
         k.enabled AND (k.kind <> 'review_flags'
                        OR (SELECT o.enabled FROM k o WHERE o.kind = 'origin_composition')),
         k.changed_by, k.changed_at
    FROM k ORDER BY k.position
$$;

-- False for a kind that does not exist, so that a mistake hides and never shows.
CREATE FUNCTION institution.assignment_analytics_shown(p_assignment_id uuid, p_kind text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((SELECT v.shown FROM institution.assignment a
    CROSS JOIN LATERAL institution.course_analytics_view(a.course_id) v
   WHERE a.id = p_assignment_id AND v.kind = p_kind), false)
$$;

CREATE FUNCTION institution.require_analytics_shown(p_assignment_id uuid, p_kind text)
RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF NOT institution.assignment_analytics_shown(p_assignment_id, p_kind) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION app.course_analytics_read(p_course_id uuid)
RETURNS TABLE (kind text, enabled boolean, shown boolean, changed_by_name text, changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_course_teacher(p_course_id);
  RETURN QUERY
    SELECT v.kind, v.enabled, v.shown,
           CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, v.changed_at
      FROM institution.course_analytics_view(p_course_id)
           WITH ORDINALITY AS v (kind, enabled, shown, changed_by, changed_at, position)
      LEFT JOIN identity.person_name n
        ON n.user_id = v.changed_by AND n.institution_id = v_actor.institution_id
     ORDER BY v.position;
END
$$;

CREATE FUNCTION app.course_analytics_switch(p_course_id uuid, p_kind text, p_enabled boolean)
RETURNS TABLE (kind text, enabled boolean, shown boolean, changed_by_name text, changed_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_current record;
BEGIN
  PERFORM institution.require_actor();
  IF p_enabled IS NULL OR p_kind IS NULL
     OR p_kind NOT IN ('origin_composition', 'review_flags', 'autotyper_flag') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_actor FROM institution.require_course_teacher(p_course_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('course_analytics:' || p_course_id::text, 0));
  SELECT v.enabled, v.changed_at INTO v_current
    FROM institution.course_analytics_view(p_course_id) v WHERE v.kind = p_kind;
  -- The same state again changes nothing: the time of switching off must stay.
  IF v_current.enabled IS DISTINCT FROM p_enabled THEN
    IF p_enabled AND EXISTS (
      SELECT 1 FROM institution.assignment a
       WHERE a.course_id = p_course_id AND a.institution_id = v_actor.institution_id
         AND (EXISTS (SELECT 1 FROM institution.notice_read r
                       WHERE r.assignment_id = a.id AND r.read_at >= v_current.changed_at)
              OR EXISTS (SELECT 1 FROM institution.notice_acknowledgment c
                          WHERE c.assignment_id = a.id AND c.acknowledged_at >= v_current.changed_at))) THEN
      RAISE EXCEPTION 'already confirmed' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.course_analytics_setting AS s
           (institution_id, course_id, kind, enabled, changed_by)
    VALUES (v_actor.institution_id, p_course_id, p_kind, p_enabled, v_actor.user_id)
    ON CONFLICT ON CONSTRAINT course_analytics_setting_pkey
      DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = now();
    INSERT INTO audit.course_analytics_switch_event (institution_id, course_id, kind, enabled, actor_id)
    VALUES (v_actor.institution_id, p_course_id, p_kind, p_enabled, v_actor.user_id);
  END IF;
  RETURN QUERY SELECT * FROM app.course_analytics_read(p_course_id);
END
$$;

CREATE FUNCTION app.student_assignment_analytics(p_assignment_id uuid)
RETURNS TABLE (kind text, shown boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  IF p_assignment_id IS NULL
     OR NOT p_assignment_id = ANY (institution.actor_assignment_ids('{student}')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT x.kind, CASE x.kind WHEN 'input_rhythm' THEN app.input_rhythm_on(p_assignment_id)
                               ELSE institution.assignment_analytics_shown(p_assignment_id, x.kind) END
      FROM unnest(ARRAY['origin_composition', 'review_flags', 'autotyper_flag', 'input_rhythm'])
           WITH ORDINALITY AS x (kind, position)
     ORDER BY x.position;
END
$$;

CREATE FUNCTION app.work_analytics_shown(p_document_id text, p_kind text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN institution.assignment_analytics_shown(v_access.assignment_id, p_kind);
END
$$;

REVOKE ALL ON FUNCTION institution.course_analytics_view(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.assignment_analytics_shown(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.require_analytics_shown(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.course_analytics_read(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.course_analytics_switch(uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_assignment_analytics(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.work_analytics_shown(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.course_analytics_read(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.course_analytics_switch(uuid, text, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_assignment_analytics(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.work_analytics_shown(text, text) TO ductus_app;

-- Every reader of the composition goes through one of these five functions. The
-- check stands right after the check of access, with the same refusal.
DO $$
DECLARE
  v_line constant text := E'  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);\n';
  v_name text;
  v_def text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['app.work_origin_composition(text)', 'app.work_origin_composition_v2(text)',
    'app.work_origin_shares(text,bigint)', 'app.work_origin_shares_counted(text,bigint)',
    'app.work_origin_comparison(text)'] LOOP
    v_def := pg_catalog.pg_get_functiondef(v_name::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, ''))
       <> pg_catalog.length(v_line) THEN
      RAISE EXCEPTION 'EF-217: % does not contain the check of access once', v_name;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_line, v_line
      || E'  PERFORM institution.require_analytics_shown(v_access.assignment_id, ''origin_composition'');\n');
  END LOOP;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['app.work_origin_composition(text)', 'app.work_origin_composition_v2(text)',
    'app.work_origin_shares(text,bigint)', 'app.work_origin_shares_counted(text,bigint)',
    'app.work_origin_comparison(text)'] LOOP
    EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef(v_name::regprocedure),
      E'  PERFORM institution.require_analytics_shown(v_access.assignment_id, ''origin_composition'');\n', '');
  END LOOP;
END
$$;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''audit.course_analytics_switch_event'', 26, ''{}''::text[]),' || E'\n', ''),
    '    (''institution.course_analytics_setting'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.work_analytics_shown(text, text);
DROP FUNCTION app.student_assignment_analytics(uuid);
DROP FUNCTION app.course_analytics_switch(uuid, text, boolean);
DROP FUNCTION app.course_analytics_read(uuid);
DROP FUNCTION institution.require_analytics_shown(uuid, text);
DROP FUNCTION institution.assignment_analytics_shown(uuid, text);
DROP FUNCTION institution.course_analytics_view(uuid);
DROP TABLE audit.course_analytics_switch_event;
DROP TABLE institution.course_analytics_setting;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
