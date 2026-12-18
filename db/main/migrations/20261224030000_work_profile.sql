-- migrate:up
-- SRV-RAD-PROFIL-MIGRACIJA (ED-OGL-2, Lab-editor BLOK Ductus#2074
-- c.7821926002; design confirmed by the orchestrator c.7823297797): the data
-- and profile of a student's work for the dialog "Podaci i profil rada".
--
--   institution.work_profile       the title and author of the cover, the
--                                  academic kind of the work, the structure
--                                  pattern and the export settings; forced
--                                  RLS, one row per work (assignment, student)
--   institution.work_profile_of    the profile of one work, for its student
--                                  and for a reader of the work (C-23)
--   institution.save_work_profile  the student changes fields of the own work
--
-- The rules profile of the work (unit, another faculty's Lekta profile, or
-- none) has one source, institution.work_rules_choice: this table holds no
-- profile id. Both functions return that choice beside the profile, and a
-- patch of "rules" stores it through institution.save_work_rules_choice. A
-- changed rules choice clears the export settings (null: the defaults of the
-- new profile), unless the same patch gives new ones; the trigger
-- work_rules_choice_clears_export does it for every change, also one through
-- the rules route (student.work-rules.put). The database checks only the
-- shape of a profile id: whether it names a profile of the Lekta catalogue is
-- the server's check (LEKTA_PROFILE_IDS), on this route as on the rules route.
--
-- Only the student of the work writes (work_source_access = 'student'); a
-- teacher or mentor of the work only reads (work_source_access = 'reader'),
-- as the rules choice is the student's (Daniel 9. 12.). A reader gets no
-- rules choice (null), as student.work-rules.get serves it to the student
-- alone. As a reader's read of the sources of a work (work_sources), this
-- read holds no text of the work and writes no access log entry (PRODUCT §5
-- rule 17 is about reading the content). Nothing here reads or
-- writes the text of the work: a patch never touches the document. The
-- institution and the caller come from the session, the work from the path.
-- Errors carry no input: ZD401 no session, ZD403 no relation (one answer,
-- also for an unknown or foreign assignment or student), ZD422 invalid input.
--
-- kind follows the prototype's list (dotgithub prototipovi/editor/rules.js,
-- KIND): graduate, final, doctoral, specialist, seminar, project, article;
-- null while it is not set. pattern is 'auto' or the id of a structure (the
-- slug shape of a Lekta profile id). export_settings is an object of at most
-- 8 KiB the server does not interpret; null means the profile's defaults.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.work_profile (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  title text CHECK (char_length(title) BETWEEN 1 AND 300),
  author text CHECK (char_length(author) BETWEEN 1 AND 200),
  kind text CHECK (kind IN ('graduate', 'final', 'doctoral', 'specialist', 'seminar', 'project', 'article')),
  pattern text NOT NULL DEFAULT 'auto'
    CHECK (pattern = 'auto' OR (char_length(pattern) <= 120 AND pattern ~ '^[a-z0-9]+(-[a-z0-9]+)*$')),
  export_settings jsonb
    CHECK (jsonb_typeof(export_settings) = 'object' AND octet_length(export_settings::text) <= 8192),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (assignment_id, student_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_profile_student_idx ON institution.work_profile (student_id);

ALTER TABLE institution.work_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_profile FORCE ROW LEVEL SECURITY;
CREATE POLICY work_profile_owner ON institution.work_profile TO ductus_identity
  USING (true) WITH CHECK (true);

-- The row of one work with the rules choice beside it. Private to the owner:
-- the callers below check the relation first.
CREATE FUNCTION institution.work_profile_row(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.title, p.author, p.kind, coalesce(p.pattern, 'auto'), p.export_settings,
         coalesce(c.mode, 'unit'), c.profile_id
    FROM (SELECT 1) AS one
    LEFT JOIN institution.work_profile p
      ON p.assignment_id = p_assignment_id AND p.student_id = p_student_id
    LEFT JOIN institution.work_rules_choice c
      ON c.assignment_id = p_assignment_id AND c.student_id = p_student_id
$$;

-- The student reads the own work (p_student_id = the caller); a reader of the
-- work (a teacher of the course or the mentor) reads the student's.
CREATE FUNCTION institution.work_profile_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access text;
BEGIN
  PERFORM institution.require_actor();
  v_access := institution.work_source_access(p_assignment_id, p_student_id);
  IF v_access IS NULL OR v_access NOT IN ('student', 'reader') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT r.title, r.author, r.kind, r.pattern, r.export_settings,
           CASE WHEN v_access = 'student' THEN r.rules_mode END,
           CASE WHEN v_access = 'student' THEN r.rules_profile_id END
      FROM institution.work_profile_row(p_assignment_id, p_student_id) r;
END
$$;

-- A changed rules choice of a work clears its export settings, whichever
-- route changed it. Owner-only: no role executes it directly.
CREATE FUNCTION institution.work_rules_choice_clears_export() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.mode = 'unit' AND NEW.profile_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.mode IS NOT DISTINCT FROM OLD.mode
     AND NEW.profile_id IS NOT DISTINCT FROM OLD.profile_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.work_profile w SET export_settings = NULL, updated_at = clock_timestamp()
   WHERE w.assignment_id = NEW.assignment_id AND w.student_id = NEW.student_id
     AND w.export_settings IS NOT NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER work_rules_choice_clears_export
  AFTER INSERT OR UPDATE ON institution.work_rules_choice
  FOR EACH ROW EXECUTE FUNCTION institution.work_rules_choice_clears_export();

-- p_patch names only the fields to change: title, author, kind, pattern,
-- exportSettings (JSON null clears each) and rules ({mode, profileId}, as
-- institution.save_work_rules_choice takes them). Any other key, a field of
-- the wrong type or an empty patch is ZD422.
CREATE FUNCTION institution.save_work_profile(p_assignment_id uuid, p_patch jsonb)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_old record;
  v_rules_changed boolean := false;
  v_title text;
  v_author text;
  v_kind text;
  v_pattern text;
  v_export jsonb;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_patch) = 'object'
                                                     THEN p_patch ELSE '{}'::jsonb END) k
                 WHERE k NOT IN ('title', 'author', 'kind', 'pattern', 'exportSettings', 'rules'))
     OR jsonb_typeof(p_patch->'title') NOT IN ('string', 'null')
     OR jsonb_typeof(p_patch->'author') NOT IN ('string', 'null')
     OR jsonb_typeof(p_patch->'kind') NOT IN ('string', 'null')
     OR jsonb_typeof(p_patch->'pattern') NOT IN ('string')
     OR jsonb_typeof(p_patch->'exportSettings') NOT IN ('object', 'null')
     OR jsonb_typeof(p_patch->'rules') NOT IN ('object')
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_patch->'rules') = 'object'
                                                     THEN p_patch->'rules' ELSE '{}'::jsonb END) k
                 WHERE k NOT IN ('mode', 'profileId'))
     OR jsonb_typeof(p_patch->'rules'->'mode') NOT IN ('string')
     OR (p_patch ? 'rules' AND NOT (p_patch->'rules') ? 'mode')
     OR jsonb_typeof(p_patch->'rules'->'profileId') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT * INTO v_old FROM institution.work_profile_row(p_assignment_id, v_user);

  IF p_patch ? 'rules' THEN
    v_rules_changed := (p_patch->'rules'->>'mode') IS DISTINCT FROM v_old.rules_mode
      OR (p_patch->'rules'->>'profileId') IS DISTINCT FROM v_old.rules_profile_id;
    IF v_rules_changed THEN
      -- Same relation check and validation as the rules route (ZD422 on a bad pair).
      PERFORM institution.save_work_rules_choice(p_assignment_id, p_patch->'rules'->>'mode',
                                                 p_patch->'rules'->>'profileId');
    END IF;
  END IF;

  v_title := CASE WHEN p_patch ? 'title' THEN p_patch->>'title' ELSE v_old.title END;
  v_author := CASE WHEN p_patch ? 'author' THEN p_patch->>'author' ELSE v_old.author END;
  v_kind := CASE WHEN p_patch ? 'kind' THEN p_patch->>'kind' ELSE v_old.kind END;
  v_pattern := CASE WHEN p_patch ? 'pattern' THEN p_patch->>'pattern' ELSE v_old.pattern END;
  v_export := CASE WHEN p_patch ? 'exportSettings' THEN nullif(p_patch->'exportSettings', 'null'::jsonb)
                   WHEN v_rules_changed THEN NULL
                   ELSE v_old.export_settings END;

  -- On conflict only the fields the patch names, against the row as it stands
  -- now: a concurrent patch or a rules change that cleared the export settings
  -- is not overwritten with what this call read before.
  INSERT INTO institution.work_profile AS w
         (institution_id, assignment_id, student_id, title, author, kind, pattern, export_settings)
  VALUES (v_institution, p_assignment_id, v_user, v_title, v_author, v_kind, v_pattern, v_export)
  ON CONFLICT (assignment_id, student_id) DO UPDATE
    SET title = CASE WHEN p_patch ? 'title' THEN excluded.title ELSE w.title END,
        author = CASE WHEN p_patch ? 'author' THEN excluded.author ELSE w.author END,
        kind = CASE WHEN p_patch ? 'kind' THEN excluded.kind ELSE w.kind END,
        pattern = CASE WHEN p_patch ? 'pattern' THEN excluded.pattern ELSE w.pattern END,
        export_settings = CASE WHEN p_patch ? 'exportSettings' OR v_rules_changed
                               THEN excluded.export_settings ELSE w.export_settings END,
        updated_at = clock_timestamp();

  RETURN QUERY SELECT * FROM institution.work_profile_row(p_assignment_id, v_user);
EXCEPTION WHEN check_violation OR not_null_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

REVOKE ALL ON FUNCTION institution.work_profile_row(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_rules_choice_clears_export() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_profile_of(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.save_work_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.work_profile_of(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.save_work_profile(uuid, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.save_work_profile(uuid, jsonb);
DROP FUNCTION institution.work_profile_of(uuid, uuid);
DROP FUNCTION institution.work_profile_row(uuid, uuid);
DROP TRIGGER work_rules_choice_clears_export ON institution.work_rules_choice;
DROP FUNCTION institution.work_rules_choice_clears_export();
DROP TABLE institution.work_profile;
