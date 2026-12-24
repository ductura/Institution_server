-- RITAM-ROK-SRV (D-338): the teacher's switches of the rhythm of typing wait for the bursts being
-- recorded in the institution, as the faculty's does (20261227496000), so once a switch-off is
-- confirmed no burst enters, also one already on its way. The same lock before the change in:
--   app.input_rhythm_switch         the assignment
--   app.input_rhythm_course_switch  the course
--   app.input_rhythm_switch_clear   the assignment gives the decision back to the course
-- Nothing else in them changes.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.input_rhythm_switch(uuid,boolean)', '  IF app.input_rhythm_assignment_put('),
    ('app.input_rhythm_course_switch(uuid,boolean)', '  IF app.input_rhythm_course_put('),
    ('app.input_rhythm_switch_clear(uuid)', '  IF app.input_rhythm_assignment_clear(')
  ) AS t (signature, line)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.signature::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.line, '')) <> pg_catalog.length(v.line) THEN
      RAISE EXCEPTION 'RITAM-ROK-SRV: % does not contain the expected line once', v.signature;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.line,
      '  -- Waits for the bursts being recorded; those after it read the new state (20261227496000).' || E'\n'
      || '  PERFORM pg_catalog.pg_advisory_xact_lock(' || E'\n'
      || '    pg_catalog.hashtextextended(''input_rhythm_unit:'' || v_actor.institution_id::text, 0));' || E'\n'
      || v.line);
  END LOOP;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY['app.input_rhythm_switch(uuid,boolean)',
    'app.input_rhythm_course_switch(uuid,boolean)', 'app.input_rhythm_switch_clear(uuid)']
  LOOP
    EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef(v_signature::regprocedure),
      '  -- Waits for the bursts being recorded; those after it read the new state (20261227496000).' || E'\n'
      || '  PERFORM pg_catalog.pg_advisory_xact_lock(' || E'\n'
      || '    pg_catalog.hashtextextended(''input_rhythm_unit:'' || v_actor.institution_id::text, 0));' || E'\n', '');
  END LOOP;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
