-- migrate:up
-- OC-4: the scale of a rubric. A teacher may give a criterion a weight and give each of its three
-- levels points; a rubric without a scale stays a rubric of words, as every stored one is.
--
-- The scale is a list of at most 12 entries {id, weight, points}: id is a criterion of the same
-- version, at most one entry each; weight an integer 1 to 100 or null; points exactly three
-- numbers 0 to 1000 with at most one decimal (one per level, in the order of the levels) or null;
-- never both null. It is what the teacher wrote and is only ever shown beside its criterion:
-- nothing here or in the server adds it up, turns it into a share or derives a grade from it, and
-- weights are not required to make any total (PG-10).
--
-- It is a column of the version, so a stored version keeps its scale for good and access is the
-- one of the rubric (C-23): a teacher of the assignment writes and reads, a student of it reads.
-- app.publish_assignment_rubric stays for a client that knows no scale: it keeps the scale of the
-- criteria that stay. A copy of an assignment carries the scale with the criteria.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.assignment_rubric_version ADD COLUMN scale jsonb;
ALTER TABLE institution.assignment_rubric_version
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT assignment_rubric_version_scale_check CHECK (
    scale IS NULL OR (jsonb_typeof(scale) = 'array' AND jsonb_array_length(scale) BETWEEN 1 AND 12)
  );
COMMENT ON COLUMN institution.assignment_rubric_version.scale IS
  'Weights and points of the criteria as the teacher wrote them (OC-4); never computed. Null when none.';

