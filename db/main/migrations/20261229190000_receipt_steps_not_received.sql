-- OS-2 (2): the submission receipt states what the client stated. A record in
-- which a segment up to the submitted revision carries the client's statement
-- that earlier steps were not received (evidence.steps_not_received,
-- 20261229130000) gets a receipt whose evidenceRecord is with_gaps; every
-- other record gets continuous, in the same bytes as before.
--
--   * app.prepare_submission_receipt reads the marks of the very segments the
--     submission was reconstructed from (app.read_submission_record), through
--     app.replay_steps_not_received_marks (20261229160000).
--   * A frozen attempt and a bound receipt are append only and stay as they
--     are; only a receipt prepared from here on is read from the marks.
--   * app.read_replay_steps_not_received and
--     app.read_process_summary_steps_not_received compare the head of the
--     record with its last segment, as app.read_process_summary_source does,
--     and answer no rows when the two differ.
--
-- The server has to accept both values (OS-2, the change before this one)
-- before this migration runs. No table, right or signature changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$  v_payload text;
$p$,
     $p$  v_payload text;
  v_evidence_record text;
$p$),
    (2, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$  -- Flat, fixed ASCII keys$p$,
     $p$  -- OS-2: the client's statement on any segment of the submitted record.
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.replay_steps_not_received_marks(v_record.document_id, ARRAY(
             SELECT e.segment ->> 'segmentHash' FROM pg_catalog.jsonb_array_elements(v_record.segments) AS e (segment))))
         THEN 'with_gaps' ELSE 'continuous' END
    INTO v_evidence_record;
  -- Flat, fixed ASCII keys$p$),
    (3, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$"evidenceRecord":"continuous",$p$,
     $p$"evidenceRecord":%s,$p$),
    (4, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$pg_catalog.to_json(v_record.evidence_package_id)::text,$p$,
     $p$pg_catalog.to_json(v_record.evidence_package_id)::text,pg_catalog.to_json(v_evidence_record)::text,$p$)
  ) AS t (step, fn, old, new) ORDER BY t.step LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'OS-2: the expected text of step % is not there once in %', v.step, v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'app.read_replay_steps_not_received(text)',
     $p$  v_hashes text[];
$p$,
     $p$  v_hashes text[];
  v_head text;
$p$),
    (2, 'app.read_replay_steps_not_received(text)',
     $p$SELECT r.segment_hashes FROM$p$,
     $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$),
    (3, 'app.read_replay_steps_not_received(text)',
     $p$    v_hashes := v_record.segment_hashes;
$p$,
     $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$),
    (4, 'app.read_replay_steps_not_received(text)',
     $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$,
     $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$),
    (5, 'app.read_process_summary_steps_not_received(text,text)',
     $p$  v_hashes text[];
$p$,
     $p$  v_hashes text[];
  v_head text;
$p$),
    (6, 'app.read_process_summary_steps_not_received(text,text)',
     $p$SELECT r.segment_hashes FROM$p$,
     $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$),
    (7, 'app.read_process_summary_steps_not_received(text,text)',
     $p$    v_hashes := v_record.segment_hashes;
$p$,
     $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$),
    (8, 'app.read_process_summary_steps_not_received(text,text)',
     $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$,
     $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$)
  ) AS t (step, fn, old, new) ORDER BY t.step LOOP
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
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_evidence;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$pg_catalog.to_json(v_record.evidence_package_id)::text,pg_catalog.to_json(v_evidence_record)::text,$p$,
     $p$pg_catalog.to_json(v_record.evidence_package_id)::text,$p$),
    (2, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$"evidenceRecord":%s,$p$,
     $p$"evidenceRecord":"continuous",$p$),
    (3, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$  -- OS-2: the client's statement on any segment of the submitted record.
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.replay_steps_not_received_marks(v_record.document_id, ARRAY(
             SELECT e.segment ->> 'segmentHash' FROM pg_catalog.jsonb_array_elements(v_record.segments) AS e (segment))))
         THEN 'with_gaps' ELSE 'continuous' END
    INTO v_evidence_record;
  -- Flat, fixed ASCII keys$p$,
     $p$  -- Flat, fixed ASCII keys$p$),
    (4, 'app.prepare_submission_receipt(uuid,text,text)',
     $p$  v_payload text;
  v_evidence_record text;
$p$,
     $p$  v_payload text;
$p$)
  ) AS t (step, fn, old, new) ORDER BY t.step LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')) <> pg_catalog.length(v.old) THEN
      RAISE EXCEPTION 'OS-2: the expected text of step % is not there once in %', v.step, v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
-- Each expected text must be there exactly once; the rest of each function
-- stays as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (1, 'app.read_process_summary_steps_not_received(text,text)',
     $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$,
     $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$),
    (2, 'app.read_process_summary_steps_not_received(text,text)',
     $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$,
     $p$    v_hashes := v_record.segment_hashes;
$p$),
    (3, 'app.read_process_summary_steps_not_received(text,text)',
     $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$,
     $p$SELECT r.segment_hashes FROM$p$),
    (4, 'app.read_process_summary_steps_not_received(text,text)',
     $p$  v_hashes text[];
  v_head text;
$p$,
     $p$  v_hashes text[];
$p$),
    (5, 'app.read_replay_steps_not_received(text)',
     $p$IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN$p$,
     $p$IF v_packages <> 1 OR v_hashes IS NULL THEN$p$),
    (6, 'app.read_replay_steps_not_received(text)',
     $p$    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
$p$,
     $p$    v_hashes := v_record.segment_hashes;
$p$),
    (7, 'app.read_replay_steps_not_received(text)',
     $p$SELECT r.head_segment_hash, r.segment_hashes FROM$p$,
     $p$SELECT r.segment_hashes FROM$p$),
    (8, 'app.read_replay_steps_not_received(text)',
     $p$  v_hashes text[];
  v_head text;
$p$,
     $p$  v_hashes text[];
$p$)
  ) AS t (step, fn, old, new) ORDER BY t.step LOOP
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
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
