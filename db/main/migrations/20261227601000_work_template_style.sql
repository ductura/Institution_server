-- migrate:up

-- ARH-E5, step 1b: a work template may name the citation style, one of the six
-- the setting citation.style knows, or leave it to the institution. A style the
-- template names goes in front of the setting for every assignment pinned to
-- that version (app.citation_style_of, 20261227600000).
--
-- The column citation_style of the versions stays 'fpzg' as it was: nobody
-- chose it, it was the only value the CHECK allowed, and versions are
-- immutable. What an administrator chose goes to a new column, where NULL says
-- "the institution's style". So every version stored so far inherits, and the
-- first read and publish of a template keep answering as they did.
--
-- One source of truth: of the two columns only chosen_citation_style is read for
-- the style of a work.
-- No style is resolved from citation_style: it only fills the field of the first
-- routes (app.read_work_template, app.publish_work_template and
-- app.read_assignment_template), which can say nothing but 'fpzg'. The column
-- goes, in a migration of its own, once the web uses the second routes and the
-- first ones are retired.
--
--   institution.work_template_version.chosen_citation_style  the style chosen, NULL inherits
--   app.read_styled_work_template, app.publish_styled_work_template
--                                                            the administrator's read and publish
--                                                            with the chosen style
--
-- The style is the one in force now, for submitted works too: a pinned assignment
-- follows its pinned version, any other the setting. No moment of submission is
-- looked up; whether a submitted work should keep its style is a separate decision.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.work_template_version
  ADD COLUMN chosen_citation_style text
    CHECK (chosen_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote'));

-- 1. The style the pinned template of an assignment names. Null: no template, or
-- one that leaves the style to the institution.
CREATE FUNCTION institution.assignment_template_style(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.chosen_citation_style
    FROM institution.assignment_template_pin p
    JOIN institution.work_template_version t
      ON t.institution_id = p.institution_id AND t.work_type = p.work_type AND t.version = p.template_version
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = p_institution_id
$$;

-- The template first, then the institution's setting, which ends in 'fpzg'.
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(
    institution.assignment_template_style(p_institution_id, p_assignment_id),
    settings.institution_citation_style(p_institution_id))
$$;

-- 2. The administrator adds the next version of one work type. The checks both
-- publishes share: who asks, the input, and that nobody published in between.
-- The institution row is locked, so versions are numbered without gaps. Each
-- publish writes its own row, so the guard over administrators' writes (429)
-- reads the write in the function the server calls.
CREATE FUNCTION institution.check_next_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_style_allowed boolean
) RETURNS TABLE (by_user uuid, for_institution uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO by_user, for_institution FROM app.current_actor() a;
  IF by_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_style_allowed IS NOT TRUE
     OR NOT institution.is_work_template_title_page(p_title_page)
     OR NOT institution.is_work_template_sections(p_sections) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.institution i WHERE i.id = for_institution FOR UPDATE;
  IF p_expected_version <> (SELECT coalesce(max(t.version), 0)
                              FROM institution.work_template_version t
                             WHERE t.institution_id = for_institution AND t.work_type = p_work_type) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEXT;
END
$$;

-- The first publish takes the style over from the version before, so a client
-- that knows only this one does not drop a style chosen through the second.
CREATE OR REPLACE FUNCTION app.publish_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_next record;
BEGIN
  SELECT n.by_user, n.for_institution INTO STRICT v_next
    FROM institution.check_next_work_template(
      p_work_type, p_expected_version, p_title_page, p_sections, p_citation_style IS NOT DISTINCT FROM 'fpzg') n;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, chosen_citation_style, created_by)
  VALUES (v_next.for_institution, p_work_type, p_expected_version + 1, p_title_page, p_sections, 'fpzg',
          (SELECT t.chosen_citation_style
             FROM institution.work_template_version t
            WHERE t.institution_id = v_next.for_institution AND t.work_type = p_work_type
              AND t.version = p_expected_version),
          v_next.by_user);
  RETURN p_expected_version + 1;
END
$$;

CREATE FUNCTION app.publish_styled_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_next record;
BEGIN
  SELECT n.by_user, n.for_institution INTO STRICT v_next
    FROM institution.check_next_work_template(
      p_work_type, p_expected_version, p_title_page, p_sections,
      p_citation_style IS NULL
        OR p_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')) n;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, chosen_citation_style, created_by)
  VALUES (v_next.for_institution, p_work_type, p_expected_version + 1, p_title_page, p_sections, 'fpzg',
          p_citation_style, v_next.by_user);
  RETURN p_expected_version + 1;
END
$$;

-- 3. The versions of one work type with the style chosen in each, in ascending
-- order, for an administrator of the institution.
CREATE FUNCTION app.read_styled_work_template(p_work_type text)
RETURNS TABLE (
  version integer, title_page jsonb, sections jsonb, citation_style text, created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT t.version, t.title_page, t.sections, t.chosen_citation_style, t.created_at
      FROM institution.work_template_version t
     WHERE t.institution_id = v_institution AND t.work_type = p_work_type
     ORDER BY t.version;
END
$$;

REVOKE ALL ON FUNCTION institution.assignment_template_style(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.check_next_work_template(text, integer, jsonb, jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_styled_work_template(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.read_styled_work_template(text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_styled_work_template(text);
DROP FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text);
CREATE OR REPLACE FUNCTION app.publish_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_latest integer;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_citation_style IS DISTINCT FROM 'fpzg'
     OR NOT institution.is_work_template_title_page(p_title_page)
     OR NOT institution.is_work_template_sections(p_sections) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.institution i WHERE i.id = v_institution FOR UPDATE;
  SELECT coalesce(max(t.version), 0) INTO v_latest
    FROM institution.work_template_version t
   WHERE t.institution_id = v_institution AND t.work_type = p_work_type;
  IF v_latest <> p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, created_by)
  VALUES (v_institution, p_work_type, v_latest + 1, p_title_page, p_sections, p_citation_style, v_user);
  RETURN v_latest + 1;
END
$$;
DROP FUNCTION institution.check_next_work_template(text, integer, jsonb, jsonb, boolean);
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(p_institution_id)
$$;
DROP FUNCTION institution.assignment_template_style(uuid, uuid);
ALTER TABLE institution.work_template_version DROP COLUMN chosen_citation_style;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
