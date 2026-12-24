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
-- Only the lock line of the two functions changes.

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
  v_function regprocedure;
  v_def text;
  v_line text := '    PERFORM app.lock_team_document(v_team.assignment_id);' || E'\n';
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)'::regprocedure,
    'app.evidence_commit_context(text,text)'::regprocedure
  ] LOOP
    v_def := pg_catalog.pg_get_functiondef(v_function);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
      RAISE EXCEPTION 'IP-7: % does not contain the expected line once: %', v_function, v_line;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_line, '    PERFORM app.lock_team_document_shared(v_team.assignment_id);' || E'\n');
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
  v_function regprocedure;
  v_def text;
  v_line text := '    PERFORM app.lock_team_document_shared(v_team.assignment_id);' || E'\n';
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)'::regprocedure,
    'app.evidence_commit_context(text,text)'::regprocedure
  ] LOOP
    v_def := pg_catalog.pg_get_functiondef(v_function);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
      RAISE EXCEPTION 'IP-7: % does not contain the expected line once: %', v_function, v_line;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_line, '    PERFORM app.lock_team_document(v_team.assignment_id);' || E'\n');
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
