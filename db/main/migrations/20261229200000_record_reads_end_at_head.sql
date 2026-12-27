-- OS-2 (3): the reads that accompany the replay and the process summary answer
-- only a record that ends at its head. Each of the five compares the head of
-- the record (app.process_summary_record) with its last segment, as
-- app.read_process_summary_source does, and answers no rows when the two
-- differ:
--
--   * app.read_replay_restores, app.read_replay_resolutions,
--     app.read_replay_suggestions, app.read_replay_sessions (and through it
--     app.read_replay_sessions_with_arrivals);
--   * app.read_process_summary_restores.
--
-- A record that ends at its head gets the same rows in the same order. No
-- table, right, owner, setting or signature changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT f.fn, t.step, t.old, t.new
    FROM (VALUES
      ('app.read_replay_restores(text)'),
      ('app.read_replay_resolutions(text)'),
      ('app.read_replay_suggestions(text)'),
      ('app.read_replay_sessions(text)'),
      ('app.read_process_summary_restores(text)')
    ) AS f (fn)
    CROSS JOIN (VALUES
      (1, $p$  v_hashes text[];
$p$,
       $p$  v_hashes text[];
  v_head text;
$p$),
      (2, $p$SELECT r.segment_hashes FROM$p$,
       $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$),
      (3, $p$    v_hashes := v_record.segment_hashes;
$p$,
       $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$),
      (4, $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$,
       $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$)
    ) AS t (step, old, new)
   ORDER BY f.fn, t.step
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'OS-2: the expected text of step % is not there once in %', v.step, v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT f.fn, t.step, t.old, t.new
    FROM (VALUES
      ('app.read_replay_restores(text)'),
      ('app.read_replay_resolutions(text)'),
      ('app.read_replay_suggestions(text)'),
      ('app.read_replay_sessions(text)'),
      ('app.read_process_summary_restores(text)')
    ) AS f (fn)
    CROSS JOIN (VALUES
      (1, $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$,
       $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$),
      (2, $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$,
       $p$    v_hashes := v_record.segment_hashes;
$p$),
      (3, $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$,
       $p$SELECT r.segment_hashes FROM$p$),
      (4, $p$  v_hashes text[];
  v_head text;
$p$,
       $p$  v_hashes text[];
$p$)
    ) AS t (step, old, new)
   ORDER BY f.fn, t.step
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'OS-2: the expected text of step % is not there once in %', v.step, v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
