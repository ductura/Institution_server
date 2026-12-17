-- migrate:up
-- NF-A-UVOZ-NASTAVNIKA-SRV (orchestrator 6. 12. 2026., Ductus#2071): the administrator of an
-- institution imports its teachers from a CSV file in two steps, preview then confirmation, in the
-- form of the import of a course's students (SRV-ADMIN-2, 20261215120000). The server reads the
-- file (server/institution/roster-import.ts, the same format); this migration keeps the database
-- steps and the one new store, the teacher candidates.
--
--   preview_teacher_import  judges every row against the candidates and accounts of the caller's
--                           institution, keeps the rows it would import for a short while and
--                           imports nobody;
--   confirm_teacher_import  makes exactly those rows candidates; confirmed again it answers its
--                           first result and imports nobody twice;
--   teacher_import          reads one import of the institution with its candidates and, for
--                           each, the account it is bound to (null until the first sign-in, and
--                           null while two accounts match it in different case).
--
-- A candidate is a person the institution expects as a teacher: the AAI@EduHr identifier
-- (hrEduPersonUniqueID, D-09, D-16, D-73) and the given and family name from the file. Never an
-- OIB and never an e-mail address as identity: the identifier is the one the login matches on
-- (identity.user_account.hr_edu_person_unique_id), so the candidate is bound to the account that
-- signs in with it, in the same institution, at its first sign-in or already now. The binding is
-- read, not written: no login function changes, and an account another institution holds never
-- binds. A candidate is no role and reads nothing (C-23): the teacher role is still confirmed by
-- an administrator (institution.role-confirmation.post, PRODUCT §4), and only for a person whose
-- login gave the right (D-171), exactly as before.
--
-- Duplicates: a row repeated in the file is refused by the server (duplicate); a row whose
-- identifier is already a candidate of the institution is already_imported; a row whose
-- identifier is an account of the institution with another known name is name_mismatch and is
-- not imported (rather a refusal than a candidate bound to the wrong person).
--
-- Admin log: a confirmation that took effect is the source of the new kind of action
-- teacher_import_confirmed in app.admin_action_log (imported in enrolled_count, already imported
-- in already_enrolled_count, skipped_count 0, no course). As roster_import_confirmed, the kind is
-- not published by institution.admin-actions(.page).get (closed against a new kind,
-- contracts:breaking) until the owner decides.
--
-- Who: only a confirmed, unrevoked administrator of the institution (institution.
-- roster_import_admin, ZD403 for anyone else, ZD401 without a session). An import or a candidate
-- of another institution reads as missing (ZD404).
--
-- What is kept: the import (who and when, counts, expiry, confirmation), the rows a preview would
-- import and the candidates, each with identifier and name; nothing else of the file. How long is
-- not decided (retention waits for the owner, NF-7 t. 5): nothing deletes them yet, and the
-- foreign keys do not cascade.
--
-- Errors carry no input: ZD401, ZD403, ZD404, ZD410 (a preview past its expiry), ZD422.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.teacher_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  row_count integer NOT NULL CHECK (row_count BETWEEN 0 AND 1000),
  new_count integer NOT NULL CHECK (new_count BETWEEN 0 AND row_count),
  confirmed_by uuid,
  confirmed_at timestamptz,
  imported_count integer CHECK (imported_count >= 0),
  already_count integer CHECK (already_count >= 0),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (confirmed_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  UNIQUE (id, institution_id),
  CHECK (expires_at > created_at),
  CHECK (
    (confirmed_at IS NULL AND confirmed_by IS NULL AND imported_count IS NULL AND already_count IS NULL)
    OR (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND imported_count IS NOT NULL
        AND already_count IS NOT NULL AND imported_count + already_count = new_count)
  )
);
CREATE INDEX teacher_import_institution_idx ON institution.teacher_import (institution_id, created_at);
CREATE INDEX teacher_import_created_by_idx ON institution.teacher_import (created_by, institution_id);
CREATE INDEX teacher_import_confirmed_by_idx ON institution.teacher_import (confirmed_by, institution_id);

-- The rows a preview found to import; written once with the preview.
CREATE TABLE institution.teacher_import_entry (
  import_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  identifier text NOT NULL CHECK (identifier ~ '^[!-?A-~]{1,128}@[a-z0-9.-]{1,126}$' AND identifier = lower(identifier)),
  given_name text NOT NULL CHECK (institution.is_plain_label(given_name)),
  family_name text NOT NULL CHECK (institution.is_plain_label(family_name)),
  PRIMARY KEY (import_id, identifier),
  FOREIGN KEY (import_id, institution_id) REFERENCES institution.teacher_import (id, institution_id)
);

-- The candidates: one per identifier and institution, from the confirmation that imported it.
CREATE TABLE institution.teacher_candidate (
  institution_id uuid NOT NULL,
  identifier text NOT NULL CHECK (identifier ~ '^[!-?A-~]{1,128}@[a-z0-9.-]{1,126}$' AND identifier = lower(identifier)),
  given_name text NOT NULL CHECK (institution.is_plain_label(given_name)),
  family_name text NOT NULL CHECK (institution.is_plain_label(family_name)),
  import_id uuid NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id, identifier),
  FOREIGN KEY (import_id, institution_id) REFERENCES institution.teacher_import (id, institution_id)
);
CREATE INDEX teacher_candidate_import_idx ON institution.teacher_candidate (import_id, institution_id);

