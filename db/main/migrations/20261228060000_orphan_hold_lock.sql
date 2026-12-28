-- R-152: serialize a hold on a work, student or assignment with the sweep
-- of orphan work data (20261226270000). The first side holds its lock until
-- commit. A waiting sweep reads the holds in a separate statement afterwards
-- and needs a fresh snapshot. An insert must not wait behind a sweep after
-- checking the administrator's role. Refuse it as unavailable, without a
-- hold or a request key. A retry in a new transaction checks the actor anew
-- and uses that transaction's now() for placed_at.
-- The sweep keeps each visited institution locked until commit, even while
-- processing the next one. Independent holds share a lock. A hash collision
-- can add a wait for a sweep or require retrying an insert.

-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.lock_hold_against_orphan_sweep() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('orphan-hold:' || NEW.institution_id::text, 0)) THEN
    RAISE EXCEPTION 'orphan sweep in progress' USING ERRCODE = '55P03';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.lock_hold_against_orphan_sweep() FROM PUBLIC;

CREATE TRIGGER legal_hold_before_orphan_sweep BEFORE INSERT ON evidence.legal_hold
  FOR EACH ROW EXECUTE FUNCTION evidence.lock_hold_against_orphan_sweep();

SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('collaboration.purge_orphan_work_data()'::regprocedure);
  v_change record;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      ($old$  v_rows bigint := 0;
BEGIN
  FOR w IN$old$, $new$  v_rows bigint := 0;
  v_locked_institution uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  FOR w IN$new$),
      ($old$     ORDER BY k.institution_id, k.document_id
  LOOP$old$, $new$     ORDER BY k.institution_id, k.document_id
  LOOP
    IF v_locked_institution IS DISTINCT FROM w.institution_id THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('orphan-hold:' || w.institution_id::text, 0));
      v_locked_institution := w.institution_id;
    END IF;$new$)
    ) AS edits (before, after)
  LOOP
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.before, ''))
       <> pg_catalog.length(v_change.before) THEN
      RAISE EXCEPTION 'R-152: unexpected orphan sweep definition';
    END IF;
    v_def := pg_catalog.replace(v_def, v_change.before, v_change.after);
  END LOOP;
  EXECUTE v_def;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only. Restore the exact previous sweep before removing the insert lock.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('collaboration.purge_orphan_work_data()'::regprocedure);
  v_change record;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      ($old$  v_rows bigint := 0;
  v_locked_institution uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  FOR w IN$old$, $new$  v_rows bigint := 0;
BEGIN
  FOR w IN$new$),
      ($old$     ORDER BY k.institution_id, k.document_id
  LOOP
    IF v_locked_institution IS DISTINCT FROM w.institution_id THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('orphan-hold:' || w.institution_id::text, 0));
      v_locked_institution := w.institution_id;
    END IF;$old$, $new$     ORDER BY k.institution_id, k.document_id
  LOOP$new$)
    ) AS edits (before, after)
  LOOP
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.before, ''))
       <> pg_catalog.length(v_change.before) THEN
      RAISE EXCEPTION 'R-152: unexpected orphan sweep definition';
    END IF;
    v_def := pg_catalog.replace(v_def, v_change.before, v_change.after);
  END LOOP;
  EXECUTE v_def;
END
$$;

SET LOCAL ROLE ductus_evidence;
DROP TRIGGER legal_hold_before_orphan_sweep ON evidence.legal_hold;
DROP FUNCTION evidence.lock_hold_against_orphan_sweep();

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
