-- migrate:up
-- IP-13. A missing first sender must not move the inferred solo prefix
-- into the shared work. The order in the record still sets the upper bound.
-- A receipt at or after the link to the team can only veto an inference,
-- never identify anyone. Keep an explicit segment_author authoritative.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  original text := pg_catalog.pg_get_functiondef('app.replay_segment_authors(text,text[])'::regprocedure);
  prior text := $prior$              THEN s.principal_id$prior$;
  guarded text := $guarded$               AND NOT EXISTS (
                 SELECT 1 FROM evidence.team_document t
                  WHERE t.institution_id = s.institution_id AND t.document_id = p.document_id
                    AND t.created_at <= s.accepted_at)
              THEN s.principal_id$guarded$;
BEGIN
  IF cardinality(string_to_array(original, prior)) <> 2 THEN RAISE EXCEPTION 'unexpected replay author definition'; END IF;
  EXECUTE replace(original, prior, guarded);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only. Restore the original attribution rule exactly.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  original text := pg_catalog.pg_get_functiondef('app.replay_segment_authors(text,text[])'::regprocedure);
  prior text := $prior$              THEN s.principal_id$prior$;
  guarded text := $guarded$               AND NOT EXISTS (
                 SELECT 1 FROM evidence.team_document t
                  WHERE t.institution_id = s.institution_id AND t.document_id = p.document_id
                    AND t.created_at <= s.accepted_at)
              THEN s.principal_id$guarded$;
BEGIN
  IF cardinality(string_to_array(original, guarded)) <> 2 THEN RAISE EXCEPTION 'unexpected replay author definition'; END IF;
  EXECUTE replace(original, guarded, prior);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