-- As every institution table: forced RLS and only the owner's policy, so no other role reads or
-- writes a row; the application only through the functions below.
ALTER TABLE institution.teacher_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.teacher_import FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_import_owner ON institution.teacher_import TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.teacher_import_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.teacher_import_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_import_entry_owner ON institution.teacher_import_entry TO ductus_identity
  USING (true) WITH CHECK (true);
ALTER TABLE institution.teacher_candidate ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.teacher_candidate FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_candidate_owner ON institution.teacher_candidate TO ductus_identity
  USING (true) WITH CHECK (true);

-- An entry and a candidate never change; the import changes only by its confirmation.
CREATE FUNCTION institution.refuse_teacher_import_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_TABLE_NAME = 'teacher_import' AND TG_OP = 'UPDATE' THEN
    IF OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL
       AND (NEW.id, NEW.institution_id, NEW.created_by, NEW.created_at, NEW.expires_at, NEW.row_count,
            NEW.new_count)
           IS NOT DISTINCT FROM
           (OLD.id, OLD.institution_id, OLD.created_by, OLD.created_at, OLD.expires_at, OLD.row_count,
            OLD.new_count) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'teacher import is fixed' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER teacher_import_fixed BEFORE UPDATE OR DELETE ON institution.teacher_import
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_teacher_import_change();
CREATE TRIGGER teacher_import_no_truncate BEFORE TRUNCATE ON institution.teacher_import
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_teacher_import_change();
CREATE TRIGGER teacher_import_entry_fixed BEFORE UPDATE OR DELETE ON institution.teacher_import_entry
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_teacher_import_change();
CREATE TRIGGER teacher_import_entry_no_truncate BEFORE TRUNCATE ON institution.teacher_import_entry
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_teacher_import_change();
CREATE TRIGGER teacher_candidate_fixed BEFORE UPDATE OR DELETE ON institution.teacher_candidate
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_teacher_import_change();
CREATE TRIGGER teacher_candidate_no_truncate BEFORE TRUNCATE ON institution.teacher_candidate
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_teacher_import_change();

