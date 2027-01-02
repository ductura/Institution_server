-- migrate:up
-- ED-FAK-02: the citation styles Harvard and ISO 690 are styles of ours, so the
-- setting, a work template and a student's own choice may name them. Only the
-- lists of styles change: each function keeps its body but for the two names,
-- and the two columns that name a style accept them.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $$
DECLARE
  v_name text;
  v_old text;
  v_new text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'settings.institution_citation_style(uuid)',
    'settings.institution_citation_style(uuid,timestamp with time zone)',
    'settings.institution_chosen_citation_style(uuid,timestamp with time zone)',
    'app.publish_styled_work_template(text,integer,jsonb,jsonb,text)',
    'app.set_work_citation_style(text,text)']
  LOOP
    v_old := pg_catalog.pg_get_functiondef(v_name::regprocedure);
    v_new := pg_catalog.replace(v_old, '''vancouver'', ''fusnote''',
      '''vancouver'', ''harvard'', ''iso690'', ''fusnote''');
    IF v_new = v_old THEN
      RAISE EXCEPTION 'no list of citation styles in %', v_name;
    END IF;
    EXECUTE v_new;
  END LOOP;
END
$$;

-- The list only grows: the same constraint is put back with two more values.
ALTER TABLE institution.work_template_version
  -- squawk-ignore ban-drop-constraint
  DROP CONSTRAINT work_template_version_chosen_citation_style_check,
  ADD CONSTRAINT work_template_version_chosen_citation_style_check CHECK (
    chosen_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'harvard', 'iso690', 'fusnote')
  ) NOT VALID;
ALTER TABLE institution.work_template_version
  -- squawk-ignore constraint-missing-not-valid
  VALIDATE CONSTRAINT work_template_version_chosen_citation_style_check;

-- The list only grows: the same constraint is put back with two more values.
ALTER TABLE institution.work_citation_style_choice
  -- squawk-ignore ban-drop-constraint
  DROP CONSTRAINT work_citation_style_choice_style_check,
  ADD CONSTRAINT work_citation_style_choice_style_check CHECK (
    style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'harvard', 'iso690', 'fusnote')
  ) NOT VALID;
ALTER TABLE institution.work_citation_style_choice
  -- squawk-ignore constraint-missing-not-valid
  VALIDATE CONSTRAINT work_citation_style_choice_style_check;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). Fails
-- while a row names one of the two styles.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'settings.institution_citation_style(uuid)',
    'settings.institution_citation_style(uuid,timestamp with time zone)',
    'settings.institution_chosen_citation_style(uuid,timestamp with time zone)',
    'app.publish_styled_work_template(text,integer,jsonb,jsonb,text)',
    'app.set_work_citation_style(text,text)']
  LOOP
    EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef(v_name::regprocedure),
      '''harvard'', ''iso690'', ', '');
  END LOOP;
END
$$;

ALTER TABLE institution.work_template_version
  DROP CONSTRAINT work_template_version_chosen_citation_style_check,
  ADD CONSTRAINT work_template_version_chosen_citation_style_check CHECK (
    chosen_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
  );
ALTER TABLE institution.work_citation_style_choice
  DROP CONSTRAINT work_citation_style_choice_style_check,
  ADD CONSTRAINT work_citation_style_choice_style_check CHECK (
    style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')
  );

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, settings FROM ductus_identity;
RESET ROLE;
