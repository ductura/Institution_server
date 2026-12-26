-- EF-183. As in 20261227496000, with the current assignment notice required
-- before saving a burst from an open work. Neither profile enables recording
-- by itself. Existing keys still recover their first result without writing
-- a burst, including a false result while the new notice was outstanding.

-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.input_rhythm_record(p_document_id text, p_gaps_ms integer[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF p_gaps_ms IS NULL OR array_ndims(p_gaps_ms) IS DISTINCT FROM 1 OR cardinality(p_gaps_ms) < 1
     OR cardinality(p_gaps_ms) > 5000 OR EXISTS (
       SELECT 1 FROM unnest(p_gaps_ms) g WHERE g IS NULL OR g < 0 OR g > 3600000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  -- institution.admin_switch_rhythm_unit waits for this burst, or this burst for it; the state is
  -- read in the next statement, after the lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('input_rhythm_unit:' || v_institution::text, 0));
  -- Publishing a new version takes FOR UPDATE. Keep its number stable
  -- through this write and check the actor's acknowledgment after any wait.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = v_access.assignment_id AND a.institution_id = v_institution
   FOR SHARE;
  IF NOT FOUND OR NOT institution.has_acknowledged_current(v_access.assignment_id)
     OR NOT app.input_rhythm_on(v_access.assignment_id) THEN
    RETURN false;
  END IF;
  RETURN app.input_rhythm_add(v_access.assignment_id, v_access.student_id, p_gaps_ms);
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only. Restore the exact previous function and keep its grants.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.input_rhythm_record(p_document_id text, p_gaps_ms integer[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF p_gaps_ms IS NULL OR array_ndims(p_gaps_ms) IS DISTINCT FROM 1 OR cardinality(p_gaps_ms) < 1
     OR cardinality(p_gaps_ms) > 5000 OR EXISTS (
       SELECT 1 FROM unnest(p_gaps_ms) g WHERE g IS NULL OR g < 0 OR g > 3600000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  -- institution.admin_switch_rhythm_unit waits for this burst, or this burst for it; the state is
  -- read in the next statement, after the lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('input_rhythm_unit:' || v_institution::text, 0));
  IF NOT app.input_rhythm_on(v_access.assignment_id) THEN
    RETURN false;
  END IF;
  RETURN app.input_rhythm_add(v_access.assignment_id, v_access.student_id, p_gaps_ms);
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
