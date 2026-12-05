-- migrate:up
-- ED-D-SVRHE-SRV: an assignment version may say why each AI purpose it does
-- not allow is not allowed. institution.assignment_version.ai_purpose_reasons
-- maps a purpose of the contract's AiPurpose (formatting, proofreading,
-- literature_search, transcription, translation) to the teacher's reason:
-- 1 to 300 code points, NFC, no control or format character, no leading or
-- trailing space. A purpose the version allows (in ai_purposes) has no
-- reason. The map is part of the immutable version, like every other column.
--
-- Expand only. The new column has the constant default '{}', which every
-- existing row gets without a rewrite and without firing the immutability
-- trigger; '{}' passes the new CHECK, so validating it at once scans and
-- changes nothing. No existing row, function result or fingerprint changes:
--
--   notice_fingerprint(<the 11 arguments>, p_ai_purpose_reasons jsonb)
--                   a new overload. An empty map gives the bytes, and so the
--                   fingerprint, of the 11-argument function, which stays as
--                   it is. A non-empty one adds "aiPurposeReasons", between
--                   "aiPolicy" and "aiPurposes" (JCS order), its keys in
--                   code-unit order: server/domain/notice/fingerprint.ts.
--   acknowledge_notice(...)  the same signature and body, now hashing the
--                   stored reasons with the 12-argument fingerprint.
--   create_assignment(<the 17 arguments>, p_ai_purpose_reasons jsonb),
--   create_assignment_with_groups(<the 19 arguments>, p_ai_purpose_reasons jsonb),
--   publish_assignment_version(<the 14 arguments>, p_ai_purpose_reasons jsonb)
--                   new overloads with the bodies of 20261219210000 and
--                   20261220880000 and the reasons: an invalid map is ZD422
--                   before anything is written, and a replayed creation key
--                   with other reasons is ZD409. The earlier signatures are
--                   replaced in place (same arguments, defaults, attributes
--                   and grants) and pass '{}'.
--
-- No access change: the application role keeps SELECT on the table, the new
-- overloads have exactly the grant of the ones they extend (EXECUTE for
-- ductus_app, nothing for PUBLIC), and who may stays the old bodies'. The
-- validator and the 12-argument fingerprint are executable by no client role.
-- Known limit: the copy functions (copy_assignment, copy_course_assignments)
-- and the mentorship versions insert without reasons, so a copy has '{}'.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The rule of a map of reasons against the purposes its version allows. A
-- non-object, a key outside the purposes, a reason for an allowed purpose and
-- a value that is not a string are false. The text classes are those of
-- is_plain_label; the edge spaces are JavaScript's String.prototype.trim
-- that the control class does not already refuse.
CREATE FUNCTION institution.is_ai_purpose_reasons(p_reasons jsonb, p_ai_purposes text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN jsonb_typeof(p_reasons) = 'object' THEN coalesce((
    SELECT bool_and(coalesce(
             r.key IN ('formatting', 'proofreading', 'literature_search', 'transcription', 'translation')
             AND NOT r.key = ANY (coalesce(p_ai_purposes, '{}'::text[]))
             AND jsonb_typeof(r.value) = 'string'
             AND length(r.value #>> '{}') BETWEEN 1 AND 300
             AND (r.value #>> '{}') !~ '[\x0001-\x001F\x007F-\x009F\x00AD\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB]'
             AND (r.value #>> '{}') !~ '^[ \x00A0\x1680\x2000-\x200A\x202F\x205F\x3000]'
             AND (r.value #>> '{}') !~ '[ \x00A0\x1680\x2000-\x200A\x202F\x205F\x3000]$'
             AND (r.value #>> '{}') IS NFC NORMALIZED,
             false))
      FROM jsonb_each(p_reasons) AS r), true)
  ELSE false END
$$;
REVOKE ALL ON FUNCTION institution.is_ai_purpose_reasons(jsonb, text[]) FROM PUBLIC;

-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.assignment_version ADD COLUMN ai_purpose_reasons jsonb NOT NULL DEFAULT '{}'::jsonb;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.assignment_version ADD CONSTRAINT assignment_version_ai_purpose_reasons_check
  CHECK (institution.is_ai_purpose_reasons(ai_purpose_reasons, ai_purposes));

-- The bytes of 20261104120000 with the reasons, when there are any. Keys and
-- values are written by to_json, as every other string here.
CREATE FUNCTION institution.notice_fingerprint(
  p_template_version integer, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_word_min integer, p_word_max integer, p_ai_purpose_reasons jsonb
) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT encode(pg_catalog.sha256(pg_catalog.convert_to(
    'ductus-notice-fingerprint-v1' || E'\n'
    || '{"aiPolicy":' || to_json(p_ai_policy)::text
    || CASE WHEN p_ai_purpose_reasons IS NULL OR p_ai_purpose_reasons = '{}'::jsonb THEN '' ELSE
         ',"aiPurposeReasons":{'
         || (SELECT string_agg(to_json(r.key)::text || ':' || to_json(r.value)::text, ','
                               ORDER BY r.key COLLATE "C")
               FROM jsonb_each_text(p_ai_purpose_reasons) AS r)
         || '}' END
    || ',"aiPurposes":' || CASE WHEN p_ai_policy = 'prohibited' THEN '[]' ELSE coalesce(
         (SELECT '[' || string_agg(to_json(s.p)::text, ',' ORDER BY s.p COLLATE "C") || ']'
            FROM (SELECT DISTINCT u.p FROM unnest(p_ai_purposes) AS u(p)) s),
         '[]') END
    || ',"dueAt":' || to_json(to_char(p_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text
    || ',"evidenceProfile":' || to_json(p_evidence_profile)::text
    || ',"instructions":' || to_json(p_instructions)::text
    || ',"opensAt":' || to_json(to_char(p_opens_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text
    || ',"templateVersion":' || p_template_version::text
    || ',"title":' || to_json(p_title)::text
    || ',"wordMax":' || coalesce(p_word_max::text, 'null')
    || ',"wordMin":' || coalesce(p_word_min::text, 'null')
    || ',"workType":' || to_json(p_work_type)::text
    || '}',
    'UTF8')), 'hex')
$$;
REVOKE ALL ON FUNCTION institution.notice_fingerprint(
  integer, text, text, text, timestamptz, timestamptz, text, text[], text, integer, integer, jsonb
) FROM PUBLIC;

-- The body of 20261104120000; only the fingerprint now carries the reasons.
CREATE OR REPLACE FUNCTION institution.acknowledge_notice(
  p_assignment_id uuid, p_version_no integer, p_template_version integer
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_current integer;
  v_fingerprint text;
  stored record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_template_version IS NULL OR p_template_version < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.current_version INTO v_current FROM institution.assignment a WHERE a.id = p_assignment_id FOR SHARE;
  IF v_current IS DISTINCT FROM p_version_no THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT institution.notice_fingerprint(p_template_version, v.title, v.instructions, v.work_type, v.opens_at,
           v.due_at, v.ai_policy, v.ai_purposes, v.evidence_profile, v.word_min, v.word_max,
           v.ai_purpose_reasons)
    INTO v_fingerprint
    FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment_id AND v.version_no = v_current;
  INSERT INTO institution.notice_acknowledgment
    (assignment_id, version_no, student_id, institution_id, notice_template_version, notice_fingerprint)
  VALUES (p_assignment_id, v_current, actor.user_id, actor.institution_id, p_template_version, v_fingerprint)
  ON CONFLICT (assignment_id, version_no, student_id) DO NOTHING;
  SELECT n.acknowledged_at, n.notice_template_version, n.notice_fingerprint INTO stored
    FROM institution.notice_acknowledgment n
   WHERE n.assignment_id = p_assignment_id AND n.version_no = v_current AND n.student_id = actor.user_id;
  IF stored.notice_template_version IS DISTINCT FROM p_template_version
     OR stored.notice_fingerprint IS DISTINCT FROM v_fingerprint THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN stored.acknowledged_at;
END
$$;

-- The body of 20261219210000 with the reasons: checked with the content, stored
-- on version 1 and bound by the idempotency key.
CREATE FUNCTION institution.create_assignment(
  p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean,
  p_external_tools_allowed boolean, p_ai_summary_only boolean, p_ai_purpose_reasons jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_assignment uuid;
  existing record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_request_id IS NULL OR p_is_practice IS NULL
     OR p_external_tools_allowed IS NULL OR p_ai_summary_only IS NULL
     OR (p_ai_summary_only AND (p_ai_policy = 'prohibited' OR coalesce(cardinality(p_ai_purposes), 0) > 0))
     OR NOT institution.is_assignment_content(p_title, p_instructions, p_work_type, p_opens_at, p_due_at,
                                              p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
                                              p_purpose_catalog_version)
     OR NOT institution.is_word_range(p_word_min, p_word_max)
     OR NOT institution.is_ai_purpose_reasons(p_ai_purpose_reasons, p_ai_purposes)
     OR institution.ai_policy_rank(p_ai_policy)
        > (SELECT institution.ai_policy_rank(c.ai_policy) FROM institution.course c WHERE c.id = p_course_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.assignment (course_id, institution_id, created_by, request_id, is_practice,
                                      external_tools_allowed, ai_summary_only)
  VALUES (p_course_id, actor.institution_id, actor.user_id, p_request_id, p_is_practice,
          p_external_tools_allowed, p_ai_summary_only)
  ON CONFLICT (created_by, request_id) WHERE request_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_assignment;

  IF v_assignment IS NOT NULL THEN
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
      ai_purposes, evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, created_by,
      ai_purpose_reasons
    )
    VALUES (v_assignment, 1, p_title, p_instructions, p_work_type, p_opens_at, p_due_at, p_ai_policy,
            p_ai_purposes, p_evidence_profile, p_import_allowed, p_word_min, p_word_max,
            p_purpose_catalog_version, actor.user_id, p_ai_purpose_reasons);
    RETURN v_assignment;
  END IF;

  -- A key belongs to one creator. Replays return the original assignment only
  -- when every field of its immutable first version, its course and its
  -- creation flags match; jsonb equality ignores the order of the keys.
  SELECT a.id, a.course_id, v.title, v.instructions, v.work_type, v.opens_at, v.due_at,
         v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.word_min, v.word_max,
         v.purpose_catalog_version, a.is_practice, a.external_tools_allowed, a.ai_summary_only,
         v.ai_purpose_reasons
    INTO existing
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = 1
   WHERE a.created_by = actor.user_id AND a.request_id = p_request_id;
  IF existing.id IS NULL
     OR existing.course_id IS DISTINCT FROM p_course_id
     OR existing.title IS DISTINCT FROM p_title
     OR existing.instructions IS DISTINCT FROM p_instructions
     OR existing.work_type IS DISTINCT FROM p_work_type
     OR existing.opens_at IS DISTINCT FROM p_opens_at
     OR existing.due_at IS DISTINCT FROM p_due_at
     OR existing.ai_policy IS DISTINCT FROM p_ai_policy
     OR existing.ai_purposes IS DISTINCT FROM p_ai_purposes
     OR existing.evidence_profile IS DISTINCT FROM p_evidence_profile
     OR existing.import_allowed IS DISTINCT FROM p_import_allowed
     OR existing.word_min IS DISTINCT FROM p_word_min
     OR existing.word_max IS DISTINCT FROM p_word_max
     OR existing.purpose_catalog_version IS DISTINCT FROM p_purpose_catalog_version
     OR existing.is_practice IS DISTINCT FROM p_is_practice
     OR existing.external_tools_allowed IS DISTINCT FROM p_external_tools_allowed
     OR existing.ai_summary_only IS DISTINCT FROM p_ai_summary_only
     OR existing.ai_purpose_reasons IS DISTINCT FROM p_ai_purpose_reasons THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN existing.id;
END
$$;

REVOKE ALL ON FUNCTION institution.create_assignment(uuid, uuid, text, text, text, timestamptz, timestamptz,
  text, text[], text, boolean, integer, integer, integer, boolean, boolean, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.create_assignment(uuid, uuid, text, text, text, timestamptz, timestamptz,
  text, text[], text, boolean, integer, integer, integer, boolean, boolean, boolean, jsonb) TO ductus_app;

-- The earlier signature keeps its meaning: no reasons.
CREATE OR REPLACE FUNCTION institution.create_assignment(
  p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean,
  p_external_tools_allowed boolean, p_ai_summary_only boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN institution.create_assignment(p_course_id, p_request_id, p_title, p_instructions, p_work_type,
    p_opens_at, p_due_at, p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
    p_word_min, p_word_max, p_purpose_catalog_version, p_is_practice,
    p_external_tools_allowed, p_ai_summary_only, '{}'::jsonb);
END
$$;

-- The body of 20261220880000 calling the creation with the reasons.
CREATE FUNCTION institution.create_assignment_with_groups(
  p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean,
  p_external_tools_allowed boolean, p_ai_summary_only boolean, p_group_ids uuid[],
  p_document_kind text, p_ai_purpose_reasons jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_used boolean;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_group_ids IS NULL OR coalesce(array_ndims(p_group_ids), 1) <> 1
     OR array_position(p_group_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT u.g) FROM unnest(p_group_ids) AS u (g)) <> cardinality(p_group_ids)
     OR p_document_kind IS NULL OR p_document_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One creation per caller and key at a time; the read below then sees a
  -- first creation that committed while this one waited.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('institution.create_assignment:' || actor.user_id::text || ':'
                                || coalesce(p_request_id::text, ''), 0));
  v_used := EXISTS (SELECT 1 FROM institution.assignment a
                     WHERE a.created_by = actor.user_id AND a.request_id = p_request_id);

  v_assignment := institution.create_assignment(p_course_id, p_request_id, p_title, p_instructions,
    p_work_type, p_opens_at, p_due_at, p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
    p_word_min, p_word_max, p_purpose_catalog_version, p_is_practice,
    p_external_tools_allowed, p_ai_summary_only, p_ai_purpose_reasons);

  IF v_used THEN
    IF EXISTS (SELECT 1 FROM institution.assignment a
                WHERE a.id = v_assignment AND a.document_kind IS DISTINCT FROM p_document_kind)
       OR EXISTS (SELECT l.group_id FROM institution.assignment_group l WHERE l.assignment_id = v_assignment
                  EXCEPT SELECT u.g FROM unnest(p_group_ids) AS u (g))
       OR EXISTS (SELECT u.g FROM unnest(p_group_ids) AS u (g)
                  EXCEPT SELECT l.group_id FROM institution.assignment_group l
                          WHERE l.assignment_id = v_assignment) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  ELSE
    IF p_document_kind <> 'text' THEN
      UPDATE institution.assignment a SET document_kind = p_document_kind WHERE a.id = v_assignment;
    END IF;
    IF cardinality(p_group_ids) > 0 THEN
      PERFORM institution.add_assignment_groups(v_assignment, p_group_ids);
    END IF;
  END IF;
  RETURN v_assignment;
END
$$;

REVOKE ALL ON FUNCTION institution.create_assignment_with_groups(uuid, uuid, text, text, text,
  timestamptz, timestamptz, text, text[], text, boolean, integer, integer, integer, boolean, boolean,
  boolean, uuid[], text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.create_assignment_with_groups(uuid, uuid, text, text, text,
  timestamptz, timestamptz, text, text[], text, boolean, integer, integer, integer, boolean, boolean,
  boolean, uuid[], text, jsonb) TO ductus_app;

-- The earlier signature, its default included, keeps its meaning: no reasons.
CREATE OR REPLACE FUNCTION institution.create_assignment_with_groups(
  p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean,
  p_external_tools_allowed boolean, p_ai_summary_only boolean, p_group_ids uuid[],
  p_document_kind text DEFAULT 'text'
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN institution.create_assignment_with_groups(p_course_id, p_request_id, p_title, p_instructions,
    p_work_type, p_opens_at, p_due_at, p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
    p_word_min, p_word_max, p_purpose_catalog_version, p_is_practice,
    p_external_tools_allowed, p_ai_summary_only, p_group_ids, p_document_kind, '{}'::jsonb);
END
$$;

-- The body of 20261220880000 with the reasons, checked against the new
-- version's purposes and stored with it. A version may change its reasons
-- freely: they are text, not a rule that could be loosened.
CREATE FUNCTION institution.publish_assignment_version(
  p_assignment_id uuid, p_expected_version integer, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_document_kind text, p_ai_purpose_reasons jsonb
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cur record;
  v_current integer;
  v_catalog integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher'
     OR EXISTS (SELECT 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.mentorship_id IS NOT NULL) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The kind is the assignment's, fixed at its creation: a version cannot change it.
  IF p_document_kind IS NOT NULL AND EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.document_kind IS DISTINCT FROM p_document_kind) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT v.purpose_catalog_version INTO v_catalog FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment_id AND v.version_no = 1;
  IF NOT institution.is_assignment_content(p_title, p_instructions, p_work_type, p_opens_at, p_due_at,
                                           p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
                                           v_catalog)
     OR NOT institution.is_word_range(p_word_min, p_word_max)
     OR NOT institution.is_ai_purpose_reasons(p_ai_purpose_reasons, p_ai_purposes) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Two teachers at once: the second waits here, then fails the comparison.
  SELECT a.current_version INTO v_current FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  IF v_current IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT v.* INTO cur FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment_id AND v.version_no = v_current;
  IF institution.ai_policy_rank(p_ai_policy) > institution.ai_policy_rank(cur.ai_policy)
     OR NOT p_ai_purposes <@ cur.ai_purposes
     OR (p_evidence_profile = 'extended' AND cur.evidence_profile = 'basic')
     OR (p_import_allowed AND NOT cur.import_allowed)
     -- Rule 14: a bound may be dropped or relaxed, never added or tightened.
     OR (p_word_min IS NOT NULL AND (cur.word_min IS NULL OR p_word_min > cur.word_min))
     OR (p_word_max IS NOT NULL AND (cur.word_max IS NULL OR p_word_max < cur.word_max)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
    ai_purposes, evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, created_by,
    ai_purpose_reasons
  )
  VALUES (p_assignment_id, v_current + 1, p_title, p_instructions, p_work_type, p_opens_at, p_due_at, p_ai_policy,
          p_ai_purposes, p_evidence_profile, p_import_allowed, p_word_min, p_word_max, v_catalog, actor.user_id,
          p_ai_purpose_reasons);
  UPDATE institution.assignment a SET current_version = v_current + 1 WHERE a.id = p_assignment_id;
  RETURN v_current + 1;
END
$$;

REVOKE ALL ON FUNCTION institution.publish_assignment_version(uuid, integer, text, text, text,
  timestamptz, timestamptz, text, text[], text, boolean, integer, integer, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.publish_assignment_version(uuid, integer, text, text, text,
  timestamptz, timestamptz, text, text[], text, boolean, integer, integer, text, jsonb) TO ductus_app;

-- The earlier signature, its default included, keeps its meaning: no reasons.
CREATE OR REPLACE FUNCTION institution.publish_assignment_version(
  p_assignment_id uuid, p_expected_version integer, p_title text, p_instructions text, p_work_type text,
  p_opens_at timestamptz, p_due_at timestamptz, p_ai_policy text, p_ai_purposes text[],
  p_evidence_profile text, p_import_allowed boolean,
  p_word_min integer, p_word_max integer, p_document_kind text DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN institution.publish_assignment_version(p_assignment_id, p_expected_version, p_title, p_instructions,
    p_work_type, p_opens_at, p_due_at, p_ai_policy, p_ai_purposes, p_evidence_profile, p_import_allowed,
    p_word_min, p_word_max, p_document_kind, '{}'::jsonb);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SELECT 1;
