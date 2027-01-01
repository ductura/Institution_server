-- R-122: a teacher narrows, for the course, the kinds of origin a work is compared with the thresholds of
-- the faculty for. A kind outside the list is not compared, for the student and the teacher alike; the
-- thresholds stay the faculty's and nobody can add or change one here.
--
--   institution.course_origin_kinds       the kinds of a course; no row: not narrowed, an empty list: none
--   audit.course_origin_kinds_event       every change, never changed itself; NULL: no longer narrowed
--   app.course_origin_kinds_read / _put   a teacher of the course reads and replaces the list; NULL is
--                                         "not narrowed". ZD401 no session, ZD403 anyone else and an
--                                         unknown course, ZD422 a list that is not one
--   app.origin_rules_for_assignment       the set in force for an assignment: that of the institution,
--                                         without the kinds its course left out
--
-- The click on submission binds that set and the comparison of a work not submitted follows it, so a
-- submitted work keeps the kinds of its click, as it keeps the thresholds (20261229270000).
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.course_origin_kinds (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  kinds text[] NOT NULL,
  PRIMARY KEY (institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  -- The kinds that hold a threshold, each at most once.
  CONSTRAINT course_origin_kinds_closed CHECK (
    kinds <@ ARRAY['assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known', 'pasted_unknown']
    AND cardinality(kinds) = ('assistant_inserted' = ANY (kinds))::integer + ('assistant_match' = ANY (kinds))::integer
      + ('imported_file' = ANY (kinds))::integer + ('pasted_known' = ANY (kinds))::integer
      + ('pasted_unknown' = ANY (kinds))::integer)
);
ALTER TABLE institution.course_origin_kinds ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_origin_kinds FORCE ROW LEVEL SECURITY;
CREATE POLICY course_origin_kinds_owner ON institution.course_origin_kinds
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.course_origin_kinds FROM PUBLIC, ductus_app;

CREATE TABLE audit.course_origin_kinds_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  course_id uuid NOT NULL,
  kinds text[],
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX course_origin_kinds_event_course_idx
  ON audit.course_origin_kinds_event (institution_id, course_id, occurred_at);
CREATE INDEX course_origin_kinds_event_actor_idx ON audit.course_origin_kinds_event (actor_id, institution_id);
CREATE TRIGGER course_origin_kinds_event_append_only BEFORE UPDATE OR DELETE ON audit.course_origin_kinds_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER course_origin_kinds_event_no_truncate BEFORE TRUNCATE ON audit.course_origin_kinds_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.course_origin_kinds_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.course_origin_kinds_event FORCE ROW LEVEL SECURITY;
CREATE POLICY course_origin_kinds_event_owner ON audit.course_origin_kinds_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.course_origin_kinds_event FROM PUBLIC, ductus_app;

-- One row; kinds is NULL while the course is not narrowed.
CREATE FUNCTION app.course_origin_kinds_read(p_course_id uuid)
RETURNS TABLE (kinds text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_course_teacher(p_course_id);
  RETURN QUERY SELECT (SELECT k.kinds FROM institution.course_origin_kinds k
                        WHERE k.institution_id = v_actor.institution_id AND k.course_id = p_course_id);
END
$$;
REVOKE ALL ON FUNCTION app.course_origin_kinds_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.course_origin_kinds_read(uuid) TO ductus_app;

-- The list as kept: in the order of the kinds. The same list again changes and records nothing.
CREATE FUNCTION app.course_origin_kinds_put(p_course_id uuid, p_kinds text[])
RETURNS TABLE (kinds text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_kinds text[];
BEGIN
  SELECT * INTO v_actor FROM institution.require_course_teacher(p_course_id);
  IF p_kinds IS NULL THEN
    DELETE FROM institution.course_origin_kinds k
     WHERE k.institution_id = v_actor.institution_id AND k.course_id = p_course_id;
  ELSE
    SELECT coalesce(array_agg(t.kind ORDER BY t.kind COLLATE "C"), '{}') INTO v_kinds FROM unnest(p_kinds) AS t(kind);
    INSERT INTO institution.course_origin_kinds AS k (institution_id, course_id, kinds)
    VALUES (v_actor.institution_id, p_course_id, v_kinds)
    ON CONFLICT (institution_id, course_id) DO UPDATE SET kinds = EXCLUDED.kinds
     WHERE k.kinds IS DISTINCT FROM EXCLUDED.kinds;
  END IF;
  IF FOUND THEN
    INSERT INTO audit.course_origin_kinds_event (institution_id, course_id, kinds, actor_id)
    VALUES (v_actor.institution_id, p_course_id, v_kinds, v_actor.user_id);
  END IF;
  RETURN QUERY SELECT v_kinds;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;
REVOKE ALL ON FUNCTION app.course_origin_kinds_put(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.course_origin_kinds_put(uuid, text[]) TO ductus_app;

CREATE FUNCTION app.origin_rules_for_assignment(p_institution_id uuid, p_assignment_id uuid)
RETURNS TABLE (thresholds jsonb, in_force_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
  SELECT CASE WHEN k.course_id IS NULL THEN f.thresholds
              ELSE (SELECT coalesce(jsonb_agg(r.rule ORDER BY r.n), '[]'::jsonb)
                      FROM jsonb_array_elements(f.thresholds) WITH ORDINALITY AS r(rule, n)
                     WHERE r.rule ->> 'kind' = ANY (k.kinds)) END,
         greatest(f.in_force_since,
                  (SELECT max(e.occurred_at) FROM audit.course_origin_kinds_event e
                    WHERE e.institution_id = p_institution_id AND e.course_id = a.course_id))
    FROM app.origin_rules_in_force(p_institution_id) f
    LEFT JOIN institution.assignment a ON a.id = p_assignment_id
    LEFT JOIN institution.course_origin_kinds k ON k.institution_id = p_institution_id AND k.course_id = a.course_id
$$;
REVOKE ALL ON FUNCTION app.origin_rules_for_assignment(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_rules_for_assignment(uuid, uuid) TO ductus_evidence;

DO $$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.work_origin_comparison(text)', 'app.origin_rules_in_force(v_institution)',
     'app.origin_rules_for_assignment(v_institution, v_access.assignment_id)'),
    ('app.institution_exit_sources()', '    (''audit.origin_threshold_event'', 26, ''{}''::text[]),' || E'\n',
     '    (''audit.origin_threshold_event'', 26, ''{}''::text[]),' || E'\n'
     || '    (''audit.course_origin_kinds_event'', 26, ''{}''::text[]),' || E'\n'),
    ('app.institution_exit_sources()', '    (''institution.origin_threshold'', 10, ''{}''::text[]),' || E'\n',
     '    (''institution.origin_threshold'', 10, ''{}''::text[]),' || E'\n'
     || '    (''institution.course_origin_kinds'', 10, ''{}''::text[]),' || E'\n')
  ) AS t (signature, old, new)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'R-122: % does not contain the expected text once: %', v.signature, v.old;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION evidence.bind_origin_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  INSERT INTO evidence.submission_request_origin_rules (request_id, institution_id, principal_id, thresholds, in_force_since)
  SELECT NEW.id, NEW.institution_id, NEW.principal_id, f.thresholds, f.in_force_since
    FROM app.origin_rules_for_assignment(NEW.institution_id, NEW.assignment_id) f;
  RETURN NULL;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION evidence.bind_origin_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  INSERT INTO evidence.submission_request_origin_rules (request_id, institution_id, principal_id, thresholds, in_force_since)
  SELECT NEW.id, NEW.institution_id, NEW.principal_id, f.thresholds, f.in_force_since
    FROM app.origin_rules_in_force(NEW.institution_id) f;
  RETURN NULL;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.work_origin_comparison(text)'::regprocedure),
    'app.origin_rules_for_assignment(v_institution, v_access.assignment_id)', 'app.origin_rules_in_force(v_institution)');
  EXECUTE pg_catalog.replace(pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''audit.course_origin_kinds_event'', 26, ''{}''::text[]),' || E'\n', ''),
    '    (''institution.course_origin_kinds'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.origin_rules_for_assignment(uuid, uuid);
DROP FUNCTION app.course_origin_kinds_put(uuid, text[]);
DROP FUNCTION app.course_origin_kinds_read(uuid);
DROP TABLE audit.course_origin_kinds_event;
DROP TABLE institution.course_origin_kinds;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;
