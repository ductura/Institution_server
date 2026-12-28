-- IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): app.team_document_changes_page
-- (20261227900000) compares the head of the record with the change of the head's
-- revision for every page, before it answers any. A record in which the two
-- differ is 'unavailable', the outcome the function already has for a record
-- that does not add up. A revision after the head is 'ahead', as before. No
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
  v_old constant text := $p$  IF p_from_revision >= v_head THEN
    RETURN QUERY SELECT CASE WHEN p_from_revision = v_head THEN 'found' ELSE 'ahead' END, v_institution, v_package, v_head, v_head_hash,
                        CASE WHEN p_from_revision = v_head THEN v_head_hash END,
                        NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- One accepted commit is one segment and one revision. From the first shared revision on, each has
  -- its author's row; those before it are the holder's. The rule is that revision and not a time:
  -- the start of the sharing may carry an earlier time than a commit it waited for.
  SELECT pg_catalog.min(a.revision) INTO v_first_shared
    FROM evidence.segment_author a
   WHERE a.document_id = p_document_id AND a.institution_id = v_institution;

$p$;
  v_new constant text := $p$  -- One accepted commit is one segment and one revision. From the first shared revision on, each has
  -- its author's row; those before it are the holder's. The rule is that revision and not a time:
  -- the start of the sharing may carry an earlier time than a commit it waited for.
  SELECT pg_catalog.min(a.revision) INTO v_first_shared
    FROM evidence.segment_author a
   WHERE a.document_id = p_document_id AND a.institution_id = v_institution;

  -- Every page stands on the head it names: the change of the head's revision is found as the one the
  -- device has is, below, and has the head's hash.
  IF v_head > 0 AND p_from_revision <= v_head THEN
    IF v_head >= v_first_shared THEN
      SELECT s.segment_hash INTO v_base_hash
        FROM evidence.segment_author a
        JOIN evidence.segment s ON s.id = a.segment_id AND s.evidence_package_id = a.evidence_package_id
                               AND s.institution_id = a.institution_id
       WHERE a.document_id = p_document_id AND a.institution_id = v_institution AND a.revision = v_head
         AND a.evidence_package_id = v_package;
    ELSE
      SELECT s.segment_hash INTO v_base_hash
        FROM evidence.segment s
       WHERE s.evidence_package_id = v_package AND s.institution_id = v_institution
       ORDER BY s.sequence_from OFFSET v_head - 1 LIMIT 1;
    END IF;
    IF v_base_hash IS DISTINCT FROM v_head_hash THEN
      RETURN QUERY SELECT 'unavailable'::text, v_institution, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
      RETURN;
    END IF;
    v_base_hash := NULL;
  END IF;
  IF p_from_revision >= v_head THEN
    RETURN QUERY SELECT CASE WHEN p_from_revision = v_head THEN 'found' ELSE 'ahead' END, v_institution, v_package, v_head, v_head_hash,
                        CASE WHEN p_from_revision = v_head THEN v_head_hash END,
                        NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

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
  v_old constant text := $p$  -- One accepted commit is one segment and one revision. From the first shared revision on, each has
  -- its author's row; those before it are the holder's. The rule is that revision and not a time:
  -- the start of the sharing may carry an earlier time than a commit it waited for.
  SELECT pg_catalog.min(a.revision) INTO v_first_shared
    FROM evidence.segment_author a
   WHERE a.document_id = p_document_id AND a.institution_id = v_institution;

  -- Every page stands on the head it names: the change of the head's revision is found as the one the
  -- device has is, below, and has the head's hash.
  IF v_head > 0 AND p_from_revision <= v_head THEN
    IF v_head >= v_first_shared THEN
      SELECT s.segment_hash INTO v_base_hash
        FROM evidence.segment_author a
        JOIN evidence.segment s ON s.id = a.segment_id AND s.evidence_package_id = a.evidence_package_id
                               AND s.institution_id = a.institution_id
       WHERE a.document_id = p_document_id AND a.institution_id = v_institution AND a.revision = v_head
         AND a.evidence_package_id = v_package;
    ELSE
      SELECT s.segment_hash INTO v_base_hash
        FROM evidence.segment s
       WHERE s.evidence_package_id = v_package AND s.institution_id = v_institution
       ORDER BY s.sequence_from OFFSET v_head - 1 LIMIT 1;
    END IF;
    IF v_base_hash IS DISTINCT FROM v_head_hash THEN
      RETURN QUERY SELECT 'unavailable'::text, v_institution, NULL::text, NULL::bigint, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
      RETURN;
    END IF;
    v_base_hash := NULL;
  END IF;
  IF p_from_revision >= v_head THEN
    RETURN QUERY SELECT CASE WHEN p_from_revision = v_head THEN 'found' ELSE 'ahead' END, v_institution, v_package, v_head, v_head_hash,
                        CASE WHEN p_from_revision = v_head THEN v_head_hash END,
                        NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

$p$;
  v_new constant text := $p$  IF p_from_revision >= v_head THEN
    RETURN QUERY SELECT CASE WHEN p_from_revision = v_head THEN 'found' ELSE 'ahead' END, v_institution, v_package, v_head, v_head_hash,
                        CASE WHEN p_from_revision = v_head THEN v_head_hash END,
                        NULL::bigint, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- One accepted commit is one segment and one revision. From the first shared revision on, each has
  -- its author's row; those before it are the holder's. The rule is that revision and not a time:
  -- the start of the sharing may carry an earlier time than a commit it waited for.
  SELECT pg_catalog.min(a.revision) INTO v_first_shared
    FROM evidence.segment_author a
   WHERE a.document_id = p_document_id AND a.institution_id = v_institution;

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
