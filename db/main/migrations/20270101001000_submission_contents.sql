-- TEH-54: what a submission was made of, fixed at the student's click: each picture of the submitted
-- text, each drawing and each research attachment included in the submission, with its version and the
-- SHA-256 of its bytes. The signed receipt stays as it is; its content hash already fixes the text.
--
--   evidence.submission_request_contents   the list of one request, never changed. An empty list is a row too.
--                                          No row: the contents of that submission are not known (a submission
--                                          from before, or a text that cannot be read or is over the bound)
--   app.submission_files_of                the drawings (the newest version) and the included research
--                                          attachments of a work now. Called by the trigger only
--   app.my_submission_contents             for a student of the assignment, a team's for its current members
--   app.teacher_submission_contents        for a reader of the student's work, as app.teacher_submission_history;
--                                          a withdrawn submission is not shown
--   app.worker_student_data_export_submission_contents   ductus_worker: the lists of the submissions of an
--                                          approved data export, for the receipts of the package
--
-- The trigger runs in the click's own transaction and never refuses it. While a request is live neither a
-- drawing nor a research attachment can be changed (ZD423), so the list is what was submitted.
-- A team's document has one holder, but its members keep drawings and attachments of their own: only the
-- pictures of the text are listed for it.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- No access check: only evidence.bind_contents calls it. Bounds of a work: 50 drawings, 50 attachments.
CREATE FUNCTION app.submission_files_of(p_assignment_id uuid, p_student_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', f.kind, 'name', f.name, 'version', f.version, 'sha256', f.sha256)
                            ORDER BY f.part, f.created_at, f.id), '[]'::jsonb)
    FROM (
      SELECT 1 AS part, 'drawing' AS kind, v.file_name AS name, v.version, v.sha256, d.created_at, d.id
        FROM institution.work_drawing d
        JOIN LATERAL (SELECT x.file_name, x.version, x.sha256 FROM institution.work_drawing_version x
                       WHERE x.drawing_id = d.id ORDER BY x.version DESC LIMIT 1) v ON true
       WHERE d.assignment_id = p_assignment_id AND d.student_id = p_student_id
      UNION ALL
      SELECT 2, a.kind, a.file_name, v.version, a.sha256, a.created_at, a.id
        FROM institution.research_attachment a
        JOIN LATERAL (SELECT x.version, x.included FROM institution.research_attachment_version x
                       WHERE x.attachment_id = a.id ORDER BY x.version DESC LIMIT 1) v ON v.included
       WHERE a.assignment_id = p_assignment_id AND a.student_id = p_student_id
    ) f
$$;
REVOKE ALL ON FUNCTION app.submission_files_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_files_of(uuid, uuid) TO ductus_evidence;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''evidence.submission_request_origin_rules'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'TEH-54: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '    (''evidence.submission_request_contents'', 16, ''{}''::text[]),' || E'\n' || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- A list of at most 500 {kind, name, version, sha256}; a picture has no name and one version.
CREATE FUNCTION evidence.is_submission_contents(p_elements jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN jsonb_typeof(p_elements) IS DISTINCT FROM 'array' THEN false
              WHEN jsonb_array_length(p_elements) > 500 THEN false ELSE (
    SELECT coalesce(bool_and(CASE WHEN jsonb_typeof(e) <> 'object' THEN false ELSE coalesce(
             e ?& ARRAY['kind', 'name', 'version', 'sha256']
             AND e - ARRAY['kind', 'name', 'version', 'sha256'] = '{}'::jsonb
             AND jsonb_typeof(e -> 'kind') = 'string' AND jsonb_typeof(e -> 'sha256') = 'string'
             AND e ->> 'sha256' ~ '^[0-9a-f]{64}$'
             AND CASE WHEN jsonb_typeof(e -> 'version') = 'number' AND e ->> 'version' ~ '^[1-9][0-9]{0,3}$'
                      THEN (e ->> 'version')::integer <= 1000 ELSE false END
             AND CASE e ->> 'kind'
                   WHEN 'picture' THEN jsonb_typeof(e -> 'name') = 'null' AND e ->> 'version' = '1'
                   WHEN 'drawing' THEN jsonb_typeof(e -> 'name') = 'string'
                   WHEN 'dataset' THEN jsonb_typeof(e -> 'name') = 'string'
                   WHEN 'questionnaire' THEN jsonb_typeof(e -> 'name') = 'string'
                   WHEN 'code' THEN jsonb_typeof(e -> 'name') = 'string'
                   ELSE false END
             AND (jsonb_typeof(e -> 'name') = 'null' OR char_length(e ->> 'name') BETWEEN 1 AND 255),
             false) END), true)
      FROM jsonb_array_elements(p_elements) AS r(e)) END
$$;
REVOKE ALL ON FUNCTION evidence.is_submission_contents(jsonb) FROM PUBLIC;

CREATE TABLE evidence.submission_request_contents (
  request_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The principal of the request (for a team's document its holder).
  principal_id uuid NOT NULL,
  elements jsonb NOT NULL,
  CONSTRAINT submission_request_contents_list CHECK (evidence.is_submission_contents(elements)),
  FOREIGN KEY (request_id, institution_id, principal_id)
    REFERENCES evidence.submission_request (id, institution_id, principal_id)
);
ALTER TABLE evidence.submission_request_contents ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_request_contents FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_submission_request_contents_owner ON evidence.submission_request_contents
  TO ductus_evidence USING (true) WITH CHECK (true);
REVOKE ALL ON evidence.submission_request_contents FROM PUBLIC, ductus_app;
CREATE TRIGGER submission_request_contents_append_only
  BEFORE UPDATE OR DELETE ON evidence.submission_request_contents
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_request_contents_no_truncate
  BEFORE TRUNCATE ON evidence.submission_request_contents
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- The pictures of a submitted text in reading order, each once: a block of type image names the SHA-256 of
-- its bytes. NULL when the text is not JSON.
CREATE FUNCTION evidence.document_pictures(p_body text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_body IS NULL OR NOT pg_catalog.pg_input_is_valid(p_body, 'jsonb') THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'picture', 'name', NULL, 'version', 1, 'sha256', p.sha256)
                              ORDER BY p.first), '[]'::jsonb)
      FROM (
        SELECT i.sha256, min(i.n) AS first
          FROM (SELECT x.block ->> 'attachmentSha256' AS sha256, x.n
                  FROM jsonb_path_query(p_body::jsonb, 'strict $.** ? (@.type == "image")', '{}', true)
                       WITH ORDINALITY AS x(block, n)) i
         WHERE i.sha256 ~ '^[0-9a-f]{64}$'
         GROUP BY i.sha256
      ) p);