-- p_rows: a JSON array of at most 1000 objects of exactly {identifier, givenName, familyName}, the
-- rows of the file the server found well formed and distinct. The answer: the import id, its
-- expiry and one status per row, in the order of p_rows:
--   new               to import (no candidate yet; an account with this identifier, if any, has
--                     this name or none known);
--   already_imported  a candidate of the institution already;
--   name_mismatch     an account of the institution with this identifier has another known name.
CREATE FUNCTION institution.preview_teacher_import(p_rows jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_import uuid;
  v_expires timestamptz;
  v_rows jsonb;
  v_statuses jsonb;
  v_new integer;
BEGIN
  SELECT * INTO actor FROM institution.roster_import_admin();
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array'
     OR jsonb_array_length(p_rows) > institution.roster_import_max_rows()
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_rows) e (row)
        WHERE jsonb_typeof(e.row) <> 'object'
           OR (SELECT count(*) FROM jsonb_object_keys(e.row)) <> 3
           OR jsonb_typeof(e.row -> 'identifier') IS DISTINCT FROM 'string'
           OR jsonb_typeof(e.row -> 'givenName') IS DISTINCT FROM 'string'
           OR jsonb_typeof(e.row -> 'familyName') IS DISTINCT FROM 'string'
           OR NOT (e.row ->> 'identifier') ~ '^[!-?A-~]{1,128}@[a-z0-9.-]{1,126}$'
           OR NOT coalesce(institution.is_plain_label(e.row ->> 'givenName'), false)
           OR NOT coalesce(institution.is_plain_label(e.row ->> 'familyName'), false))
     OR (SELECT count(DISTINCT lower(e.row ->> 'identifier')) FROM jsonb_array_elements(p_rows) e (row))
        <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('n', c.n, 'status', c.status) ORDER BY c.n), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT e.n,
             CASE
               WHEN EXISTS (SELECT 1 FROM institution.teacher_candidate t
                             WHERE t.institution_id = actor.institution_id
                               AND t.identifier = lower(e.row ->> 'identifier')) THEN 'already_imported'
               WHEN EXISTS (SELECT 1 FROM identity.user_account u
                              JOIN identity.person_name p ON p.user_id = u.id AND p.institution_id = u.institution_id
                             WHERE u.institution_id = actor.institution_id
                               AND lower(u.hr_edu_person_unique_id) = lower(e.row ->> 'identifier')
                               AND (institution.roster_name_key(p.given_name)
                                      <> institution.roster_name_key(e.row ->> 'givenName')
                                    OR institution.roster_name_key(p.family_name)
                                      <> institution.roster_name_key(e.row ->> 'familyName'))) THEN 'name_mismatch'
               ELSE 'new'
             END AS status
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e (row, n)
    ) c;

  SELECT count(*) FILTER (WHERE r ->> 'status' = 'new'),
         coalesce(jsonb_agg(r -> 'status' ORDER BY (r ->> 'n')::integer), '[]'::jsonb)
    INTO v_new, v_statuses
    FROM jsonb_array_elements(v_rows) x (r);

  v_expires := now() + institution.roster_import_valid_for();
  INSERT INTO institution.teacher_import (institution_id, created_by, expires_at, row_count, new_count)
  VALUES (actor.institution_id, actor.user_id, v_expires, jsonb_array_length(p_rows), v_new)
  RETURNING id INTO v_import;
  INSERT INTO institution.teacher_import_entry (import_id, institution_id, identifier, given_name, family_name)
  SELECT v_import, actor.institution_id, lower(e.row ->> 'identifier'), e.row ->> 'givenName', e.row ->> 'familyName'
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e (row, n)
    JOIN jsonb_array_elements(v_rows) x (r) ON (x.r ->> 'n')::integer = e.n
   WHERE x.r ->> 'status' = 'new';

  RETURN jsonb_build_object(
    'import_id', v_import,
    'expires_at', to_char(v_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'statuses', v_statuses
  );
END
$$;

-- Makes the rows of a preview candidates. A row whose identifier became a candidate meanwhile
-- (another import, confirmed first) counts as already imported. The answer:
-- {imported, already_imported, already_confirmed}.
CREATE FUNCTION institution.confirm_teacher_import(p_import_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_import institution.teacher_import;
  v_imported integer;
BEGIN
  SELECT * INTO actor FROM institution.roster_import_admin();
  SELECT * INTO v_import FROM institution.teacher_import i
   WHERE i.id = p_import_id AND i.institution_id = actor.institution_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_import.confirmed_at IS NOT NULL THEN
    RETURN jsonb_build_object('imported', v_import.imported_count, 'already_imported', v_import.already_count,
                              'already_confirmed', true);
  END IF;
  IF statement_timestamp() >= v_import.expires_at THEN
    RAISE EXCEPTION 'expired' USING ERRCODE = 'ZD410';
  END IF;

  -- The primary key decides a race between two imports of the same identifier.
  INSERT INTO institution.teacher_candidate (institution_id, identifier, given_name, family_name, import_id)
  SELECT e.institution_id, e.identifier, e.given_name, e.family_name, e.import_id
    FROM institution.teacher_import_entry e
   WHERE e.import_id = v_import.id AND e.institution_id = actor.institution_id
   ORDER BY e.identifier
  ON CONFLICT (institution_id, identifier) DO NOTHING;
  GET DIAGNOSTICS v_imported = ROW_COUNT;

  UPDATE institution.teacher_import i
     SET confirmed_by = actor.user_id, confirmed_at = now(),
         imported_count = v_imported, already_count = v_import.new_count - v_imported
   WHERE i.id = v_import.id;
  RETURN jsonb_build_object('imported', v_imported, 'already_imported', v_import.new_count - v_imported,
                            'already_confirmed', false);
END
$$;

-- One import of the caller's institution: when, how many rows, the confirmation and its counts,
-- and the candidates it imported (none before the confirmation), by family and given name (hr
-- collation), then identifier, each with the id of the account of the institution that signs in
-- with its identifier, or null while there is none.
CREATE FUNCTION institution.teacher_import(p_import_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_import institution.teacher_import;
BEGIN
  SELECT * INTO actor FROM institution.roster_import_admin();
  SELECT * INTO v_import FROM institution.teacher_import i
   WHERE i.id = p_import_id AND i.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN jsonb_build_object(
    'import_id', v_import.id,
    'created_at', to_char(v_import.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'confirmed_at', to_char(v_import.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'row_count', v_import.row_count,
    'imported', v_import.imported_count,
    'already_imported', v_import.already_count,
    'candidates', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'identifier', t.identifier, 'given_name', t.given_name, 'family_name', t.family_name,
               'person_id', u.id)
             ORDER BY t.family_name COLLATE "hr-x-icu", t.given_name COLLATE "hr-x-icu", t.identifier)
        FROM institution.teacher_candidate t
        -- Exactly one account binds: identity.user_account is unique by the identifier as the
        -- provider sent it, so two accounts may differ only in case; then none binds (null),
        -- and the candidate is still one row.
        LEFT JOIN LATERAL (
          SELECT CASE WHEN count(*) = 1 THEN min(a.id::text)::uuid END AS id
            FROM identity.user_account a
           WHERE a.institution_id = t.institution_id AND lower(a.hr_edu_person_unique_id) = t.identifier
        ) u ON true
       WHERE t.import_id = v_import.id AND t.institution_id = actor.institution_id), '[]'::jsonb)
  );
END
$$;

REVOKE ALL ON FUNCTION institution.refuse_teacher_import_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.preview_teacher_import(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.confirm_teacher_import(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.teacher_import(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.preview_teacher_import(jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.confirm_teacher_import(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.teacher_import(uuid) TO ductus_app;

-- 20261223170000's log with one more source (teacher_import_confirmed, beside the roster
-- imports); every other line is as it was. Same result and grant, so CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          SELECT r.revoked_at, 'operator', 'role_revoked', 'institution_admin', NULL::uuid
            FROM institution.institution_role r
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
          UNION ALL
          -- OP-PRAVA-ALATI: a completed repair by the administrator of the time.
          SELECT t.finished_at, 'institution_admin', 'tool_repair_completed', NULL, t.user_id
            FROM identity.network_tool_run t
           WHERE t.institution_id = v_actor.institution_id AND t.tool = 'cache_clear'
             AND t.outcome = 'completed'
             AND EXISTS (SELECT 1 FROM institution.institution_role a
                          WHERE a.institution_id = t.institution_id AND a.user_id = t.user_id
                            AND a.role = 'admin' AND a.confirmed_at <= t.started_at
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at))
          UNION ALL
          -- NF-A-MENTOR-PRIJENOS-SRV: a transfer of mentorships and committee places.
          SELECT x.occurred_at, 'institution_admin', 'mentorship_transferred', 'teacher', x.actor_id
            FROM institution.mentorship_transfer x WHERE x.institution_id = v_actor.institution_id
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-UVOZ-NASTAVNIKA-SRV: a confirmed import of teacher candidates.
      SELECT i.confirmed_at, 'institution_admin'::text, 'teacher_import_confirmed'::text, 'teacher'::text,
             i.confirmed_by, NULL::uuid, i.imported_count, i.already_count, 0
        FROM institution.teacher_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223170000 before it: the log function it replaces does not go down either.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-A-UVOZ-NASTAVNIKA-SRV (20261223540000) does not go down; recreate the local database';
END
$$;
