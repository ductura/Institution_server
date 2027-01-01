-- migrate:up
-- ED-FAK-04-SRV, ED-FAK-05-SRV (docs/contracts/document-schema-v5.md §2.12): the source list of a
-- work holds eleven more types beside book, article, chapter and web: thesis, legislation,
-- caseLaw, archival, standard, patent, dataset, software, interview, artwork and audiovisual. Such
-- a source is always extended (20261229010000), since v2 has no such type.
--
-- A caller that knows the four types alone (a page opened before the change, a server from before
-- it) reads and saves through the functions there are now. They leave a source of a new type out
-- and refuse to write over one (ZD403), as institution.save_work_source does with an extended
-- one, so such a caller never meets a type it cannot read and never loses a source it does not
-- see. Every type is read and saved only through the three new functions:
--
--   institution.save_work_source_entry      the student adds or changes an own source
--   institution.work_source_entries         every source of the caller's own work
--   app.teacher_source_guidance_entries     the same guidance over every source of the work
--
-- Each is the live body of its predecessor, so who may read and write (ZD401, ZD403), the lock,
-- the bound of 500 and the checks (ZD422) are the same by construction. No table and no row is
-- touched: every record the check passed until now it still passes.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Whether the record is of a type every caller knows, those from before this migration included.
CREATE FUNCTION institution.work_source_type_first_four(p_record jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(p_record->>'type' IN ('book', 'article', 'chapter', 'web'), false)
$$;
REVOKE ALL ON FUNCTION institution.work_source_type_first_four(jsonb) FROM PUBLIC;

DO $do$
DECLARE
  v_step record;
  v_def text;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    -- 1. The shape of an extended record takes the new types.
    (1, 'institution.work_source_record_v5_valid(uuid,jsonb)',
     $old$IN ('book', 'article', 'chapter', 'web')$old$,
     $new$IN ('book', 'article', 'chapter', 'web', 'thesis', 'legislation', 'caseLaw', 'archival',
                                             'standard', 'patent', 'dataset', 'software', 'interview', 'artwork',
                                             'audiovisual')$new$),
    -- 2. The three new functions, from the bodies as they are before step 3.
    (2, 'institution.save_work_source_record(uuid,jsonb,text,text,boolean,boolean)',
     'CREATE OR REPLACE FUNCTION institution.save_work_source_record(',
     'CREATE FUNCTION institution.save_work_source_entry('),
    (3, 'institution.work_source_records(uuid)',
     'CREATE OR REPLACE FUNCTION institution.work_source_records(',
     'CREATE FUNCTION institution.work_source_entries('),
    (4, 'app.teacher_source_guidance_records(text)',
     'CREATE OR REPLACE FUNCTION app.teacher_source_guidance_records(',
     'CREATE FUNCTION app.teacher_source_guidance_entries('),
    -- 3. The functions there are now keep to the first four types.
    (5, 'institution.save_work_source_record(uuid,jsonb,text,text,boolean,boolean)',
     $old$OR p_undated IS NULL OR p_extended IS NULL$old$,
     $new$OR p_undated IS NULL OR p_extended IS NULL
     OR NOT institution.work_source_type_first_four(p_record)$new$),
    (6, 'institution.save_work_source_record(uuid,jsonb,text,text,boolean,boolean)',
     $old$WHERE w.requirement IS NULL$old$,
     $new$WHERE w.requirement IS NULL AND institution.work_source_type_first_four(w.record)$new$),
    (7, 'institution.work_source_records(uuid)',
     $old$AND w.student_id = v_user$old$,
     $new$AND w.student_id = v_user
       AND institution.work_source_type_first_four(w.record)$new$),
    (8, 'app.teacher_source_guidance_records(text)',
     $old$AND w.student_id = v_work.student_id$old$,
     $new$AND w.student_id = v_work.student_id
         AND institution.work_source_type_first_four(w.record)$new$)
  ) AS step(n, name, old, new) ORDER BY n LOOP
    v_def := pg_catalog.pg_get_functiondef(v_step.name::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.old, '')))
       / pg_catalog.length(v_step.old) <> 1 THEN
      RAISE EXCEPTION 'ED-FAK-04: % does not contain the expected text once (step %)', v_step.name, v_step.n;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_step.old, v_step.new);
  END LOOP;
END
$do$;

REVOKE ALL ON FUNCTION institution.save_work_source_entry(uuid, jsonb, text, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_source_entries(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_source_guidance_entries(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.save_work_source_entry(uuid, jsonb, text, text, boolean, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.work_source_entries(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_source_guidance_entries(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only: a way down would have to delete the sources of the new types.
DO $$ BEGIN RAISE EXCEPTION '20261231030000 is forward only'; END $$;
