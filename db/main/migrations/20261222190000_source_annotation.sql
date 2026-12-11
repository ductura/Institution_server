-- migrate:up
-- SRV-PDF-CITAC (Ductus#2071, c.7627669847; graditelj, WEB-PDF-CITAC): the
-- annotations of a student on the PDF of one source of the own work. An
-- annotation marks a passage of the PDF (a page, optionally the paragraph on
-- that page and the character range of the page's text layer) with the marked
-- text itself and an optional note; the editor turns it into a quotation with
-- its page (the reader in the editor, pdf.js). The PDF itself stays in the
-- student's browser: only the location and the marked text are stored.
--
--   institution.source_annotation   the annotations; forced RLS, one row per
--                                   annotation of one source of one work
--   institution.source_annotations  the student of the work lists, adds,
--                                   changes and removes own annotations
--
-- Only the owner of the work (C-23: the student of the work, from the relation
-- institution.work_source_access = 'student' and the document's principal),
-- never a teacher, mentor, collaborator or other student: the annotations are
-- the student's private reading, as the source notes (20261128100000). Only
-- through the RPC: no role but the owner holds a privilege on the table. The
-- institution, the student and the work come from the session and the
-- document id, never from a parameter. Errors carry no input: ZD401 no
-- session, ZD403 no relation (one answer, also for an unknown document,
-- source or annotation, and for an annotation of another source), ZD422
-- invalid input or a source already at 500 annotations.
--
-- Removing a source removes its annotations first (no foreign key cascades):
-- delete_work_source and delete_teacher_work_source are replaced with the
-- bodies of 20261213100500 plus that statement, after a lock of the source
-- row taken in the same order as institution.source_annotations.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.source_annotation (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  source_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The page of the PDF (1-based), the paragraph on that page (1-based) and
  -- the range [text_start, text_end) of the page's text layer, both or none.
  page integer NOT NULL CHECK (page BETWEEN 1 AND 100000),
  paragraph integer CHECK (paragraph BETWEEN 1 AND 10000),
  text_start integer CHECK (text_start BETWEEN 0 AND 9999999),
  text_end integer CHECK (text_end BETWEEN 1 AND 10000000),
  quote text NOT NULL CHECK (char_length(quote) <= 4000 AND quote ~ '[^ \t\r\n]'),
  note text CHECK (char_length(note) <= 4000 AND note ~ '[^ \t\r\n]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (assignment_id, student_id, source_id, id),
  CHECK ((text_start IS NULL) = (text_end IS NULL) AND (text_start IS NULL OR text_start < text_end)),
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  -- No cascade (no foreign key of the application cascades): the functions
  -- that remove a source remove its annotations first, below.
  FOREIGN KEY (assignment_id, student_id, source_id, institution_id)
    REFERENCES institution.work_source (assignment_id, student_id, id, institution_id)
);
CREATE INDEX source_annotation_student_idx ON institution.source_annotation (student_id);

ALTER TABLE institution.source_annotation ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.source_annotation FORCE ROW LEVEL SECURITY;
CREATE POLICY source_annotation_owner ON institution.source_annotation TO ductus_identity
  USING (true) WITH CHECK (true);

-- One annotation as the contract's object (server/contracts/routes/source-annotations.ts).
CREATE FUNCTION institution.source_annotation_json(a institution.source_annotation) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object('id', a.id, 'page', a.page, 'paragraph', a.paragraph,
                            'textStart', a.text_start, 'textEnd', a.text_end,
                            'quote', a.quote, 'note', a.note)
$$;

-- The input of POST and PATCH: an object of known keys only, each of its own
-- type; page and quote are never null. Whether start and end come together
-- and in order is the table's CHECK (check_violation is ZD422 below).
CREATE FUNCTION institution.source_annotation_input_valid(p_fields jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_typeof(p_fields) IS NOT DISTINCT FROM 'object' AND p_fields <> '{}'::jsonb
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(p_fields) AS f(key, value)
        WHERE CASE
          WHEN key IN ('page', 'paragraph', 'textStart', 'textEnd') THEN
            -- CASE keeps the cast behind the pattern (OR has no order).
            CASE WHEN value = 'null'::jsonb THEN key = 'page'
                 WHEN jsonb_typeof(value) <> 'number' OR (value #>> '{}') !~ '^(0|[1-9][0-9]{0,7})$' THEN true
                 ELSE (value #>> '{}')::integer > CASE key WHEN 'page' THEN 100000 WHEN 'paragraph' THEN 10000
                                                           WHEN 'textStart' THEN 9999999 ELSE 10000000 END
                      OR ((value #>> '{}')::integer = 0 AND key <> 'textStart') END
          WHEN key IN ('quote', 'note') THEN
            CASE WHEN value = 'null'::jsonb THEN key = 'quote'
                 ELSE jsonb_typeof(value) <> 'string' OR (value #>> '{}') !~ '[^ \t\r\n]'
                      OR char_length(value #>> '{}') > 4000 END
          ELSE true
        END)
$$;

CREATE FUNCTION institution.source_annotations(p_document_id text, p_source_id uuid, p_method text,
                                              p_annotation_id uuid, p_fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
  v_assignment uuid;
  v_row institution.source_annotation;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_assignment := v_scope.assignment_id;
  IF v_scope.institution_id IS DISTINCT FROM v_institution
     OR v_scope.principal_id IS DISTINCT FROM v_user
     OR institution.work_source_access(v_assignment, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;

  -- The parent lock serializes the limit check with inserts and holds the
  -- source in place until the operation ends, including when it is deleted.
  PERFORM 1 FROM institution.work_source s
    WHERE (s.assignment_id, s.student_id, s.id, s.institution_id) =
          (v_assignment, v_user, p_source_id, v_institution)
    FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403'; END IF;

  IF p_method = 'GET' THEN
    RETURN (SELECT coalesce(jsonb_agg(institution.source_annotation_json(a)
                                      ORDER BY a.page, a.text_start NULLS LAST, a.created_at, a.id), '[]'::jsonb)
              FROM institution.source_annotation a
             WHERE (a.assignment_id, a.student_id, a.source_id) = (v_assignment, v_user, p_source_id));
  END IF;

  IF p_method IN ('POST', 'PATCH') AND NOT coalesce(institution.source_annotation_input_valid(p_fields), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  CASE p_method
    WHEN 'POST' THEN
      IF NOT (p_fields ? 'page' AND p_fields ? 'quote') OR (SELECT count(*) FROM institution.source_annotation a
           WHERE (a.assignment_id, a.student_id, a.source_id) = (v_assignment, v_user, p_source_id)) >= 500 THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
      INSERT INTO institution.source_annotation
          (institution_id, assignment_id, student_id, source_id, page, paragraph, text_start, text_end, quote, note)
        VALUES (v_institution, v_assignment, v_user, p_source_id,
                (p_fields->>'page')::integer, (p_fields->>'paragraph')::integer,
                (p_fields->>'textStart')::integer, (p_fields->>'textEnd')::integer,
                p_fields->>'quote', p_fields->>'note')
        RETURNING * INTO v_row;
    WHEN 'PATCH' THEN
      UPDATE institution.source_annotation a SET
          page = CASE WHEN p_fields ? 'page' THEN (p_fields->>'page')::integer ELSE a.page END,
          paragraph = CASE WHEN p_fields ? 'paragraph' THEN (p_fields->>'paragraph')::integer ELSE a.paragraph END,
          text_start = CASE WHEN p_fields ? 'textStart' THEN (p_fields->>'textStart')::integer ELSE a.text_start END,
          text_end = CASE WHEN p_fields ? 'textEnd' THEN (p_fields->>'textEnd')::integer ELSE a.text_end END,
          quote = CASE WHEN p_fields ? 'quote' THEN p_fields->>'quote' ELSE a.quote END,
          note = CASE WHEN p_fields ? 'note' THEN p_fields->>'note' ELSE a.note END,
          updated_at = clock_timestamp()
        WHERE (a.assignment_id, a.student_id, a.source_id, a.id) = (v_assignment, v_user, p_source_id, p_annotation_id)
        RETURNING * INTO v_row;
    WHEN 'DELETE' THEN
      DELETE FROM institution.source_annotation a
        WHERE (a.assignment_id, a.student_id, a.source_id, a.id) = (v_assignment, v_user, p_source_id, p_annotation_id)
        RETURNING * INTO v_row;
    ELSE
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END CASE;

  IF v_row.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403'; END IF;
  RETURN CASE WHEN p_method = 'DELETE' THEN 'null'::jsonb ELSE institution.source_annotation_json(v_row) END;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END;
$$;

REVOKE ALL ON FUNCTION institution.source_annotation_json(institution.source_annotation),
  institution.source_annotation_input_valid(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.source_annotations(text, uuid, text, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.source_annotations(text, uuid, text, uuid, jsonb) TO ductus_app;

-- Removing a source removes its annotations too (20261213100500 did the same
-- for proof requests): no foreign key cascades.
CREATE OR REPLACE FUNCTION institution.delete_work_source(p_assignment_id uuid, p_source_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The parent first, in the order of source_annotations: a concurrent new
  -- annotation either commits before the deletes below see the table or finds
  -- the source gone (ZD403), never a foreign key error on the source.
  PERFORM 1 FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL
     FOR UPDATE;
  -- The requests, annotations, notes and proofs of the source, only when the source itself is removed below.
  DELETE FROM institution.source_proof_request s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.source_annotation s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.source_note s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.source_proof s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  IF FOUND THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.work_source w
              WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN false;
END
$$;

CREATE OR REPLACE FUNCTION institution.delete_teacher_work_source(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  IF institution.work_source_access(p_assignment_id, p_student_id) IS DISTINCT FROM 'reader' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The parent first, as in delete_work_source above.
  PERFORM 1 FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL
     FOR UPDATE;
  -- The requests, annotations, notes and proofs of the source, only when the source itself is removed below.
  DELETE FROM institution.source_proof_request s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.source_annotation s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.source_note s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.source_proof s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  IF FOUND THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.work_source w
              WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN false;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- The bodies of 20261213100500, without the annotations.
CREATE OR REPLACE FUNCTION institution.delete_work_source(p_assignment_id uuid, p_source_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The requests, notes and proofs of the source, only when the source itself is removed below.
  DELETE FROM institution.source_proof_request s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.source_note s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.source_proof s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  DELETE FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id
     AND w.requirement IS NULL;
  IF FOUND THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.work_source w
              WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN false;
END
$$;

CREATE OR REPLACE FUNCTION institution.delete_teacher_work_source(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  IF institution.work_source_access(p_assignment_id, p_student_id) IS DISTINCT FROM 'reader' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The requests, notes and proofs of the source, only when the source itself is removed below.
  DELETE FROM institution.source_proof_request s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.source_note s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.source_proof s
   USING institution.work_source w
   WHERE s.assignment_id = w.assignment_id AND s.student_id = w.student_id AND s.source_id = w.id
     AND w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  DELETE FROM institution.work_source w
   WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
     AND w.requirement IS NOT NULL;
  IF FOUND THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.work_source w
              WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN false;
END
$$;

DROP FUNCTION institution.source_annotations(text, uuid, text, uuid, jsonb);
DROP FUNCTION institution.source_annotation_input_valid(jsonb);
DROP FUNCTION institution.source_annotation_json(institution.source_annotation);
DROP TABLE institution.source_annotation;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