-- The scale of a list of criteria that is_rubric_criteria accepted. An empty list is a rubric of words.
CREATE FUNCTION institution.is_rubric_scale(p_scale jsonb, p_criteria jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_point jsonb;
  v_number numeric;
BEGIN
  IF p_scale IS NULL OR pg_catalog.jsonb_typeof(p_scale) <> 'array'
     OR pg_catalog.jsonb_array_length(p_scale) > 12 THEN
    RETURN false;
  END IF;
  FOR v_item IN SELECT e FROM pg_catalog.jsonb_array_elements(p_scale) e LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RETURN false;
    END IF;
    IF NOT (v_item ?& ARRAY['id', 'weight', 'points'])
       OR (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(v_item)) <> 3
       OR pg_catalog.jsonb_typeof(v_item -> 'id') <> 'string'
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_criteria) c
                       WHERE c ->> 'id' = v_item ->> 'id')
       OR pg_catalog.jsonb_typeof(v_item -> 'weight') NOT IN ('number', 'null')
       OR pg_catalog.jsonb_typeof(v_item -> 'points') NOT IN ('array', 'null')
       OR (v_item -> 'weight' = 'null'::jsonb AND v_item -> 'points' = 'null'::jsonb) THEN
      RETURN false;
    END IF;
    IF pg_catalog.jsonb_typeof(v_item -> 'weight') = 'number' THEN
      v_number := (v_item ->> 'weight')::numeric;
      IF v_number NOT BETWEEN 1 AND 100 OR v_number <> pg_catalog.trunc(v_number) THEN
        RETURN false;
      END IF;
    END IF;
    IF pg_catalog.jsonb_typeof(v_item -> 'points') = 'array' THEN
      IF pg_catalog.jsonb_array_length(v_item -> 'points') <> 3 THEN
        RETURN false;
      END IF;
      FOR v_point IN SELECT p FROM pg_catalog.jsonb_array_elements(v_item -> 'points') p LOOP
        IF pg_catalog.jsonb_typeof(v_point) <> 'number' THEN
          RETURN false;
        END IF;
        v_number := (v_point #>> '{}')::numeric;
        IF v_number NOT BETWEEN 0 AND 1000 OR v_number <> pg_catalog.trunc(v_number, 1) THEN
          RETURN false;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN (SELECT pg_catalog.count(DISTINCT e ->> 'id') FROM pg_catalog.jsonb_array_elements(p_scale) e)
         = pg_catalog.jsonb_array_length(p_scale);
END
$$;

-- The scale of the latest version, for the side the route serves. No row: no rubric yet.
CREATE FUNCTION app.read_assignment_rubric_scale(p_assignment_id uuid, p_side text)
RETURNS TABLE (version integer, scale jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (SELECT a.user_id FROM app.current_actor() a) IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The wrong side reads the same 404 as a stranger.
  IF p_side IS NULL OR p_side NOT IN ('teacher', 'student')
     OR institution.assignment_rubric_role(p_assignment_id) IS DISTINCT FROM p_side THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT v.version, coalesce(v.scale, '[]'::jsonb) FROM institution.assignment_rubric_version v
     WHERE v.assignment_id = p_assignment_id ORDER BY v.version DESC LIMIT 1;
END
$$;

-- app.publish_assignment_rubric (20261226000000) with the scale; everything else is as it was.
-- p_scale null: none was sent, the criteria that stay keep theirs.
CREATE FUNCTION app.publish_scaled_assignment_rubric(
  p_assignment_id uuid, p_expected_version integer, p_criteria jsonb, p_scale jsonb
) RETURNS TABLE (version integer, criteria jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_latest integer;
  v_old jsonb;
  v_old_scale jsonb;
  v_scale jsonb;
  v_old_ids text[];
  v_new_ids text[];
  v_added text[];
  v_removed text[];
  v_reworded text[];
  v_carried integer := 0;
  v_dropped integer := 0;
  v_change uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id FOR UPDATE;
  IF NOT FOUND OR NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_expected_version IS NULL OR p_expected_version < 0
     OR NOT institution.is_rubric_criteria(p_criteria)
     OR (p_scale IS NOT NULL AND NOT institution.is_rubric_scale(p_scale, p_criteria)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(max(v.version), 0) INTO v_latest
    FROM institution.assignment_rubric_version v WHERE v.assignment_id = p_assignment_id;
  IF v_latest <> p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  -- The previous criteria: the stored version, or the six default ones while there was none.
  SELECT v.criteria, v.scale INTO v_old, v_old_scale FROM institution.assignment_rubric_version v
   WHERE v.assignment_id = p_assignment_id AND v.version = v_latest;
  -- The scale: the one sent, or the previous one of the criteria that stay when none was sent.
  -- An empty list is stored as null: a rubric of words only.
  SELECT jsonb_agg(s.e ORDER BY s.o) INTO v_scale
    FROM jsonb_array_elements(coalesce(p_scale, v_old_scale)) WITH ORDINALITY AS s (e, o)
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p_criteria) AS n (e) WHERE n.e ->> 'id' = s.e ->> 'id');
  INSERT INTO institution.assignment_rubric_version
    (institution_id, assignment_id, version, criteria, scale, created_by)
  VALUES (v_actor.institution_id, p_assignment_id, v_latest + 1, p_criteria, v_scale, v_actor.user_id);

  IF v_old IS NULL THEN
    v_old_ids := ARRAY['topic', 'structure', 'sources', 'method', 'language', 'formatting'];
  ELSE
    SELECT array_agg(e ->> 'id' ORDER BY o) INTO v_old_ids FROM jsonb_array_elements(v_old) WITH ORDINALITY AS t (e, o);
  END IF;
  SELECT array_agg(e ->> 'id' ORDER BY o) INTO v_new_ids FROM jsonb_array_elements(p_criteria) WITH ORDINALITY AS t (e, o);
  v_added := coalesce(ARRAY(SELECT i FROM unnest(v_new_ids) i WHERE i <> ALL (v_old_ids)), ARRAY[]::text[]);
  v_removed := coalesce(ARRAY(SELECT i FROM unnest(v_old_ids) i WHERE i <> ALL (v_new_ids)), ARRAY[]::text[]);
  -- Reworded: the id stays, the title, a level, the weight or the points are not the same (only
  -- known for a stored version).
  v_reworded := CASE WHEN v_old IS NULL THEN ARRAY[]::text[] ELSE
    coalesce(ARRAY(
      SELECT n.e ->> 'id'
        FROM jsonb_array_elements(p_criteria) AS n (e)
        JOIN jsonb_array_elements(v_old) AS o (e) ON o.e ->> 'id' = n.e ->> 'id'
       WHERE n.e IS DISTINCT FROM o.e
          OR (SELECT s.e FROM jsonb_array_elements(v_scale) AS s (e) WHERE s.e ->> 'id' = n.e ->> 'id')
             IS DISTINCT FROM
             (SELECT s.e FROM jsonb_array_elements(v_old_scale) AS s (e) WHERE s.e ->> 'id' = n.e ->> 'id')), ARRAY[]::text[]) END;

  -- Recalculation: the marks of the criteria that stay move to the new version.
  WITH moved AS (
    INSERT INTO collaboration.work_rubric_level AS w
      (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, criterion_id, level, note)
    SELECT m.institution_id, m.document_id, m.assignment_id, m.owner_id, m.author_id,
           v_latest + 1, m.criterion_id, m.level, m.note
      FROM collaboration.work_rubric_level m
     WHERE m.assignment_id = p_assignment_id AND m.institution_id = v_actor.institution_id
       AND m.rubric_version = v_latest AND m.criterion_id = ANY (v_new_ids)
    ON CONFLICT DO NOTHING
    RETURNING 1)
  SELECT count(*) INTO v_carried FROM moved;
  SELECT count(*) INTO v_dropped
    FROM collaboration.work_rubric_level m
   WHERE m.assignment_id = p_assignment_id AND m.institution_id = v_actor.institution_id
     AND m.rubric_version = v_latest AND m.criterion_id <> ALL (v_new_ids);

  IF v_latest >= 1 OR v_carried + v_dropped > 0 THEN
    INSERT INTO institution.assignment_rubric_change
      (institution_id, assignment_id, from_version, to_version, changed_by,
       added, removed, reworded, carried, dropped)
    VALUES (v_actor.institution_id, p_assignment_id, v_latest, v_latest + 1, v_actor.user_id,
            v_added, v_removed, v_reworded, v_carried, v_dropped)
    RETURNING id INTO v_change;
    -- The students whose work has a published assessment: one notice per change and student.
    -- A failed notice never fails the change (C-42): no input in the message.
    BEGIN
      INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
      SELECT v_actor.institution_id, s.owner_id, 'rubric_changed', 'rubric_changed:' || v_change, p_assignment_id
        FROM (SELECT DISTINCT p.owner_id FROM collaboration.assessment_publication p
               WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id) s
       WHERE s.owner_id <> v_actor.user_id
         AND institution.work_relation(s.owner_id, p_assignment_id) = 'student'
      ON CONFLICT (recipient_id, event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'rubric_changed notification not written';
    END;
  END IF;
  RETURN QUERY SELECT v_latest + 1, p_criteria;
END
$$;

CREATE OR REPLACE FUNCTION app.publish_assignment_rubric(
  p_assignment_id uuid, p_expected_version integer, p_criteria jsonb
) RETURNS TABLE (version integer, criteria jsonb)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.version, r.criteria
    FROM app.publish_scaled_assignment_rubric(p_assignment_id, p_expected_version, p_criteria, NULL) r
$$;

REVOKE ALL ON FUNCTION institution.is_rubric_scale(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_assignment_rubric_scale(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.publish_scaled_assignment_rubric(uuid, integer, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_assignment_rubric_scale(uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.publish_scaled_assignment_rubric(uuid, integer, jsonb, jsonb) TO ductus_app;

-- A copy of an assignment carries the scale; every other line of the function stays as it stands.
DO $$
DECLARE
  v_into constant text := 'INSERT INTO institution.assignment_rubric_version (institution_id, assignment_id, version, criteria, created_by)';
  v_from constant text := 'SELECT actor.institution_id, v_assignment, 1, r.criteria, actor.user_id';
  v_oid regprocedure;
  v_def text;
BEGIN
  SELECT p.oid::regprocedure INTO STRICT v_oid
    FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'institution'::regnamespace AND p.proname = 'copy_assignment';
  v_def := pg_catalog.pg_get_functiondef(v_oid);
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_into, '')) <> pg_catalog.length(v_into)
     OR pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_from, '')) <> pg_catalog.length(v_from) THEN
    RAISE EXCEPTION 'OC-4: copy_assignment does not contain the expected lines once';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_def,
    v_into, pg_catalog.replace(v_into, 'criteria, ', 'criteria, scale, ')),
    v_from, pg_catalog.replace(v_from, 'r.criteria, ', 'r.criteria, r.scale, '));
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only: a stored version is immutable and going back would lose the scale a teacher wrote.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'OC-4 (rubric scale) does not go down; recreate the local database';
END
$$;
