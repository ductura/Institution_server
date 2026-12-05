-- EVID-ULOGE-BAZE: the evidence owner stays apart from the roles the
-- processes log in as, and a nightly check says so, together with the chain
-- of every evidence package.
--
-- What holds already (20261003210000_roles.sql): the evidence tables and
-- their functions belong to ductus_evidence, a NOLOGIN role; the web, worker,
-- retention and login-callback logins are members of their own group role
-- only, with SET off. Only the owner (or a superuser) can switch a trigger of
-- an evidence table off, and only a superuser, or a role granted SET on the
-- parameter (PostgreSQL 15 and later), can set session_replication_role =
-- replica, in which the ORIGIN triggers do not fire. The triggers stay ORIGIN:
-- the integration tests clean their committed fixtures up in replica mode as
-- the superuser. This migration adds two things:
--
-- 1. evidence.owner_separation_problems(): what is wrong with that separation
--    now, read from the catalogue: an evidence relation not owned by
--    ductus_evidence, a trigger on one that does not fire for the processes
--    (DISABLED or REPLICA), is gone or was made again otherwise than the
--    migrations made it, a role that acts as a
--    process (a group role, or one that holds it with INHERIT or SET) and is
--    a member of an owner role, owns the database, is a superuser or bypasses
--    RLS, a process role (a group role or a login through one) with TRIGGER or
--    TRUNCATE on an evidence table, or one that may set
--    session_replication_role. The subject is a catalogue
--    name, never a row.
-- 2. evidence.segment_chain_problems(): every break of the chain of segments
--    and receipts the acceptance functions build (sequence from 1 without a
--    gap, one receipt per segment with the segment's hash, each receipt
--    naming the one before, the package head on the last), counted per kind.
--    No id, person or content leaves the function.
--
-- app.worker_record_chain_check(slot) runs both for one nightly slot of the
-- worker's schedule, keeps the counts in evidence.chain_check (append-only,
-- one row per slot, so a second run of a slot answers what the first found)
-- and returns the number of problems. Only ductus_worker may call it; the job
-- that calls it raises the alarm. A rewrite of a whole tail together with the
-- head is not caught inside the database; that takes the outside anchor
-- (EVID-DNEVNI-ZIG, EVID-JAVNO-SIDRO).
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.owner_separation_problems() RETURNS TABLE (problem text, subject text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH RECURSIVE process_group(rolname) AS (
    VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention'), ('ductus_auth')
  ), owner_role(oid) AS (
    SELECT r.oid FROM pg_catalog.pg_roles r
     WHERE r.rolname IN ('ductus_evidence', 'ductus_identity', 'ductus_migrator')
    UNION
    SELECT n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname = 'evidence'
    UNION
    SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()
  ), process_member(oid) AS (
    -- A role acts as a process when it is a group role or holds one through
    -- a chain of memberships with INHERIT or SET; an ADMIN-only membership
    -- (the migrator's) gives neither. Read from pg_auth_members, because
    -- pg_has_role answers true for a superuser on every role.
    SELECT r.oid FROM pg_catalog.pg_roles r JOIN process_group g ON g.rolname = r.rolname
    UNION
    SELECT m.member FROM pg_catalog.pg_auth_members m
      JOIN process_member p ON p.oid = m.roleid
     WHERE m.inherit_option OR m.set_option
  ), process_role AS (
    SELECT r.oid, r.rolname, r.rolsuper, r.rolbypassrls
      FROM pg_catalog.pg_roles r JOIN process_member p ON p.oid = r.oid
  ), evidence_relation AS (
    SELECT c.oid, c.relname, c.relowner, c.relkind
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'evidence' AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
  ), expected_trigger(relname, tgname, function, tgtype) AS (
    -- Every trigger of the evidence schema as the migrations up to this one
    -- made it: table, name, function and type (timing, row or statement,
    -- events). A trigger that is gone, or was made again otherwise, is a
    -- problem; a migration that changes one changes this list with it.
    VALUES
      ('assistant_match_attachment', 'assistant_match_attachment_guard', 'evidence.assistant_match_append_only', 27),
      ('assistant_match_attachment', 'assistant_match_attachment_no_truncate', 'evidence.assistant_match_append_only', 34),
      ('assistant_match_explanation', 'assistant_match_explanation_guard', 'evidence.assistant_match_append_only', 27),
      ('assistant_match_explanation', 'assistant_match_explanation_no_truncate', 'evidence.assistant_match_append_only', 34),
      ('assistant_match_finding', 'assistant_match_finding_guard', 'evidence.assistant_match_append_only', 27),
      ('assistant_match_finding', 'assistant_match_finding_no_truncate', 'evidence.assistant_match_append_only', 34),
      ('chain_check', 'chain_check_append_only', 'evidence.reject_append_only_change', 27),
      ('chain_check', 'chain_check_no_truncate', 'evidence.reject_append_only_change', 34),
      ('document_checkpoint', 'evidence_checkpoint_immutable', 'evidence.reject_append_only_change', 19),
      ('document_checkpoint', 'evidence_checkpoint_no_truncate', 'evidence.reject_append_only_change', 34),
      ('document_checkpoint', 'evidence_checkpoint_same_version', 'evidence.keep_document_schema_version', 7),
      ('document_checkpoint', 'evidence_checkpoint_seal', 'evidence.seal_document_checkpoint', 7),
      ('document_revision', 'evidence_revision_immutable', 'evidence.reject_append_only_change', 27),
      ('document_revision', 'evidence_revision_no_truncate', 'evidence.reject_append_only_change', 34),
      ('docx_v4_import_revision_link', 'docx_v4_import_link_append_only', 'evidence.reject_append_only_change', 26),
      ('docx_v4_import_revision_link', 'docx_v4_import_link_no_truncate', 'evidence.reject_append_only_change', 34),
      ('erasure', 'erasure_append_only', 'evidence.reject_append_only_change', 26),
      ('erasure', 'erasure_no_truncate', 'evidence.reject_append_only_change', 34),
      ('event_dispute', 'event_dispute_append_only', 'evidence.reject_append_only_change', 27),
      ('event_dispute', 'event_dispute_no_truncate', 'evidence.reject_append_only_change', 34),
      ('legal_hold', 'legal_hold_no_delete', 'evidence.reject_append_only_change', 10),
      ('legal_hold', 'legal_hold_no_truncate', 'evidence.reject_append_only_change', 34),
      ('legal_hold', 'legal_hold_release_only', 'evidence.legal_hold_release_only', 19),
      ('origin_change', 'origin_change_guard', 'evidence.origin_change_guard', 27),
      ('origin_change', 'origin_change_no_truncate', 'evidence.origin_change_guard', 34),
      ('origin_segment', 'origin_segment_guard', 'evidence.origin_segment_guard', 27),
      ('origin_segment', 'origin_segment_no_truncate', 'evidence.origin_segment_guard', 34),
      ('package', 'evidence_package_stays_closed', 'evidence.keep_submitted_package_closed', 23),
      ('receipt', 'evidence_receipt_immutable', 'evidence.guard_receipt_transition', 27),
      ('receipt', 'evidence_receipt_no_truncate', 'evidence.reject_append_only_change', 34),
      ('reconstruction_checkpoint', 'reconstruction_checkpoint_immutable', 'evidence.reject_append_only_change', 27),
      ('reconstruction_checkpoint', 'reconstruction_checkpoint_no_truncate', 'evidence.reject_append_only_change', 34),
      ('reconstruction_checkpoint', 'reconstruction_checkpoint_seal', 'evidence.seal_reconstruction_checkpoint', 7),
      ('revision_point', 'revision_point_immutable', 'evidence.reject_append_only_change', 27),
      ('revision_point', 'revision_point_no_truncate', 'evidence.reject_append_only_change', 34),
      ('revision_resolution', 'revision_resolution_append_only', 'evidence.reject_append_only_change', 27),
      ('revision_resolution', 'revision_resolution_no_truncate', 'evidence.reject_append_only_change', 34),
      ('revision_restore', 'revision_restore_immutable', 'evidence.reject_append_only_change', 27),
      ('revision_restore', 'revision_restore_no_truncate', 'evidence.reject_append_only_change', 34),
      ('segment', 'evidence_segment_immutable', 'evidence.reject_append_only_change', 27),
      ('segment', 'evidence_segment_no_truncate', 'evidence.reject_append_only_change', 34),
      ('segment_ai_transfer', 'segment_ai_transfer_append_only', 'evidence.reject_append_only_change', 27),
      ('segment_ai_transfer', 'segment_ai_transfer_no_truncate', 'evidence.reject_append_only_change', 34),
      ('signing_key', 'evidence_signing_key_immutable', 'evidence.guard_signing_key_change', 27),
      ('signing_key', 'evidence_signing_key_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission', 'evidence_submission_closes_package', 'evidence.close_submitted_packages', 5),
      ('submission', 'evidence_submission_immutable', 'evidence.reject_append_only_change', 27),
      ('submission', 'evidence_submission_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission', 'evidence_submission_sets_rhythm_due', 'evidence.input_rhythm_due_on_submission', 5),
      ('submission', 'require_pinned_declaration', 'declaration.require_pinned_submission', 7),
      ('submission_confirmation_code', 'submission_confirmation_code_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_confirmation_code', 'submission_confirmation_code_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_note', 'submission_note_append_only', 'evidence.reject_append_only_change', 27),
      ('submission_note', 'submission_note_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt', 'submission_receipt_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_receipt', 'submission_receipt_issue_confirmation_code', 'evidence.issue_confirmation_code', 5),
      ('submission_receipt', 'submission_receipt_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt', 'submission_receipt_notify', 'app.notify_bound_receipt', 5),
      ('submission_receipt_issuance', 'submission_receipt_issuance_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_receipt_issuance', 'submission_receipt_issuance_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_reconstruction', 'submission_reconstruction_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_reconstruction', 'submission_reconstruction_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_request', 'evidence_submission_request_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_request', 'evidence_submission_request_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_request', 'pin_declaration', 'declaration.pin_request', 7),
      ('submission_return', 'evidence_submission_return_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_return', 'evidence_submission_return_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_return', 'evidence_submission_return_sets_rhythm_due', 'evidence.input_rhythm_due_on_uncount', 5),
      ('submission_return', 'submission_return_notify', 'app.notify_submission_return', 5),
      ('submission_withdrawal', 'evidence_submission_withdrawal_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_withdrawal', 'evidence_submission_withdrawal_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_withdrawal', 'evidence_submission_withdrawal_sets_rhythm_due', 'evidence.input_rhythm_due_on_uncount', 5),
      ('submission_withdrawal_receipt', 'evidence_submission_withdrawal_receipt_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_withdrawal_receipt', 'evidence_submission_withdrawal_receipt_no_truncate', 'evidence.reject_append_only_change', 34)
  ), present_trigger AS (
    SELECT e.relname::text COLLATE "default" AS relname, g.tgname::text COLLATE "default" AS tgname,
           g.tgenabled,
           (pn.nspname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) p.proname) COLLATE "default"
             AS function,
           g.tgtype::integer AS tgtype
      FROM evidence_relation e
      JOIN pg_catalog.pg_trigger g ON g.tgrelid = e.oid
      JOIN pg_catalog.pg_proc p ON p.oid = g.tgfoid
      JOIN pg_catalog.pg_namespace pn ON pn.oid = p.pronamespace
     WHERE NOT g.tgisinternal
  )
  SELECT x.problem COLLATE "default", x.subject COLLATE "default" FROM (
    SELECT 'owner'::text AS problem, e.relname::text AS subject
      FROM evidence_relation e
     WHERE e.relowner <> 'ductus_evidence'::regrole
    UNION ALL
    -- Only ORIGIN ('O') and ALWAYS ('A') fire in the sessions of the
    -- processes; DISABLED ('D') and REPLICA ('R') do not.
    SELECT 'trigger_disabled', t.relname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) t.tgname
      FROM present_trigger t
     WHERE t.tgenabled NOT IN ('O', 'A')
    UNION ALL
    SELECT 'trigger_missing', x.relname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) x.tgname
      FROM expected_trigger x
     WHERE NOT EXISTS (
       SELECT 1 FROM present_trigger t WHERE t.relname = x.relname AND t.tgname = x.tgname
     )
    UNION ALL
    SELECT 'trigger_changed', x.relname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) x.tgname
      FROM expected_trigger x
      JOIN present_trigger t ON t.relname = x.relname AND t.tgname = x.tgname
     WHERE t.function <> x.function OR t.tgtype <> x.tgtype
    UNION ALL
    SELECT 'process_reaches_owner', p.rolname::text
      FROM process_role p
     WHERE p.rolsuper OR p.rolbypassrls
        OR EXISTS (
          SELECT 1 FROM owner_role o
           WHERE p.oid = o.oid OR pg_catalog.pg_has_role(p.oid, o.oid, 'MEMBER')
        )
    UNION ALL
    -- Every role that acts as a process, the group roles and each login
    -- through them alike: a right granted to a login directly counts. A
    -- superuser holds every right and is reported above already.
    SELECT 'process_table_privilege', p.rolname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) e.relname
      FROM process_role p, evidence_relation e
     WHERE NOT p.rolsuper AND e.relkind IN ('r', 'p')
       AND (pg_catalog.has_table_privilege(p.oid, e.oid, 'TRIGGER')
            OR pg_catalog.has_table_privilege(p.oid, e.oid, 'TRUNCATE'))
    UNION ALL
    SELECT 'process_replication_role', p.rolname::text
      FROM process_role p
     WHERE NOT p.rolsuper
       AND pg_catalog.has_parameter_privilege(p.oid, 'session_replication_role', 'SET')
  ) x
  ORDER BY x.problem, x.subject
