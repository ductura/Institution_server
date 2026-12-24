-- migrate:up
-- FAK-3-SRV, part 2c (attack plan Ductus#2098, 9.15 to 9.19): what a submission records of its
-- guidelines, and the export settings of a work when its guidelines change by themselves.
--
--   evidence.submission_request.rules_origin  student, institution, faculty or none
--   evidence.submission_request.rules_reason  why there are none; not_computed: the function that
--                       names them failed at the click. The submission is written all the same, with
--                       no profile. Both null: written before this migration
--   app.work_rules_at    what the click records; takes the place of app.work_rules_profile
--   app.my_submitted_rules_origin  both for the student of the assignment, of the submission that
--                       holds. No reader of a teacher has them: the origin tells that the student
--                       chose (O7)
--   institution.work_profile.export_profile_id  the guidelines the export settings were saved under
--
-- rules_source stays `click` for a failed one, so the server before this migration still reads the
-- record: no profile, general rules. Export settings saved under other guidelines are kept but not
-- given: the defaults of the guidelines of now hold, as when the student changes the choice. The
-- text of a work, its versions and its evidence are not touched.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked below.
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_rules_at(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (profile_id text, origin text, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.profile_id, r.source, r.reason
    FROM institution.assignment a
    CROSS JOIN LATERAL institution.work_rules_of(a.id, p_principal_id) r
   WHERE a.id = p_assignment_id AND a.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION app.work_rules_at(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_rules_at(uuid, uuid, uuid) TO ductus_evidence;

ALTER TABLE institution.work_profile ADD COLUMN export_profile_id text;

-- The settings saved so far: the profile the work followed until 20261227830000.
UPDATE institution.work_profile p
   SET export_profile_id = CASE coalesce(c.mode, 'unit')
         WHEN 'other' THEN c.profile_id
         WHEN 'unit' THEN (
           SELECT CASE WHEN jsonb_typeof(v.value) = 'string' THEN v.value #>> '{}' END
             FROM settings.value v
            WHERE v.level = 'institution' AND v.institution_id = p.institution_id AND v.key = 'lekta.profile')
       END
  FROM institution.work_profile q
  LEFT JOIN institution.work_rules_choice c ON c.assignment_id = q.assignment_id AND c.student_id = q.student_id
 WHERE q.assignment_id = p.assignment_id AND q.student_id = p.student_id AND p.export_settings IS NOT NULL;

CREATE OR REPLACE FUNCTION institution.work_profile_row(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (title text, author text, kind text, pattern text, export_settings jsonb,
               rules_mode text, rules_profile_id text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.title, p.author, p.kind, coalesce(p.pattern, 'auto'),
         CASE WHEN p.export_profile_id IS NOT DISTINCT FROM r.profile_id THEN p.export_settings END,
         coalesce(c.mode, 'unit'), c.profile_id
    FROM (SELECT 1) AS one
    LEFT JOIN institution.work_profile p
      ON p.assignment_id = p_assignment_id AND p.student_id = p_student_id
    LEFT JOIN institution.work_rules_of(p_assignment_id, institution.rules_student_of(p_assignment_id, p_student_id)) r ON true
    LEFT JOIN institution.work_rules_choice c
      ON c.assignment_id = p_assignment_id AND c.student_id = institution.rules_student_of(p_assignment_id, p_student_id)
$$;

CREATE OR REPLACE FUNCTION institution.save_work_profile(p_assignment_id uuid, p_patch jsonb)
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
  v_export_profile text;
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

  -- The export settings hold for the guidelines the work follows as they are saved.
  SELECT r.profile_id INTO v_export_profile
    FROM institution.work_rules_of(p_assignment_id, institution.rules_student_of(p_assignment_id, v_user)) r;

  -- On conflict only the fields the patch names, against the row as it stands
  -- now: a concurrent patch or a rules change that cleared the export settings
  -- is not overwritten with what this call read before.
  INSERT INTO institution.work_profile AS w
         (institution_id, assignment_id, student_id, title, author, kind, pattern, export_settings,
          export_profile_id)
  VALUES (v_institution, p_assignment_id, v_user, v_title, v_author, v_kind, v_pattern, v_export, v_export_profile)
  ON CONFLICT (assignment_id, student_id) DO UPDATE
    SET title = CASE WHEN p_patch ? 'title' THEN excluded.title ELSE w.title END,
        author = CASE WHEN p_patch ? 'author' THEN excluded.author ELSE w.author END,
        kind = CASE WHEN p_patch ? 'kind' THEN excluded.kind ELSE w.kind END,
        pattern = CASE WHEN p_patch ? 'pattern' THEN excluded.pattern ELSE w.pattern END,
        export_settings = CASE WHEN p_patch ? 'exportSettings' OR v_rules_changed
                               THEN excluded.export_settings ELSE w.export_settings END,
        export_profile_id = CASE WHEN p_patch ? 'exportSettings' OR v_rules_changed
                                 THEN excluded.export_profile_id ELSE w.export_profile_id END,
        updated_at = clock_timestamp();

  RETURN QUERY SELECT * FROM institution.work_profile_row(p_assignment_id, v_user);
EXCEPTION WHEN check_violation OR not_null_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- NOT VALID and no VALIDATE: every row before this migration has neither value.
ALTER TABLE evidence.submission_request
  ADD COLUMN rules_origin text,
  ADD COLUMN rules_reason text,
  ADD CONSTRAINT submission_request_rules_origin
    CHECK (rules_origin IN ('student', 'institution', 'faculty', 'none')) NOT VALID,
  ADD CONSTRAINT submission_request_rules_reason CHECK (rules_reason ~ '^[a-z_]{1,40}$') NOT VALID;

CREATE OR REPLACE FUNCTION evidence.pin_format_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  -- As declaration.pin_request: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  NEW.lekta_release := substring(current_setting('app.lekta_release', true) FROM '^[0-9a-f]{12}$');
  NEW.rules_source := 'click';
  -- One statement reads all that decides, so a change at the same moment is recorded whole or not
  -- at all. A submission is never refused because of its formatting rules. A cancelled statement
  -- (query_canceled, also a statement timeout) is not caught by OTHERS and still ends it.
  BEGIN
    SELECT r.profile_id, r.origin, r.reason INTO NEW.rules_profile_id, NEW.rules_origin, NEW.rules_reason
      FROM app.work_rules_at(NEW.institution_id, NEW.assignment_id, NEW.principal_id) r;
  EXCEPTION WHEN OTHERS THEN
    -- The code alone: a message could carry a value of the work or of a setting.
    RAISE LOG 'pin_format_rules: guidelines not computed (%)', SQLSTATE;
    NEW.rules_profile_id := NULL;
    NEW.rules_origin := NULL;
    NEW.rules_reason := 'not_computed';
  END;
  RETURN NEW;
END
$$;

CREATE FUNCTION app.live_submission_rules_origin(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (origin text, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.rules_origin, r.rules_reason
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.requested_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.live_submission_rules_origin(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.live_submission_rules_origin(uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Called by the trigger above only, which no longer does; no server calls it.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_rules_profile(uuid, uuid, uuid);

CREATE FUNCTION app.my_submitted_rules_origin(p_assignment_id uuid)
RETURNS TABLE (origin text, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.* FROM app.live_submission_rules_origin(v_actor.institution_id, p_assignment_id,
                                                     app.my_submission_principal(p_assignment_id)) r;
END
$$;
REVOKE ALL ON FUNCTION app.my_submitted_rules_origin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submitted_rules_origin(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_submitted_rules_origin(uuid);
CREATE FUNCTION app.work_rules_profile(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.profile_id
    FROM institution.assignment a
    CROSS JOIN LATERAL institution.work_rules_of(a.id, p_principal_id) r
   WHERE a.id = p_assignment_id AND a.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION app.work_rules_profile(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_rules_profile(uuid, uuid, uuid) TO ductus_evidence;
CREATE OR REPLACE FUNCTION institution.work_profile_row(p_assignment_id uuid, p_student_id uuid)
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
      ON c.assignment_id = p_assignment_id AND c.student_id = institution.rules_student_of(p_assignment_id, p_student_id)
$$;

CREATE OR REPLACE FUNCTION institution.save_work_profile(p_assignment_id uuid, p_patch jsonb)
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
ALTER TABLE institution.work_profile DROP COLUMN export_profile_id;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.live_submission_rules_origin(uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION evidence.pin_format_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  -- As declaration.pin_request: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  NEW.lekta_release := substring(current_setting('app.lekta_release', true) FROM '^[0-9a-f]{12}$');
  -- One statement reads the choice and the setting, so a change of either at
  -- the same moment is recorded whole or not at all.
  NEW.rules_profile_id := app.work_rules_profile(NEW.institution_id, NEW.assignment_id, NEW.principal_id);
  NEW.rules_source := 'click';
  RETURN NEW;
END
$$;
ALTER TABLE evidence.submission_request DROP COLUMN rules_origin, DROP COLUMN rules_reason;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_rules_at(uuid, uuid, uuid);
RESET ROLE;
