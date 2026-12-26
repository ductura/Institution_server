-- migrate:up
-- ED-POB-26-SRV (docs/contracts/document-schema-v5.md §2.12): the source list of a work holds an
-- incomplete source too, and the fields every source of v5 may have (edition, series, translators
-- and so on). Until now a source without its author, year or publisher could not be kept at all.
--
-- A record only v5 can hold is marked (extended). It is read and saved only through the two new
-- functions; institution.work_sources and app.teacher_source_guidance leave it out, so a caller
-- that knows the v2 record alone (a page opened before the change, a server from before this
-- migration, a v4 document) never meets a shape it cannot read. institution.save_work_source
-- refuses to write over one (ZD403), so such a caller loses none of its fields either. Rows there
-- are now are not touched: they are not extended. The DOI and the ISBN stay in their columns.
--
--   institution.work_source_record_v5_valid  the shape of an extended record (the full check is
--                                            the server's validateSources of v5)
--   institution.save_work_source_record      the student adds or changes an own source
--   institution.work_source_records          every source of the caller's own work
--
-- Errors as in 20261120180000: ZD401, ZD403 (one answer for every refusal), ZD422.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.work_source_record_v5_valid(p_id uuid, p_record jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_id IS NULL OR jsonb_typeof(p_record) IS DISTINCT FROM 'object' THEN false
    ELSE p_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     AND p_record->>'id' IS NOT DISTINCT FROM p_id::text
     AND coalesce(p_record->>'type' IN ('book', 'article', 'chapter', 'web'), false)
     AND jsonb_typeof(p_record->'title') IS NOT DISTINCT FROM 'string'
     AND char_length(p_record->>'title') BETWEEN 1 AND 1000
     AND (NOT p_record ? 'year'
          OR (jsonb_typeof(p_record->'year') = 'number' AND p_record->>'year' ~ '^[1-9][0-9]{3}$'))
     AND CASE WHEN NOT p_record ? 'authors' THEN true
              WHEN jsonb_typeof(p_record->'authors') = 'array'
              THEN jsonb_array_length(p_record->'authors') BETWEEN 1 AND 50 ELSE false END
     AND NOT p_record ?| ARRAY['doi', 'isbn']
     AND octet_length(p_record::text) <= 262144
  END
$$;
REVOKE ALL ON FUNCTION institution.work_source_record_v5_valid(uuid, jsonb) FROM PUBLIC;

ALTER TABLE institution.work_source ADD COLUMN extended boolean NOT NULL DEFAULT false;
-- The check is replaced in the same transaction by one that asks the same of every row not extended.
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.work_source DROP CONSTRAINT work_source_check;
ALTER TABLE institution.work_source ADD CONSTRAINT work_source_check
  CHECK (CASE WHEN extended THEN institution.work_source_record_v5_valid(id, record)
              ELSE institution.work_source_record_valid(id, record) END) NOT VALID;
-- Every row there is passed the same check until this line; the list of sources is a small table.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.work_source VALIDATE CONSTRAINT work_source_check;

CREATE FUNCTION institution.save_work_source_record(p_assignment_id uuid, p_record jsonb, p_doi text,
                                                    p_isbn text, p_undated boolean, p_extended boolean)
RETURNS TABLE (id uuid, record jsonb, doi text, isbn text, undated boolean, requirement text,
               created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_record IS NULL OR jsonb_typeof(p_record) IS DISTINCT FROM 'object'
     OR NOT coalesce(p_record->>'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', false)
     OR p_undated IS NULL OR p_extended IS NULL
     OR NOT (CASE WHEN p_extended THEN institution.work_source_record_v5_valid((p_record->>'id')::uuid, p_record)
                 ELSE institution.work_source_record_valid((p_record->>'id')::uuid, p_record) END)
     OR NOT coalesce(char_length(p_doi) <= 300 AND p_doi ~ '^10\.[0-9]{4,9}/[!-~]+$' AND p_doi = lower(p_doi), p_doi IS NULL)
     OR NOT coalesce(p_isbn ~ '^([0-9]{9}[0-9X]|97[89][0-9]{10})$', p_isbn IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_id := (p_record->>'id')::uuid;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The lock and the bound of save_work_source: one writer per work at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_source:' || p_assignment_id || ':' || v_user, 0));
  IF NOT EXISTS (SELECT 1 FROM institution.work_source w
                  WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = v_id)
     AND (SELECT count(*) FROM institution.work_source w
           WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user) >= 500 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_source AS w
      (institution_id, assignment_id, student_id, id, record, doi, isbn, undated, extended, added_by)
    VALUES (v_institution, p_assignment_id, v_user, v_id, p_record, p_doi, p_isbn, p_undated, p_extended, v_user)
    ON CONFLICT (assignment_id, student_id, id) DO UPDATE
      SET record = excluded.record, doi = excluded.doi, isbn = excluded.isbn, undated = excluded.undated,
          extended = excluded.extended, updated_at = statement_timestamp()
      WHERE w.requirement IS NULL
    RETURNING w.id, w.record, w.doi, w.isbn, w.undated, w.requirement, w.created_at, w.updated_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- Every source of the caller's own work, extended or not, oldest first, then by id.
CREATE FUNCTION institution.work_source_records(p_assignment_id uuid)
RETURNS TABLE (id uuid, record jsonb, doi text, isbn text, undated boolean, requirement text,
               created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT w.id, w.record, w.doi, w.isbn, w.undated, w.requirement, w.created_at, w.updated_at
      FROM institution.work_source w
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_user
     ORDER BY w.created_at, w.id;
END
$$;

REVOKE ALL ON FUNCTION institution.save_work_source_record(uuid, jsonb, text, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_source_records(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.save_work_source_record(uuid, jsonb, text, text, boolean, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.work_source_records(uuid) TO ductus_app;

-- The live bodies, each with the one condition added.
DO $do$
DECLARE
  v_step record;
  v_def text;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ('institution.save_work_source(uuid,jsonb,text,text,boolean)',
     $old$WHERE w.requirement IS NULL$old$,
     $new$WHERE w.requirement IS NULL AND NOT w.extended$new$),
    ('institution.work_sources(uuid,uuid)',
     $old$AND w.student_id = v_student$old$,
     $new$AND w.student_id = v_student AND NOT w.extended$new$),
    ('app.teacher_source_guidance(text)',
     $old$AND w.student_id = v_work.student_id$old$,
     $new$AND w.student_id = v_work.student_id AND NOT w.extended$new$)
  ) AS step(name, old, new) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_step.name::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.old, '')))
       / pg_catalog.length(v_step.old) <> 1 THEN
      RAISE EXCEPTION 'ED-POB-26: % does not contain the expected text once', v_step.name;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_step.old, v_step.new);
  END LOOP;
END
$do$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only: a way down would have to delete the sources only v5 can hold.
DO $$ BEGIN RAISE EXCEPTION '20261228230000 is forward only'; END $$;
