-- migrate:up
-- ED-POB-26-SRV (docs/contracts/document-schema-v5.md §2.12): the teacher who reads a work sees
-- every source of it, also the incomplete ones and those with fields only v5 has (extended,
-- 20261229010000). app.teacher_source_guidance leaves those out, because its caller knows the v2
-- record alone; that function is not touched.
--
--   app.teacher_source_guidance_records  the same answer over every source of the work
--
-- The body is the live one of app.teacher_source_guidance without that one condition, so who may
-- read (ZD401, ZD403), the proofs, the requests and the mark are the same by construction.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $do$
DECLARE
  v_step record;
  v_def text := pg_catalog.pg_get_functiondef('app.teacher_source_guidance(text)'::regprocedure);
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ('CREATE OR REPLACE FUNCTION app.teacher_source_guidance(',
     'CREATE FUNCTION app.teacher_source_guidance_records('),
    (' AND NOT w.extended', '')
  ) AS step(old, new) LOOP
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.old, '')))
       / pg_catalog.length(v_step.old) <> 1 THEN
      RAISE EXCEPTION 'ED-POB-26: app.teacher_source_guidance does not contain % once', v_step.old;
    END IF;
    v_def := pg_catalog.replace(v_def, v_step.old, v_step.new);
  END LOOP;
  EXECUTE v_def;
END
$do$;

REVOKE ALL ON FUNCTION app.teacher_source_guidance_records(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_source_guidance_records(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_source_guidance_records(text);
RESET ROLE;