$$;

CREATE FUNCTION evidence.segment_chain_problems() RETURNS TABLE (problem text, count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH segment AS (
    SELECT s.id, s.evidence_package_id, s.institution_id, s.sequence_from, s.sequence_to,
           s.segment_hash,
           pg_catalog.lag(s.sequence_to, 1, 0::bigint) OVER w AS before_to,
           pg_catalog.lag(s.id) OVER w AS before_id,
           pg_catalog.row_number() OVER (
             PARTITION BY s.evidence_package_id, s.institution_id ORDER BY s.sequence_from DESC
           ) AS from_end
      FROM evidence.segment s
    WINDOW w AS (PARTITION BY s.evidence_package_id, s.institution_id ORDER BY s.sequence_from)
  ), receipt_of AS (
    SELECT g.id, g.evidence_package_id, g.institution_id,
           pg_catalog.count(r.id) AS receipts,
           pg_catalog.min(r.id::text)::uuid AS receipt_id,
           pg_catalog.bool_and(r.payload_sha256 = g.segment_hash) AS hash_ok
      FROM segment g
      LEFT JOIN evidence.receipt r
        ON r.segment_id = g.id AND r.evidence_package_id = g.evidence_package_id
       AND r.institution_id = g.institution_id
     GROUP BY g.id, g.evidence_package_id, g.institution_id
  ), link AS (
    SELECT g.*, ro.receipts, ro.receipt_id, ro.hash_ok, rb.receipt_id AS before_receipt_id,
           r.previous_receipt_id
      FROM segment g
      JOIN receipt_of ro
        ON ro.id = g.id AND ro.evidence_package_id = g.evidence_package_id
       AND ro.institution_id = g.institution_id
      LEFT JOIN receipt_of rb
        ON rb.id = g.before_id AND rb.evidence_package_id = g.evidence_package_id
       AND rb.institution_id = g.institution_id
      LEFT JOIN evidence.receipt r ON r.id = ro.receipt_id
  ), last AS (
    SELECT l.evidence_package_id, l.institution_id, l.sequence_to, l.segment_hash, l.receipt_id
      FROM link l WHERE l.from_end = 1
  ), found AS (
    SELECT 'sequence_gap'::text AS problem FROM link l
     WHERE l.sequence_from <> l.before_to OPERATOR(pg_catalog.+) 1
    UNION ALL
    SELECT 'receipt_count' FROM link l WHERE l.receipts <> 1
    UNION ALL
    SELECT 'receipt_hash' FROM link l WHERE l.receipts = 1 AND NOT l.hash_ok
    UNION ALL
    SELECT 'receipt_link' FROM link l
     WHERE l.receipts = 1 AND l.previous_receipt_id IS DISTINCT FROM l.before_receipt_id
    UNION ALL
    SELECT 'package_head' FROM evidence.package p
      LEFT JOIN last ON last.evidence_package_id = p.id AND last.institution_id = p.institution_id
     WHERE p.last_sequence_to IS DISTINCT FROM coalesce(last.sequence_to, 0)
        OR p.head_segment_hash IS DISTINCT FROM last.segment_hash
        OR p.head_receipt_id IS DISTINCT FROM last.receipt_id
  )
  SELECT f.problem, pg_catalog.count(*) FROM found f GROUP BY f.problem ORDER BY f.problem
$$;

-- One row per nightly slot: the counts the check found, never a row of
-- evidence. Append-only like the evidence it checks.
CREATE TABLE evidence.chain_check (
  slot timestamptz PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  problem_count bigint NOT NULL CHECK (problem_count >= 0),
  problems jsonb NOT NULL CHECK (jsonb_typeof(problems) = 'array'),
  CHECK (checked_at >= slot)
);
ALTER TABLE evidence.chain_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.chain_check FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_chain_check_owner ON evidence.chain_check
  TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER chain_check_append_only BEFORE UPDATE OR DELETE ON evidence.chain_check
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER chain_check_no_truncate BEFORE TRUNCATE ON evidence.chain_check
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();
REVOKE ALL ON evidence.chain_check FROM PUBLIC;

-- Runs both checks for the slot that starts at p_slot, stores the counts and
-- returns how many problems there are. A slot already checked answers its
-- stored count and checks nothing again. ZD422 for a NULL slot or one that
-- has not started.
CREATE FUNCTION app.worker_record_chain_check(p_slot timestamptz) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_problems jsonb;
  v_count bigint;
BEGIN
  IF p_slot IS NULL OR NOT pg_catalog.isfinite(p_slot) OR p_slot > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT c.problem_count INTO v_count FROM evidence.chain_check c WHERE c.slot = p_slot;
  IF FOUND THEN
    RETURN v_count;
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('check', x.source, 'problem', x.problem, 'count', x.n)
           ORDER BY x.source, x.problem), '[]'::jsonb),
         coalesce(pg_catalog.sum(x.n), 0)::bigint
    INTO v_problems, v_count
    FROM (
      SELECT 'owner_separation'::text AS source, o.problem, pg_catalog.count(*) AS n
        FROM evidence.owner_separation_problems() o GROUP BY o.problem
      UNION ALL
      SELECT 'segment_chain', s.problem, s.count FROM evidence.segment_chain_problems() s
    ) x;

  INSERT INTO evidence.chain_check (slot, problem_count, problems)
  VALUES (p_slot, v_count, v_problems)
  ON CONFLICT (slot) DO NOTHING;
  IF NOT FOUND THEN
    -- A concurrent run of the same slot stored first; its answer stands.
    SELECT c.problem_count INTO v_count FROM evidence.chain_check c WHERE c.slot = p_slot;
  END IF;
  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION evidence.owner_separation_problems() FROM PUBLIC;
REVOKE ALL ON FUNCTION evidence.segment_chain_problems() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_record_chain_check(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_record_chain_check(timestamptz) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- The separation holds when this migration ends, or it does not apply.
DO $$
DECLARE
  v_problem record;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  SELECT o.problem, o.subject INTO v_problem FROM evidence.owner_separation_problems() o LIMIT 1;
  SET LOCAL ROLE ductus_migrator;
  IF FOUND THEN
    RAISE EXCEPTION 'evidence owner separation: % (%)', v_problem.problem, v_problem.subject;
  END IF;
END
$$;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 8).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_record_chain_check(timestamptz);
DROP TABLE evidence.chain_check;
DROP FUNCTION evidence.segment_chain_problems();
DROP FUNCTION evidence.owner_separation_problems();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
