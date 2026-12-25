-- IP-7 (Ductus#2101): saves into the shared documents of an assignment's teams
-- do not wait for each other. A save takes the lock of the teams of the
-- assignment (institution.work_team_lock) in shared mode; everything that
-- changes who may write or closes the writing (a team, its members, the
-- setting, the start of the document, a submission and its withdrawal) keeps
-- the exclusive mode, so it still waits for every open save and every later
-- save waits for it.
--   * The order stays as in 20261223380000: the team lock before the package,
--     the assignment row and the document. Two saves into one document still
--     meet at its package row, so the chain has one order.
--   * A transaction that holds the shared lock never asks for the exclusive
--     one: two of them would wait for each other.
--   * PostgreSQL queues a new shared request behind an exclusive one that
--     already waits, so writing never keeps a change of a team waiting.
--   * Both functions read the team again in a new statement after the lock, as
--     before: a save that waited for a change of the members sees it.
--   * The read before a save no longer keeps other saves of its team out, so it
--     takes the document, the package and the receipt in one statement, after
--     every wait: all of them before another member's save, or all after it.
-- Nothing else in the two functions changes.

-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- The key of institution.work_team_lock, in shared mode.
CREATE FUNCTION institution.work_team_lock_shared(p_assignment_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('work_team:' || p_assignment_id, 0))
$$;

-- For a save into a team's document only (app.lock_team_document is the exclusive one).
CREATE FUNCTION app.lock_team_document_shared(p_assignment_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT institution.work_team_lock_shared(p_assignment_id)
$$;

REVOKE ALL ON FUNCTION institution.work_team_lock_shared(uuid), app.lock_team_document_shared(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_team_document_shared(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  v_commit regprocedure := 'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)';
  v_context regprocedure := 'app.evidence_commit_context(text,text)';
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      (v_commit, $old$    PERFORM app.lock_team_document(v_team.assignment_id);
$old$, $new$    PERFORM app.lock_team_document_shared(v_team.assignment_id);
$new$),
      (v_context, $old$    PERFORM app.lock_team_document(v_team.assignment_id);
$old$, $new$    PERFORM app.lock_team_document_shared(v_team.assignment_id);
$new$),
      (v_context, $old$  v_known := EXISTS (
    SELECT 1 FROM evidence.receipt r
     WHERE r.evidence_package_id = v_package.id AND r.institution_id = v_package.institution_id
       AND r.principal_id = v_actor.user_id AND r.client_request_id = p_client_transaction_id
  );
$old$, $new$  -- One statement, so one snapshot: another member may save while this one reads.
  SELECT d.current_revision, d.current_content_hash,
         k.accepts_evidence, k.head_segment_hash, k.last_sequence_to,
         EXISTS (
           SELECT 1 FROM evidence.receipt r
            WHERE r.evidence_package_id = k.id AND r.institution_id = k.institution_id
              AND r.principal_id = k.principal_id AND r.client_request_id = p_client_transaction_id)
    INTO v_document.current_revision, v_document.current_content_hash,
         v_package.accepts_evidence, v_package.head_segment_hash, v_package.last_sequence_to, v_known
    FROM evidence.package k
    JOIN evidence.document d
      ON d.id = k.document_id AND d.institution_id = k.institution_id AND d.principal_id = k.principal_id
   WHERE k.id = v_package.id AND k.institution_id = v_package.institution_id AND k.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;
$new$)
    ) AS c (function, before, after)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_change.function);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.before, ''))
       <> pg_catalog.length(v_change.before) THEN
      RAISE EXCEPTION 'IP-7: % does not contain the expected text once: %', v_change.function, v_change.before;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_change.before, v_change.after);
  END LOOP;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  v_commit regprocedure := 'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)';
  v_context regprocedure := 'app.evidence_commit_context(text,text)';
  v_change record;
  v_def text;
BEGIN
  FOR v_change IN
    SELECT * FROM (VALUES
      (v_commit, $old$    PERFORM app.lock_team_document_shared(v_team.assignment_id);
$old$, $new$    PERFORM app.lock_team_document(v_team.assignment_id);
$new$),
      (v_context, $old$    PERFORM app.lock_team_document_shared(v_team.assignment_id);
$old$, $new$    PERFORM app.lock_team_document(v_team.assignment_id);
$new$),
      (v_context, $old$  -- One statement, so one snapshot: another member may save while this one reads.
  SELECT d.current_revision, d.current_content_hash,
         k.accepts_evidence, k.head_segment_hash, k.last_sequence_to,
         EXISTS (
           SELECT 1 FROM evidence.receipt r
            WHERE r.evidence_package_id = k.id AND r.institution_id = k.institution_id
              AND r.principal_id = k.principal_id AND r.client_request_id = p_client_transaction_id)
    INTO v_document.current_revision, v_document.current_content_hash,
         v_package.accepts_evidence, v_package.head_segment_hash, v_package.last_sequence_to, v_known
    FROM evidence.package k
    JOIN evidence.document d
      ON d.id = k.document_id AND d.institution_id = k.institution_id AND d.principal_id = k.principal_id
   WHERE k.id = v_package.id AND k.institution_id = v_package.institution_id AND k.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;
$old$, $new$  v_known := EXISTS (
    SELECT 1 FROM evidence.receipt r
     WHERE r.evidence_package_id = v_package.id AND r.institution_id = v_package.institution_id
       AND r.principal_id = v_actor.user_id AND r.client_request_id = p_client_transaction_id
  );
$new$)
    ) AS c (function, before, after)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_change.function);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_change.before, ''))
       <> pg_catalog.length(v_change.before) THEN
      RAISE EXCEPTION 'IP-7: % does not contain the expected text once: %', v_change.function, v_change.before;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_change.before, v_change.after);
  END LOOP;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.lock_team_document_shared(uuid);
DROP FUNCTION institution.work_team_lock_shared(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
