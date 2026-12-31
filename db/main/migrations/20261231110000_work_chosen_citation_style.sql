-- migrate:up

-- FAK-4-SRV: the citation style of a work comes from its faculty by itself.
-- The server finds it in the Lekta catalogue it carries; the database answers
-- only what somebody chose before that: the style of the assignment's template,
-- then the one of the institution's setting, at the moment of the submission
-- the work follows, or now. NULL: nobody chose one. The existing functions
-- answer 'fpzg' for that and stay as they are, with the routes that read them.
-- While no confirmed source names a style, the student of the work chooses one:
--   institution.work_citation_style_choice   append-only: the choice from
--                                            chosen_at until the next row;
--                                            forced RLS, only through the RPCs
--   app.set_work_citation_style              the student of the work stores it
-- Whether Lekta names a style is known to the server alone, which asks before it
-- stores and puts a confirmed style in front of the choice whenever it reads.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- 1. As settings.institution_citation_style(uuid, timestamptz) of
-- 20261227380700, with NULL where that one falls back to 'fpzg'. A setting that
-- was removed is chosen by nobody from then on.
CREATE FUNCTION settings.institution_chosen_citation_style(p_institution_id uuid, p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH history AS (
    SELECT c.id, c.old_value, c.new_value, c.changed_at
      FROM settings.change c
     WHERE c.level = 'institution' AND c.institution_id = p_institution_id AND c.key = 'citation.style'
  ), stored AS (
    SELECT v.value, v.updated_at
      FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'citation.style'
  ), chosen AS (
    SELECT CASE
      WHEN p_at IS NULL THEN (SELECT s.value FROM stored s)
      WHEN EXISTS (SELECT 1 FROM history h WHERE h.changed_at <= p_at) THEN
        (SELECT h.new_value FROM history h WHERE h.changed_at <= p_at ORDER BY h.id DESC LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM history h) THEN
        (SELECT h.old_value FROM history h ORDER BY h.id LIMIT 1)
      ELSE (SELECT s.value FROM stored s WHERE s.updated_at <= p_at)
    END #>> '{}' AS style
  )
  SELECT c.style FROM chosen c
   WHERE c.style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
$$;
REVOKE ALL ON FUNCTION settings.institution_chosen_citation_style(uuid, timestamptz) FROM PUBLIC;

-- 2. The student's own choice. style NULL: the student took the choice back.
CREATE TABLE institution.work_citation_style_choice (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  style text CHECK (style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')),
  chosen_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_citation_style_choice_work_idx
  ON institution.work_citation_style_choice (assignment_id, student_id, id DESC);
CREATE INDEX work_citation_style_choice_student_idx ON institution.work_citation_style_choice (student_id);
ALTER TABLE institution.work_citation_style_choice ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_citation_style_choice FORCE ROW LEVEL SECURITY;
CREATE POLICY work_citation_style_choice_owner ON institution.work_citation_style_choice TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.work_citation_style_choice FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.refuse_work_citation_style_choice_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'work citation style choice is append-only' USING ERRCODE = 'ZD403';
END
$$;
REVOKE ALL ON FUNCTION institution.refuse_work_citation_style_choice_change() FROM PUBLIC;
CREATE TRIGGER work_citation_style_choice_immutable BEFORE UPDATE OR DELETE ON institution.work_citation_style_choice
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_work_citation_style_choice_change();
CREATE TRIGGER work_citation_style_choice_no_truncate BEFORE TRUNCATE ON institution.work_citation_style_choice
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_work_citation_style_choice_change();

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.work_rules_choice'', 10, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'FAK-4-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.work_citation_style_choice'', 10, ''{}''::text[]),' || E'\n');
END
$$;

-- The student's choice at a moment, or now if p_at is null. The institution is
-- the one of the assignment, so no caller names it.
CREATE FUNCTION institution.work_citation_style_choice_at(
  p_assignment_id uuid, p_student_id uuid, p_at timestamptz
) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT c.style
    FROM institution.assignment a
    JOIN institution.work_citation_style_choice c ON c.assignment_id = a.id AND c.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND c.student_id = p_student_id
     AND (p_at IS NULL OR c.chosen_at <= p_at)
   ORDER BY c.id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION institution.work_citation_style_choice_at(uuid, uuid, timestamptz) FROM PUBLIC;

-- 3. The chosen style of one work, for whoever may export it: the student and
-- the teacher or mentor get the same answer. student_style: the choice of the
-- student, apart from what the template or the setting names, since a style
-- confirmed for the faculty goes between the two. p_submission_id: the submission
-- the work follows (app.work_export_rules), NULL for a work that follows none.
-- not_found: another's or an unknown work, or a submission of another work.
CREATE FUNCTION app.work_chosen_citation_style(p_document_id text, p_submission_id uuid)
RETURNS TABLE (outcome text, citation_style text, student_style text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_at timestamptz;
BEGIN
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF p_submission_id IS NOT NULL THEN
    SELECT m.requested_at INTO v_at
      FROM app.submission_moments(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) m
     WHERE m.submission_id = p_submission_id;
    IF v_at IS NULL THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
      RETURN;
    END IF;
  END IF;
  RETURN QUERY SELECT 'found'::text, coalesce(
    institution.assignment_template_style(v_scope.institution_id, v_scope.assignment_id, v_at),
    settings.institution_chosen_citation_style(v_scope.institution_id, v_at)),
    institution.work_citation_style_choice_at(v_scope.assignment_id, v_scope.principal_id, v_at);
END
$$;
REVOKE ALL ON FUNCTION app.work_chosen_citation_style(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_chosen_citation_style(text, uuid) TO ductus_app;

-- 4. The student who holds the work chooses, or takes the choice back (NULL).
-- not_found: anybody else, the other members of a team included, and a work
-- that does not exist. conflict: a live submission of the work, or a template
-- or a setting that names the style. The document is held until the transaction
-- ends, as for the attachments (20261222230000), so no submission comes between
-- the question and the answer. The same choice again stores nothing.
CREATE FUNCTION app.set_work_citation_style(p_document_id text, p_style text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN 'not_found';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL OR v_scope.principal_id IS DISTINCT FROM v_actor.user_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
        IS DISTINCT FROM 'student' THEN
    RETURN 'not_found';
  END IF;
  IF p_style NOT IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.research_attachment_locked(v_scope.assignment_id, v_scope.principal_id)
     OR institution.assignment_template_style(v_scope.institution_id, v_scope.assignment_id, NULL) IS NOT NULL
     OR settings.institution_chosen_citation_style(v_scope.institution_id, NULL) IS NOT NULL THEN
    RETURN 'conflict';
  END IF;
  IF institution.work_citation_style_choice_at(v_scope.assignment_id, v_scope.principal_id, NULL)
     IS DISTINCT FROM p_style THEN
    INSERT INTO institution.work_citation_style_choice (institution_id, assignment_id, student_id, style)
    VALUES (v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id, p_style);
  END IF;
  RETURN 'saved';
END
$$;
REVOKE ALL ON FUNCTION app.set_work_citation_style(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_work_citation_style(text, text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.work_citation_style_choice'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.set_work_citation_style(text, text);
DROP FUNCTION app.work_chosen_citation_style(text, uuid);
DROP FUNCTION institution.work_citation_style_choice_at(uuid, uuid, timestamptz);
DROP TABLE institution.work_citation_style_choice;
DROP FUNCTION institution.refuse_work_citation_style_choice_change();
DROP FUNCTION settings.institution_chosen_citation_style(uuid, timestamptz);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
