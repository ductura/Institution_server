-- migrate:up
-- OC-60 (docs/contracts/change-criteria-v1.md): the teacher links a changed block between two
-- versions of a work to one criterion of the rubric, so that the comparison can be grouped by
-- criteria. A link is only what the teacher chose: nothing here proposes, computes or copies one,
-- and whether the block exists is not checked. It is the teacher's own working record: only its
-- author reads it, and no student route, summary, submission, evidence or export of the work
-- carries it.
--
--   collaboration.work_change_criterion     forced RLS, only the owner's policy
--   collaboration.shows_teacher_version     is the revision on the versions list the teacher reads
--   collaboration.list_change_criteria      ductus_app: the caller's links of one pair of versions
--   collaboration.save_change_criterion     ductus_app: link, change or unlink one block
--   collaboration.delete_change_criteria    ductus_retention: the work's rows
--   collaboration.purge_orphan_work_data    the sweep, with this table
--   app.institution_exit_sources            the institution's exit package, with this table
--
-- Errors carry no input: ZD401 no session; ZD403 not a teacher of the work, no such work, a
-- version that is not on the list or a criterion outside the rubric in force (one answer, C-23);
-- ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.work_change_criterion (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  -- The student of the work.
  owner_id uuid NOT NULL,
  -- The teacher who chose the link.
  author_id uuid NOT NULL,
  from_revision bigint NOT NULL CHECK (from_revision >= 1),
  to_revision bigint NOT NULL CHECK (to_revision <= 9007199254740991),
  -- 0 while the teacher set no rubric. A link of an earlier version stays until the work is
  -- deleted and is not read.
  rubric_version integer NOT NULL CHECK (rubric_version >= 0),
  block_id text NOT NULL CHECK (block_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  criterion_id text NOT NULL CHECK (criterion_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (from_revision < to_revision),
  CHECK (author_id <> owner_id),
  PRIMARY KEY (document_id, institution_id, author_id, from_revision, to_revision, rubric_version, block_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE collaboration.work_change_criterion ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_change_criterion FORCE ROW LEVEL SECURITY;
CREATE POLICY work_change_criterion_owner ON collaboration.work_change_criterion
  TO ductus_identity USING (true) WITH CHECK (true);

-- Whether the versions list of the work shows the revision (app.work_version_rows): a submission
-- that is not withdrawn, or a checkpoint up to the last one. A later revision of the student
-- reads like one that does not exist. Only for the two functions below, after their own checks.
CREATE FUNCTION collaboration.shows_teacher_version(p_document_id text, p_revision bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM app.work_version_rows(p_document_id, p_revision + 1) v
                  WHERE v.revision = p_revision)
$$;

-- Always at least one row, so that the rubric version is known without a link: block_id is null
-- when there is none.
CREATE FUNCTION collaboration.list_change_criteria(p_document_id text, p_from bigint, p_to bigint)
RETURNS TABLE (rubric_version integer, block_id text, criterion_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_version integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF (p_from >= 1 AND p_from < p_to AND p_to <= 9007199254740991) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT collaboration.shows_teacher_version(p_document_id, p_from)
     OR NOT collaboration.shows_teacher_version(p_document_id, p_to) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT max(c.rubric_version) INTO v_version FROM collaboration.rubric_criterion_ids(scope.assignment_id) c;
  RETURN QUERY
    SELECT v_version, l.block_id, l.criterion_id
      FROM (SELECT 1) one
      LEFT JOIN collaboration.work_change_criterion l
        ON l.document_id = p_document_id AND l.institution_id = scope.institution_id
       AND l.author_id = actor.user_id AND l.from_revision = p_from AND l.to_revision = p_to
       AND l.rubric_version = v_version
     ORDER BY l.block_id COLLATE "C";
END
$$;

-- Links one block to one criterion of the rubric in force, in place of the one it had, or unlinks
-- it (p_criterion_id NULL). At most 1000 links for one pair of versions. Returns the rubric version.
CREATE FUNCTION collaboration.save_change_criterion(
  p_document_id text, p_from bigint, p_to bigint, p_block_id text, p_criterion_id text)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_version integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF (p_from >= 1 AND p_from < p_to AND p_to <= 9007199254740991
      AND p_block_id ~ '^[A-Za-z0-9_.:-]{1,128}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT max(c.rubric_version) INTO v_version
    FROM collaboration.rubric_criterion_ids(scope.assignment_id) c
   WHERE p_criterion_id IS NULL OR c.criterion_id = p_criterion_id;
  IF v_version IS NULL
     OR NOT collaboration.shows_teacher_version(p_document_id, p_from)
     OR NOT collaboration.shows_teacher_version(p_document_id, p_to) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_criterion_id IS NULL THEN
    DELETE FROM collaboration.work_change_criterion l
     WHERE l.document_id = p_document_id AND l.institution_id = scope.institution_id
       AND l.author_id = actor.user_id AND l.from_revision = p_from AND l.to_revision = p_to
       AND l.rubric_version = v_version AND l.block_id = p_block_id;
    RETURN v_version;
  END IF;
  -- One write at a time per author and pair of versions, so that the limit holds.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'collaboration.save_change_criterion:' || scope.institution_id || ':' || actor.user_id
      || ':' || p_from || ':' || p_to || ':' || p_document_id, 0));
  IF (SELECT count(*) FROM collaboration.work_change_criterion l
       WHERE l.document_id = p_document_id AND l.institution_id = scope.institution_id
         AND l.author_id = actor.user_id AND l.from_revision = p_from AND l.to_revision = p_to
         AND l.rubric_version = v_version AND l.block_id <> p_block_id) >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.work_change_criterion AS l
    (institution_id, document_id, assignment_id, owner_id, author_id, from_revision, to_revision,
     rubric_version, block_id, criterion_id)
  VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
          p_from, p_to, v_version, p_block_id, p_criterion_id)
  ON CONFLICT (document_id, institution_id, author_id, from_revision, to_revision, rubric_version, block_id)
  DO UPDATE SET criterion_id = EXCLUDED.criterion_id, updated_at = statement_timestamp();
  RETURN v_version;
END
$$;

CREATE FUNCTION collaboration.delete_change_criteria(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.work_change_criterion l
   WHERE l.document_id = p_document_id AND l.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.shows_teacher_version(text, bigint),
  collaboration.list_change_criteria(text, bigint, bigint),
  collaboration.save_change_criterion(text, bigint, bigint, text, text),
  collaboration.delete_change_criteria(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.list_change_criteria(text, bigint, bigint),
  collaboration.save_change_criterion(text, bigint, bigint, text, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_change_criteria(text, uuid) TO ductus_retention;

-- The sweep: the links go with their work and wait for the same legal holds. The live body is
-- changed next to each place of student_studio, and each place must be there exactly once.
DO $do$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('collaboration.purge_orphan_work_data()'::regprocedure);
  v_step record;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ($old$UNION SELECT ss.document_id, ss.institution_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT cc.document_id, cc.institution_id FROM collaboration.work_change_criterion cc
            $new$),
    ($old$UNION SELECT ss.owner_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT cc.owner_id FROM collaboration.work_change_criterion cc
               WHERE cc.document_id = w.document_id AND cc.institution_id = w.institution_id
              $new$),
    ($old$UNION SELECT ss.assignment_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT cc.assignment_id FROM collaboration.work_change_criterion cc
               WHERE cc.document_id = w.document_id AND cc.institution_id = w.institution_id
              $new$),
    ($old$+ (SELECT count(*) FROM collaboration.student_studio ss$old$,
     $new$+ (SELECT count(*) FROM collaboration.work_change_criterion cc
          WHERE cc.document_id = w.document_id AND cc.institution_id = w.institution_id)
      $new$),
    ($old$UNION SELECT ss.assignment_id, ss.owner_id FROM collaboration.student_studio ss$old$,
     $new$UNION SELECT cc.assignment_id, cc.owner_id FROM collaboration.work_change_criterion cc
               WHERE cc.document_id = w.document_id AND cc.institution_id = w.institution_id
              $new$),
    ($old$PERFORM collaboration.delete_student_studio(w.document_id, w.institution_id);$old$,
     $new$PERFORM collaboration.delete_change_criteria(w.document_id, w.institution_id);
    $new$)
  ) AS step(place, added) LOOP
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.place, '')))
       / pg_catalog.length(v_step.place) <> 1 THEN
      RAISE EXCEPTION 'OC-60: the sweep does not contain the expected text once: %', v_step.place;
    END IF;
    v_def := pg_catalog.replace(v_def, v_step.place, v_step.added || v_step.place);
  END LOOP;
  EXECUTE v_def;
END
$do$;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''collaboration.work_rubric_aid'', 18, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'OC-60: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, '    (''collaboration.work_change_criterion'', 18, ''{}''::text[]),' || E'\n' || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;

-- migrate:down
-- Forward only: a way down would have to delete the teachers' links.
DO $$ BEGIN RAISE EXCEPTION '20270101020000 is forward only'; END $$;