END
$$;
REVOKE ALL ON FUNCTION evidence.document_pictures(text) FROM PUBLIC;

CREATE FUNCTION evidence.bind_contents() RETURNS trigger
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
REVOKE ALL ON FUNCTION evidence.bind_contents() FROM PUBLIC;
CREATE TRIGGER bind_contents AFTER INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.bind_contents();

-- No access check: only the two readers below, which check first, call it.
CREATE FUNCTION app.submission_contents_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, withdrawn boolean, elements jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, q.attempt, q.revision,
         EXISTS (SELECT 1 FROM evidence.submission_withdrawal w
                  WHERE w.submission_id = s.id AND w.institution_id = s.institution_id),
         c.elements
    FROM app.current_actor() a
    JOIN evidence.submission s ON s.institution_id = a.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    LEFT JOIN evidence.submission_request_contents c ON c.request_id = q.id
   WHERE s.assignment_id = p_assignment_id AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_contents_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_contents_of(uuid, uuid) TO ductus_identity;

-- As app.worker_student_data_export_confirmation_codes: a submission without a list gives no row.
CREATE FUNCTION app.worker_student_data_export_submission_contents(p_export_id uuid)
RETURNS TABLE (submission_id uuid, elements jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, c.elements
    FROM app.student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request_contents c
      ON c.request_id = s.submission_request_id AND c.institution_id = s.institution_id
   ORDER BY s.id
$$;
REVOKE ALL ON FUNCTION app.worker_student_data_export_submission_contents(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_student_data_export_submission_contents(uuid) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_submission_contents(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, elements jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT c.submission_id, c.attempt, c.revision, c.elements
                 FROM app.submission_contents_of(p_assignment_id, v_principal) c ORDER BY c.attempt;
END
$$;

CREATE FUNCTION app.teacher_submission_contents(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, elements jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The one check of a reader of the student's work: it raises for everyone else.
  PERFORM 1 FROM app.teacher_submission_history(p_assignment_id, p_student_id);
  RETURN QUERY SELECT c.submission_id, c.attempt, c.revision, c.elements
                 FROM app.submission_contents_of(p_assignment_id, p_student_id) c
                WHERE NOT c.withdrawn ORDER BY c.attempt;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_contents(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_submission_contents(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_contents(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_submission_contents(uuid, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_submission_contents(uuid, uuid);
DROP FUNCTION app.my_submission_contents(uuid);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.submission_request_contents'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_student_data_export_submission_contents(uuid);
DROP FUNCTION app.submission_contents_of(uuid, uuid);
DROP TRIGGER bind_contents ON evidence.submission_request;
DROP FUNCTION evidence.bind_contents();
DROP FUNCTION evidence.document_pictures(text);
DROP TABLE evidence.submission_request_contents;
DROP FUNCTION evidence.is_submission_contents(jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.submission_files_of(uuid, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
