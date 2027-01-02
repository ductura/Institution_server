-- migrate:up
-- A drawing is an assignment attachment. A recorded submission grants the
-- exact drawing version in the immutable manifest. A named text share
-- carries no drawing because there is no drawing list for a saved revision.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.submission_drawing_version_ids(p_assignment uuid,p_student uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(v.id ORDER BY d.created_at,d.id),ARRAY[]::uuid[])
    FROM institution.work_drawing d
    CROSS JOIN LATERAL (
      SELECT x.id FROM institution.work_drawing_version x
       WHERE x.drawing_id = d.id AND x.institution_id = d.institution_id
       ORDER BY x.version DESC LIMIT 1
    ) v
   WHERE d.assignment_id = p_assignment AND d.student_id = p_student
$$;
REVOKE ALL ON FUNCTION app.submission_drawing_version_ids(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_drawing_version_ids(uuid,uuid) TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- Internal snapshot, in addition to the signed manifest's unchanged shape.
-- NULL identifies a submission from before this migration.
ALTER TABLE evidence.submission_request_contents ADD COLUMN drawing_version_ids uuid[];

CREATE OR REPLACE FUNCTION evidence.bind_contents() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_elements jsonb;
  v_drawing_ids uuid[];
BEGIN
  -- Both STABLE helpers read the same statement snapshot, even at READ COMMITTED.
  SELECT evidence.document_pictures(c.body) ||
           CASE WHEN t.team IS NULL THEN app.submission_files_of(NEW.assignment_id, NEW.principal_id)
                ELSE '[]'::jsonb END,
         CASE WHEN t.team IS NULL THEN app.submission_drawing_version_ids(NEW.assignment_id, NEW.principal_id)
              ELSE ARRAY[]::uuid[] END
    INTO v_elements,v_drawing_ids
    FROM evidence.document_checkpoint c
    CROSS JOIN LATERAL (SELECT app.team_document_team(NEW.assignment_id, NEW.principal_id) AS team) t
   WHERE c.document_id = NEW.document_id AND c.institution_id = NEW.institution_id
     AND c.revision = NEW.revision AND c.content_hash = NEW.content_hash;
  IF evidence.is_submission_contents(v_elements) THEN
    INSERT INTO evidence.submission_request_contents (request_id,institution_id,principal_id,elements,drawing_version_ids)
    VALUES (NEW.id,NEW.institution_id,NEW.principal_id,v_elements,v_drawing_ids);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION app.submitted_drawing_versions(p_assignment uuid,p_student uuid,p_drawing uuid)
RETURNS TABLE (document_id text, submission_id uuid, version_id uuid, version integer, sha256 text,
               file_name text, legacy_candidates uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT q.document_id,s.id,d.version_id,d.version,d.sha256,e.item->>'name',
         CASE WHEN c.drawing_version_ids IS NULL THEN (
           SELECT pg_catalog.array_agg(x.version_id) FROM evidence.work_drawing_record x
            WHERE x.institution_id = q.institution_id AND x.assignment_id = p_assignment AND x.principal_id = p_student
              AND x.version = d.version AND x.sha256 = d.sha256
         ) END
    FROM app.current_actor() a
    JOIN evidence.submission_request q ON q.institution_id = a.institution_id
    JOIN evidence.submission s ON s.institution_id = q.institution_id
     AND s.submission_request_id = q.id AND s.principal_id = q.principal_id
    JOIN evidence.submission_request_contents c ON c.request_id = q.id AND c.institution_id = q.institution_id
     AND c.principal_id = q.principal_id
    JOIN evidence.work_drawing_record d ON d.institution_id = q.institution_id
     AND d.assignment_id = q.assignment_id AND d.principal_id = q.principal_id AND d.drawing_id = p_drawing
     AND (c.drawing_version_ids IS NULL OR d.version_id = ANY(c.drawing_version_ids))
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.elements) e(item)
   WHERE q.assignment_id = p_assignment AND q.principal_id = p_student
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w
                      WHERE w.submission_id = s.id AND w.institution_id = s.institution_id)
     AND e.item->>'kind' = 'drawing' AND e.item->>'version' = d.version::text AND e.item->>'sha256' = d.sha256
$$;

REVOKE ALL ON FUNCTION app.submitted_drawing_versions(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submitted_drawing_versions(uuid,uuid,uuid) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION institution.teacher_reviews_drawing(
  p_assignment uuid,p_student uuid,p_drawing uuid,p_number integer,p_submission uuid DEFAULT NULL
) RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.submitted_drawing_versions(p_assignment,p_student,p_drawing) s
    CROSS JOIN LATERAL collaboration.document_scope(s.document_id) scope
    JOIN institution.work_drawing_version v ON v.drawing_id = p_drawing AND v.institution_id = scope.institution_id
      AND v.id = s.version_id AND v.version = s.version AND v.sha256 = s.sha256 AND v.file_name = s.file_name
    WHERE scope.assignment_id = p_assignment AND scope.principal_id = p_student
      AND (p_submission IS NULL OR s.submission_id = p_submission)
      AND p_number = s.version
      AND (s.legacy_candidates IS NULL OR (
        SELECT count(*) FROM institution.work_drawing_version x
         WHERE x.id = ANY(s.legacy_candidates) AND x.institution_id = scope.institution_id
           AND x.file_name = s.file_name
      ) = 1)
  )
