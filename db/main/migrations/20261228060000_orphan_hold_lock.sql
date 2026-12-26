-- R-152: serialize a hold on a work, student or assignment with the sweep
-- of orphan work data (20261226270000). The first side holds its lock until
-- commit. A waiting sweep reads the holds in a separate statement afterwards
-- and needs a fresh snapshot. A waiting insert takes effect after the sweep.
-- One exclusive lock per institution, in the sweep's existing UUID order.
-- Independent holds share the lock. A hash collision only adds a wait.

-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.lock_hold_against_orphan_sweep() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('orphan-hold:' || NEW.institution_id::text, 0));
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
