-- migrate:up
-- AI-RAZINE-FAKULTET-SRV, step 1 (Daniel 18. 12. 2026.: the faculty defines its
-- own AI levels; contract docs/contracts/ai-levels-v1.md). A level is a named
-- mapping onto the AI rules the system already enforces: one ai_policy and,
-- optionally, a subset of the purpose catalogue. Its three flags only describe
-- the level in this step; nothing enforces them (a separate task). D-175
-- stands: the faculty's levels are what a course may choose from, never a cap
-- the faculty rule puts on a course.
--
--   institution.ai_level        the institution's levels. No row: the
--                               institution uses the default template (the
--                               three current policies). The first write of an
--                               administrator stores the template first.
--   audit.ai_level_event        append-only trail: template, create, rename,
--                               retire, with the administrator and the time.
--   app.ai_levels()             the levels, for a teacher or an administrator
--                               in force at the institution.
--   app.ai_level_create(...)    an administrator adds a level; returns whether
--                               it is new. The same level again is false, a
--                               different one under a used key ZD409.
--   app.ai_level_rename(...)    an administrator changes the names and
--                               descriptions; the mapping never changes.
--   app.ai_level_retire(text)   an administrator retires a level; the last
--                               level in use is never retired (ZD409).
--
-- The mapping (ai_policy, ai_purposes, purpose_catalog_version and the three
-- flags) is fixed when the level is stored: a trigger refuses any change to it,
-- and a level is never deleted. A course choosing a level is step 3.
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD404 no such
-- level, ZD409 conflict, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A description shown to students: 1 to 1000 characters, line breaks allowed,
-- no other control or invisible formatting character, at least one visible one.
CREATE FUNCTION institution.is_level_description(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT length(p_text) BETWEEN 1 AND 1000
     AND p_text !~ '[\x0001-\x0009\x000B-\x001F\x007F-\x009F\x00AD\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB]'
     AND p_text ~ '[^\s\x00A0\x034F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\U000E0000-\U000E0FFF]'
$$;

-- No element twice.
CREATE FUNCTION institution.is_distinct_set(p_items text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT cardinality(p_items) = (SELECT count(DISTINCT i) FROM unnest(p_items) i) $$;

CREATE TABLE institution.ai_level (
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{0,39}$'),
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 1 AND 32),
  name_hr text NOT NULL CHECK (institution.is_plain_label(name_hr) AND length(name_hr) <= 80),
  name_en text NOT NULL CHECK (institution.is_plain_label(name_en) AND length(name_en) <= 80),
  description_hr text NOT NULL CHECK (institution.is_level_description(description_hr)),
  description_en text NOT NULL CHECK (institution.is_level_description(description_en)),
  ai_policy text NOT NULL CHECK (institution.ai_policy_rank(ai_policy) IS NOT NULL),
  -- NULL: the level does not narrow the purposes; the assignment decides.
  ai_purposes text[] CHECK (coalesce(array_ndims(ai_purposes), 1) = 1),
  purpose_catalog_version integer NOT NULL CHECK (institution.purpose_catalog_keys(purpose_catalog_version) IS NOT NULL),
  lekta_allowed boolean NOT NULL,
  ai_text_with_declaration boolean NOT NULL,
  declaration_required boolean NOT NULL,
  template boolean NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_by uuid,
  retired_at timestamptz,
  PRIMARY KEY (institution_id, key),
  UNIQUE (institution_id, sort_order),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (retired_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK ((retired_by IS NULL) = (retired_at IS NULL)),
  CHECK (ai_purposes IS NULL OR (ai_purposes <@ institution.purpose_catalog_keys(purpose_catalog_version)
                                 AND institution.is_distinct_set(ai_purposes))),
  -- prohibited allows no purpose and no AI text; any other policy allows at
  -- least one purpose when it names them.
  CHECK (CASE WHEN ai_policy = 'prohibited'
              THEN coalesce(cardinality(ai_purposes), 0) = 0 AND NOT ai_text_with_declaration
              ELSE ai_purposes IS NULL OR cardinality(ai_purposes) > 0 END)
);
CREATE INDEX ai_level_created_by_idx ON institution.ai_level (created_by, institution_id);
CREATE INDEX ai_level_retired_by_idx ON institution.ai_level (retired_by, institution_id);
ALTER TABLE institution.ai_level ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.ai_level FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_level_owner ON institution.ai_level TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.ai_level FROM PUBLIC, ductus_app, ductus_auth;

-- The mapping and the identity of a level never change; a level is never deleted.
CREATE FUNCTION institution.ai_level_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE'
     OR (NEW.institution_id, NEW.key, NEW.sort_order, NEW.ai_policy, NEW.ai_purposes, NEW.purpose_catalog_version,
         NEW.lekta_allowed, NEW.ai_text_with_declaration, NEW.declaration_required, NEW.template,
         NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.institution_id, OLD.key, OLD.sort_order, OLD.ai_policy, OLD.ai_purposes, OLD.purpose_catalog_version,
         OLD.lekta_allowed, OLD.ai_text_with_declaration, OLD.declaration_required, OLD.template,
         OLD.created_by, OLD.created_at)
     OR (OLD.retired_at IS NOT NULL AND (NEW.retired_at, NEW.retired_by) IS DISTINCT FROM (OLD.retired_at, OLD.retired_by)) THEN
    RAISE EXCEPTION 'an AI level keeps its mapping' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ai_level_fixed BEFORE UPDATE OR DELETE ON institution.ai_level
  FOR EACH ROW EXECUTE FUNCTION institution.ai_level_fixed();
CREATE TRIGGER ai_level_no_truncate BEFORE TRUNCATE ON institution.ai_level
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

CREATE TABLE audit.ai_level_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  level_key text NOT NULL,
  action text NOT NULL CHECK (action IN ('template', 'create', 'rename', 'retire')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (institution_id, level_key) REFERENCES institution.ai_level (institution_id, key),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX ai_level_event_level_idx ON audit.ai_level_event (institution_id, level_key, occurred_at);
CREATE INDEX ai_level_event_actor_idx ON audit.ai_level_event (actor_id, institution_id);
CREATE TRIGGER ai_level_event_append_only BEFORE UPDATE OR DELETE ON audit.ai_level_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER ai_level_event_no_truncate BEFORE TRUNCATE ON audit.ai_level_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.ai_level_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.ai_level_event FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_level_event_owner ON audit.ai_level_event TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.ai_level_event FROM PUBLIC, ductus_app, ductus_auth;

-- The default template: the three policies a course has today, in their order.
-- The purposes stay with the assignment (NULL); no declaration is required by
-- default, as for an assignment today (20261214110000).
CREATE FUNCTION institution.ai_level_template() RETURNS TABLE (
  key text, sort_order smallint, name_hr text, name_en text, description_hr text, description_en text,
  ai_policy text, lekta_allowed boolean, ai_text_with_declaration boolean, declaration_required boolean
)
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  VALUES
    ('prohibited', 1::smallint, 'AI pomoć nije dopuštena', 'AI help is not allowed',
     'U ovom kolegiju AI pomoć pri pisanju nije dopuštena.',
     'AI help with writing is not allowed in this course.', 'prohibited', true, false, false),
    ('partially_allowed', 2::smallint, 'AI pomoć je djelomično dopuštena', 'AI help is partly allowed',
     'AI pomoć je dopuštena samo za uporabe koje zadatak navodi.',
     'AI help is allowed only for the uses the assignment lists.', 'partially_allowed', true, false, false),
    ('encouraged', 3::smallint, 'AI pomoć se potiče', 'AI help is encouraged',
     'AI pomoć se potiče uz pravila kolegija i zadatka.',
     'AI help is encouraged within the rules of the course and the assignment.', 'encouraged', true, true, false)
$$;

-- The caller's institution and user when the caller holds, in force, one of
-- the given roles there; ZD401 or ZD403 otherwise.
CREATE FUNCTION institution.ai_level_actor(p_roles text[], OUT institution_id uuid, OUT user_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = ANY (p_roles)
     AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  institution_id := v_actor.institution_id;
  user_id := v_actor.user_id;
END
$$;

-- An administrator's write: one at a time per institution; the template is
-- stored first while the institution has no level of its own.
CREATE FUNCTION institution.ai_level_admin_write(OUT institution_id uuid, OUT user_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  SELECT a.institution_id, a.user_id INTO institution_id, user_id
    FROM institution.ai_level_actor(ARRAY['admin']) a;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ai_level:' || institution_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM institution.ai_level l WHERE l.institution_id = ai_level_admin_write.institution_id) THEN
    INSERT INTO institution.ai_level (institution_id, key, sort_order, name_hr, name_en, description_hr, description_en,
                                      ai_policy, ai_purposes, purpose_catalog_version, lekta_allowed,
                                      ai_text_with_declaration, declaration_required, template, created_by)
    SELECT ai_level_admin_write.institution_id, t.key, t.sort_order, t.name_hr, t.name_en, t.description_hr,
           t.description_en, t.ai_policy, NULL, 2, t.lekta_allowed, t.ai_text_with_declaration,
           t.declaration_required, true, ai_level_admin_write.user_id
      FROM institution.ai_level_template() t;
    INSERT INTO audit.ai_level_event (institution_id, level_key, action, actor_id)
    SELECT ai_level_admin_write.institution_id, t.key, 'template', ai_level_admin_write.user_id
      FROM institution.ai_level_template() t ORDER BY t.sort_order;
  END IF;
END
$$;

CREATE FUNCTION app.ai_levels() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT a.institution_id INTO v_institution FROM institution.ai_level_actor(ARRAY['teacher', 'admin']) a;
  IF EXISTS (SELECT 1 FROM institution.ai_level l WHERE l.institution_id = v_institution) THEN
    RETURN (SELECT jsonb_agg(jsonb_build_object(
              'key', l.key, 'nameHr', l.name_hr, 'nameEn', l.name_en,
              'descriptionHr', l.description_hr, 'descriptionEn', l.description_en,
              'aiPolicy', l.ai_policy, 'aiPurposes', to_jsonb(l.ai_purposes),
              'purposeCatalogVersion', l.purpose_catalog_version, 'lektaAllowed', l.lekta_allowed,
              'aiTextWithDeclaration', l.ai_text_with_declaration, 'declarationRequired', l.declaration_required,
              'template', l.template, 'retiredAt', l.retired_at) ORDER BY l.sort_order)
              FROM institution.ai_level l WHERE l.institution_id = v_institution);
  END IF;
  RETURN (SELECT jsonb_agg(jsonb_build_object(
            'key', t.key, 'nameHr', t.name_hr, 'nameEn', t.name_en,
            'descriptionHr', t.description_hr, 'descriptionEn', t.description_en,
            'aiPolicy', t.ai_policy, 'aiPurposes', NULL, 'purposeCatalogVersion', 2,
            'lektaAllowed', t.lekta_allowed, 'aiTextWithDeclaration', t.ai_text_with_declaration,
            'declarationRequired', t.declaration_required, 'template', true, 'retiredAt', NULL) ORDER BY t.sort_order)
            FROM institution.ai_level_template() t);
END
$$;

CREATE FUNCTION app.ai_level_create(
  p_key text, p_name_hr text, p_name_en text, p_description_hr text, p_description_en text,
  p_ai_policy text, p_ai_purposes text[], p_lekta_allowed boolean, p_ai_text_with_declaration boolean,
  p_declaration_required boolean
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_writer record;
  v_old institution.ai_level;
  v_purposes text[] := (SELECT array_agg(p ORDER BY p) FROM unnest(p_ai_purposes) p);
  v_position smallint;
BEGIN
  SELECT * INTO v_writer FROM institution.ai_level_admin_write();
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       p_key ~ '^[a-z][a-z0-9_-]{0,39}$'
       AND institution.is_plain_label(p_name_hr) AND length(p_name_hr) <= 80
       AND institution.is_plain_label(p_name_en) AND length(p_name_en) <= 80
       AND institution.is_level_description(p_description_hr)
       AND institution.is_level_description(p_description_en)
       AND institution.ai_policy_rank(p_ai_policy) IS NOT NULL
       AND p_lekta_allowed IS NOT NULL AND p_ai_text_with_declaration IS NOT NULL
       AND p_declaration_required IS NOT NULL
       AND coalesce(array_ndims(p_ai_purposes), 1) = 1
       AND (p_ai_purposes IS NULL OR (p_ai_purposes <@ institution.purpose_catalog_keys(2)
            AND institution.is_distinct_set(p_ai_purposes)))
       AND CASE WHEN p_ai_policy = 'prohibited'
                THEN coalesce(cardinality(p_ai_purposes), 0) = 0 AND NOT p_ai_text_with_declaration
                ELSE p_ai_purposes IS NULL OR cardinality(p_ai_purposes) > 0 END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_ai_policy = 'prohibited' THEN
    v_purposes := NULL;
  END IF;
  SELECT * INTO v_old FROM institution.ai_level l
   WHERE l.institution_id = v_writer.institution_id AND l.key = p_key;
  IF FOUND THEN
    IF (v_old.name_hr, v_old.name_en, v_old.description_hr, v_old.description_en, v_old.ai_policy,
        v_old.ai_purposes, v_old.lekta_allowed, v_old.ai_text_with_declaration, v_old.declaration_required,
        v_old.retired_at IS NULL)
       IS DISTINCT FROM
       (p_name_hr, p_name_en, p_description_hr, p_description_en, p_ai_policy, v_purposes,
        p_lekta_allowed, p_ai_text_with_declaration, p_declaration_required, true) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN false;
  END IF;
  SELECT coalesce(max(l.sort_order), 0) + 1 INTO v_position
    FROM institution.ai_level l WHERE l.institution_id = v_writer.institution_id;
  IF v_position > 32 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.ai_level (institution_id, key, sort_order, name_hr, name_en, description_hr, description_en,
                                    ai_policy, ai_purposes, purpose_catalog_version, lekta_allowed,
                                    ai_text_with_declaration, declaration_required, template, created_by)
  VALUES (v_writer.institution_id, p_key, v_position, p_name_hr, p_name_en, p_description_hr, p_description_en,
          p_ai_policy, v_purposes, 2, p_lekta_allowed, p_ai_text_with_declaration, p_declaration_required,
          false, v_writer.user_id);
  INSERT INTO audit.ai_level_event (institution_id, level_key, action, actor_id)
  VALUES (v_writer.institution_id, p_key, 'create', v_writer.user_id);
  RETURN true;
END
$$;

CREATE FUNCTION app.ai_level_rename(
  p_key text, p_name_hr text, p_name_en text, p_description_hr text, p_description_en text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_writer record;
  v_old institution.ai_level;
BEGIN
  IF NOT coalesce(
       institution.is_plain_label(p_name_hr) AND length(p_name_hr) <= 80
       AND institution.is_plain_label(p_name_en) AND length(p_name_en) <= 80
       AND institution.is_level_description(p_description_hr)
       AND institution.is_level_description(p_description_en),
       false) THEN
    SELECT * INTO v_writer FROM institution.ai_level_actor(ARRAY['admin']);
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_writer FROM institution.ai_level_admin_write();
  SELECT * INTO v_old FROM institution.ai_level l
   WHERE l.institution_id = v_writer.institution_id AND l.key = p_key
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF (v_old.name_hr, v_old.name_en, v_old.description_hr, v_old.description_en)
     = (p_name_hr, p_name_en, p_description_hr, p_description_en) THEN
    RETURN false;
  END IF;
  UPDATE institution.ai_level l
     SET name_hr = p_name_hr, name_en = p_name_en, description_hr = p_description_hr,
         description_en = p_description_en
   WHERE l.institution_id = v_writer.institution_id AND l.key = p_key;
  INSERT INTO audit.ai_level_event (institution_id, level_key, action, actor_id)
  VALUES (v_writer.institution_id, p_key, 'rename', v_writer.user_id);
  RETURN true;
END
$$;

CREATE FUNCTION app.ai_level_retire(p_key text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_writer record;
  v_old institution.ai_level;
BEGIN
  SELECT * INTO v_writer FROM institution.ai_level_admin_write();
  SELECT * INTO v_old FROM institution.ai_level l
   WHERE l.institution_id = v_writer.institution_id AND l.key = p_key
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_old.retired_at IS NOT NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.ai_level l
                  WHERE l.institution_id = v_writer.institution_id AND l.key <> p_key AND l.retired_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.ai_level l
     SET retired_at = pg_catalog.clock_timestamp(), retired_by = v_writer.user_id
   WHERE l.institution_id = v_writer.institution_id AND l.key = p_key;
  INSERT INTO audit.ai_level_event (institution_id, level_key, action, actor_id)
  VALUES (v_writer.institution_id, p_key, 'retire', v_writer.user_id);
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION institution.is_level_description(text), institution.is_distinct_set(text[]),
  institution.ai_level_fixed(),
  institution.ai_level_template(), institution.ai_level_actor(text[]), institution.ai_level_admin_write(),
  app.ai_levels(), app.ai_level_create(text, text, text, text, text, text, text[], boolean, boolean, boolean),
  app.ai_level_rename(text, text, text, text, text), app.ai_level_retire(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_levels(),
  app.ai_level_create(text, text, text, text, text, text, text[], boolean, boolean, boolean),
  app.ai_level_rename(text, text, text, text, text), app.ai_level_retire(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.ai_level_retire(text);
DROP FUNCTION app.ai_level_rename(text, text, text, text, text);
DROP FUNCTION app.ai_level_create(text, text, text, text, text, text, text[], boolean, boolean, boolean);
DROP FUNCTION app.ai_levels();
DROP FUNCTION institution.ai_level_admin_write();
DROP FUNCTION institution.ai_level_actor(text[]);
DROP FUNCTION institution.ai_level_template();
DROP TABLE audit.ai_level_event;
DROP TABLE institution.ai_level;
DROP FUNCTION institution.ai_level_fixed();
DROP FUNCTION institution.is_distinct_set(text[]);
DROP FUNCTION institution.is_level_description(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;
