-- IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): app.team_document_changes_page
-- compares the head of the record with the change of the head's revision
-- (20261229230000) for every answer that names the head, 'ahead' included. No
-- table, right, signature or answer's shape changes, and the route's contract
-- stays as it is.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
-- The expected text must be there exactly once; the rest of the function stays
-- as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v_old constant text := $p$  IF v_head > 0 AND p_from_revision <= v_head THEN
    IF v_head >= v_first_shared THEN
$p$;
  v_new constant text := $p$  IF v_head > 0 THEN
    IF v_head >= v_first_shared THEN
$p$;
  v_def constant text := pg_catalog.pg_get_functiondef('app.team_document_changes_page(text,uuid,bigint,integer)'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old, '')) <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'IP-6: the expected text is not there once in app.team_document_changes_page';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_old, v_new);
END
$do$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
-- Only while this runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
-- The expected text must be there exactly once; the rest of the function stays
-- as it stands, its owner, rights and settings included.
DO $do$
DECLARE
  v_old constant text := $p$  IF v_head > 0 THEN
    IF v_head >= v_first_shared THEN
$p$;
  v_new constant text := $p$  IF v_head > 0 AND p_from_revision <= v_head THEN
    IF v_head >= v_first_shared THEN
$p$;
  v_def constant text := pg_catalog.pg_get_functiondef('app.team_document_changes_page(text,uuid,bigint,integer)'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old, '')) <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'IP-6: the expected text is not there once in app.team_document_changes_page';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_old, v_new);
END
$do$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
