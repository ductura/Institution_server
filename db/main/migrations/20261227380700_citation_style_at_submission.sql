-- migrate:up

-- ARH-E5: a submitted work keeps the citation style that held when it was
-- submitted (Daniel's decision, Ductus #2077, 2026-12-22). A later change of
-- the setting reaches back to no submitted version, neither for the student nor
-- for the teacher. A withdrawn or returned submission no longer holds, so the
-- work follows the current setting until the next submission, which again keeps
-- its own. Submitted before the institution first chose a style: 'fpzg', the
-- default of that time. What holds at the moment is the whole order of
-- 20261227380600 (template, institution, 'fpzg'); a template that can name a
-- style (step 1b) must be read at the same moment as the setting.

-- 1. When the live submission of a student's work was requested; null if there
-- is none. A team's work is submitted by its holder (20261224040000).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.live_submission_requested_at(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid
) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.requested_at
    FROM evidence.submission s
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.requested_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.live_submission_requested_at(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.live_submission_requested_at(uuid, uuid, uuid) TO ductus_identity;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- 2. The institution's style at a moment, or now if p_at is null. The history
-- is append-only (settings.change): the last change up to the moment names the
-- value; before the first change it is that change's old value. A value without
-- a history holds from its updated_at. What cannot be told is 'fpzg', the
-- style shown to everybody before the setting was applied, never a guess.
CREATE FUNCTION settings.institution_citation_style(p_institution_id uuid, p_at timestamptz) RETURNS text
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
        (SELECT h.new_value FROM history h WHERE h.changed_at <= p_at ORDER BY h.changed_at DESC, h.id DESC LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM history h) THEN
        (SELECT h.old_value FROM history h ORDER BY h.changed_at, h.id LIMIT 1)
      ELSE (SELECT s.value FROM stored s WHERE s.updated_at <= p_at)
    END #>> '{}' AS style
  )
  SELECT CASE WHEN c.style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
              THEN c.style ELSE 'fpzg' END
    FROM chosen c
$$;
REVOKE ALL ON FUNCTION settings.institution_citation_style(uuid, timestamptz) FROM PUBLIC;

-- 3. The style of one student's work on an assignment. Internal: the callers
-- below check the relation. A template adds its style in front of the
-- institution's once it can name one (step 1b; until then every version holds
-- 'fpzg' by its CHECK and nobody chose it), a course after that.
CREATE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(
    p_institution_id,
    app.live_submission_requested_at(p_institution_id, p_assignment_id, p_principal_id))
$$;
REVOKE ALL ON FUNCTION app.citation_style_of(uuid, uuid, uuid) FROM PUBLIC;

-- 4. The student of the assignment (course or mentorship) reads the style of
-- her own work; anybody else's assignment is ZD403, as a missing one.
CREATE OR REPLACE FUNCTION app.my_citation_style(p_assignment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN app.citation_style_of(v_actor.institution_id, p_assignment_id,
    app.my_submission_principal(p_assignment_id));
END
$$;

-- 5. The teacher or mentor of a work reads its style, by the same relation as
-- every read of a work (audit.reader_role). Null for any other document, so a
-- foreign one looks like a missing one. Only the style's name is returned; on
-- an assignment graded anonymously it says nothing the teacher does not
-- already read (the time of the submission), and never whose the work is.
CREATE OR REPLACE FUNCTION app.work_citation_style(p_document_id text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.assignment_id IS NULL
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN app.citation_style_of(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
END
$$;

-- 6. The answers without a moment have no caller left: only the two functions
-- replaced above called them, and only their owner could execute them.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.citation_style_of(uuid, uuid);
-- squawk-ignore ban-drop-function
DROP FUNCTION settings.institution_citation_style(uuid);

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The four functions of 20261227380600, word for word.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION settings.institution_citation_style(p_institution_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT v.value #>> '{}'
      FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = p_institution_id AND v.key = 'citation.style'
       AND v.value #>> '{}' IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
  ), 'fpzg')
$$;
REVOKE ALL ON FUNCTION settings.institution_citation_style(uuid) FROM PUBLIC;

CREATE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(p_institution_id)
$$;
REVOKE ALL ON FUNCTION app.citation_style_of(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.my_citation_style(p_assignment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN app.citation_style_of(v_actor.institution_id, p_assignment_id);
END
$$;

CREATE OR REPLACE FUNCTION app.work_citation_style(p_document_id text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.assignment_id IS NULL
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN app.citation_style_of(v_scope.institution_id, v_scope.assignment_id);
END
$$;
DROP FUNCTION app.citation_style_of(uuid, uuid, uuid);
DROP FUNCTION settings.institution_citation_style(uuid, timestamptz);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.live_submission_requested_at(uuid, uuid, uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;