$$;
REVOKE ALL ON FUNCTION institution.teacher_reviews_drawing(uuid,uuid,uuid,integer,uuid) FROM PUBLIC;

DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['institution.work_drawings(uuid,uuid)',
      $old$   WHERE v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, r.drawing_created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$old$,
      $new$   WHERE v_needed = 'student' OR (institution.actor_reads_student_row(p_assignment_id, v_student, r.drawing_created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)))
         AND institution.teacher_reviews_drawing(p_assignment_id,v_student,r.drawing_id,r.version));$new$],
    ARRAY['institution.read_work_drawing_version(uuid)',
      $old$AND (v_needed = 'student' OR institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.drawing_created_at, r.created_at));$old$,
      $new$AND (v_needed = 'student' OR (institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.drawing_created_at, r.created_at)
        AND institution.teacher_reviews_drawing(v_row.assignment_id,v_row.student_id,r.drawing_id,r.version)));$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$  v_hashes text[];$old$,
      $new$  v_hashes text[];
  v_submission uuid;$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$  -- More than one record of a document is an error, never a guess.$old$,
      $new$  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) = 'teacher' THEN
    SELECT r.submission_id INTO v_submission FROM app.work_reviewed_submission(p_document_id) r;
    IF v_submission IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  -- More than one record of a document is an error, never a guess.$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$     ORDER BY p.place_no;$old$,
      $new$     WHERE v_submission IS NULL OR institution.teacher_reviews_drawing(
       v_scope.assignment_id,v_scope.principal_id,d.drawing_id,d.version,v_submission)
     ORDER BY p.place_no;$new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,change[2])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected definition of %', change[1];
    END IF;
    EXECUTE pg_catalog.replace(definition,change[2],change[3]);
  END LOOP;
END
$patch$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['institution.work_drawings(uuid,uuid)',
      $old$   WHERE v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, r.drawing_created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$old$,
      $new$   WHERE v_needed = 'student' OR (institution.actor_reads_student_row(p_assignment_id, v_student, r.drawing_created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)))
         AND institution.teacher_reviews_drawing(p_assignment_id,v_student,r.drawing_id,r.version));$new$],
    ARRAY['institution.read_work_drawing_version(uuid)',
      $old$AND (v_needed = 'student' OR institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.drawing_created_at, r.created_at));$old$,
      $new$AND (v_needed = 'student' OR (institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.drawing_created_at, r.created_at)
        AND institution.teacher_reviews_drawing(v_row.assignment_id,v_row.student_id,r.drawing_id,r.version)));$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$  -- More than one record of a document is an error, never a guess.$old$,
      $new$  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) = 'teacher' THEN
    SELECT r.submission_id INTO v_submission FROM app.work_reviewed_submission(p_document_id) r;
    IF v_submission IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  -- More than one record of a document is an error, never a guess.$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$     ORDER BY p.place_no;$old$,
      $new$     WHERE v_submission IS NULL OR institution.teacher_reviews_drawing(
       v_scope.assignment_id,v_scope.principal_id,d.drawing_id,d.version,v_submission)
     ORDER BY p.place_no;$new$],
    ARRAY['app.read_replay_drawing_versions(text)',
      $old$  v_hashes text[];$old$,
      $new$  v_hashes text[];
  v_submission uuid;$new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,change[3])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected definition of %', change[1];
    END IF;
    EXECUTE pg_catalog.replace(definition,change[3],change[2]);
  END LOOP;
END
$patch$;

DROP FUNCTION institution.teacher_reviews_drawing(uuid,uuid,uuid,integer,uuid);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submitted_drawing_versions(uuid,uuid,uuid);
CREATE OR REPLACE FUNCTION evidence.bind_contents() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_elements jsonb;
BEGIN
  SELECT evidence.document_pictures(c.body) INTO v_elements
    FROM evidence.document_checkpoint c
   WHERE c.document_id = NEW.document_id AND c.institution_id = NEW.institution_id
     AND c.revision = NEW.revision AND c.content_hash = NEW.content_hash;
  IF app.team_document_team(NEW.assignment_id, NEW.principal_id) IS NULL THEN
    v_elements := v_elements || app.submission_files_of(NEW.assignment_id, NEW.principal_id);
  END IF;
  -- NULL and a list over the bound are not known, rather than cut or a refused submission.
  IF evidence.is_submission_contents(v_elements) THEN
    INSERT INTO evidence.submission_request_contents (request_id, institution_id, principal_id, elements)
    VALUES (NEW.id, NEW.institution_id, NEW.principal_id, v_elements);
  END IF;
  RETURN NULL;
END
$$;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM evidence.submission_request_contents WHERE cardinality(drawing_version_ids) > 0) THEN
    RAISE EXCEPTION 'cannot discard the exact versions of submitted drawings';
  END IF;
END
$$;
-- squawk-ignore ban-drop-column
ALTER TABLE evidence.submission_request_contents DROP COLUMN drawing_version_ids;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.submission_drawing_version_ids(uuid,uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
