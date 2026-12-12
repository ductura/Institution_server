-- migrate:up
-- NF-S-TIM-DOK-SRV-1 (Ductus#2071; contract docs/contracts/work-team-v1.md): a
-- team may work in one shared document instead of separate parts. This step is
-- the model and the rights only; live editing, the screens and the merging of
-- parts are later steps.
--
--   institution.assignment_team_setting   gains document_mode: separate_parts
--                                         (each member their own part, as
--                                         before; the default, so every
--                                         existing assignment stays as it is)
--                                         or shared_document
--   institution.work_team_document        the one document of a team; it
--                                         belongs to the team, not to a member
--   institution.work_team_document_change who changed the team's document and
--                                         when (with the hash of the content
--                                         after the change); never deleted, so
--                                         a change stays with its author after
--                                         the author leaves the team
--
-- Both tables are append-only (no UPDATE, DELETE or TRUNCATE, for the owner
-- too), have forced RLS and no privilege for ductus_app: only the RPCs below
-- read and write. Who (C-23, from the relation, never from a role alone):
--   member     a current member of the team (a student of the course of the
--              assignment) reads the team's document and records changes,
--              only while teams are on and the mode is shared_document
--   former     a student who left the team (or was removed, or withdrew from
--              the course) reads and writes nothing of it any more; their
--              earlier changes keep their name
--   teacher    the teachers of the course read the document of every team of
--              the assignment and never write
--   anyone else (another team, another course, another institution, an
--              unknown id) is the same refusal, ZD404
--
-- The mode can change only until the first acknowledgment of the notice of the
-- assignment (any student, any version): after that a change of mode is ZD409.
-- The setter locks the assignment row FOR UPDATE, and the acknowledgment holds
-- it FOR SHARE, so the two never pass each other. The notice fingerprint does
-- not include the mode (a known limit; the mode is fixed once the notice is
-- acknowledged).
-- Errors carry no input: ZD401 no session, ZD404 not there or no part in it,
-- ZD409 wrong state, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A constant default keeps every existing setting version as it was: separate parts.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.assignment_team_setting ADD COLUMN document_mode text NOT NULL DEFAULT 'separate_parts';
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.assignment_team_setting ADD CONSTRAINT assignment_team_setting_document_mode_check
  CHECK (document_mode IN ('separate_parts', 'shared_document'));

CREATE TABLE institution.work_team_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  -- One document per team (a team belongs to one assignment and institution).
  UNIQUE (team_id, assignment_id, institution_id),
  UNIQUE (id, team_id, assignment_id, institution_id),
  FOREIGN KEY (team_id, assignment_id, institution_id)
    REFERENCES institution.work_team (id, assignment_id, institution_id),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_team_document_author_idx ON institution.work_team_document (created_by, institution_id);

CREATE TABLE institution.work_team_document_change (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  document_id uuid NOT NULL,
  author_id uuid NOT NULL,
  -- SHA-256 of the content after the change; the content itself is not here.
  content_hash bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (document_id, team_id, assignment_id, institution_id)
    REFERENCES institution.work_team_document (id, team_id, assignment_id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_team_document_change_document_idx
  ON institution.work_team_document_change (document_id, team_id, assignment_id, institution_id, seq);
CREATE INDEX work_team_document_change_author_idx
  ON institution.work_team_document_change (author_id, institution_id);

-- A record is only ever added: no update, no delete, no truncate, for the owner too.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['work_team_document', 'work_team_document_change'] LOOP
    EXECUTE format('ALTER TABLE institution.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE institution.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON institution.%I TO ductus_identity USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON institution.%I FROM PUBLIC, ductus_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON institution.%I '
                   'FOR EACH ROW EXECUTE FUNCTION institution.reject_work_team_record_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON institution.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_work_team_record_change()', t || '_no_truncate', t);
  END LOOP;
END
$$;

-- The document mode in force: the latest setting version, or separate parts.
CREATE FUNCTION institution.work_team_document_mode_of(p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((SELECT s.document_mode FROM institution.assignment_team_setting s
                    WHERE s.assignment_id = p_assignment_id
                    ORDER BY s.seq DESC LIMIT 1), 'separate_parts')
$$;

-- The teacher sets the setting with the document mode; each call adds a
-- version. A null mode keeps the mode in force.
CREATE FUNCTION app.set_assignment_team_setting(p_assignment_id uuid, p_enabled boolean, p_min_size integer,
                                                p_max_size integer, p_formation text, p_document_mode text)
RETURNS TABLE (enabled boolean, min_size integer, max_size integer, formation text, document_mode text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_mode text;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_enabled IS NULL OR p_min_size IS NULL OR p_max_size IS NULL OR p_formation IS NULL
     OR p_min_size NOT BETWEEN 2 AND 6 OR p_max_size NOT BETWEEN 2 AND 6 OR p_min_size > p_max_size
     OR p_formation NOT IN ('student_choice', 'teacher_assigned')
     OR p_document_mode NOT IN ('separate_parts', 'shared_document') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The team lock first, in the same order as app.team_action (which takes it
  -- before its insert locks the assignment row KEY SHARE), so the two never
  -- deadlock. Then the assignment row: an acknowledgment of the notice holds
  -- it FOR SHARE, so it cannot slip in between the check below and the new
  -- version.
  PERFORM institution.work_team_lock(p_assignment_id);
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  v_mode := institution.work_team_document_mode_of(p_assignment_id);
  IF p_document_mode IS NOT NULL AND p_document_mode <> v_mode THEN
    -- Once a student has acknowledged the notice, the mode stays.
    IF EXISTS (SELECT 1 FROM institution.notice_acknowledgment n WHERE n.assignment_id = p_assignment_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_mode := p_document_mode;
  END IF;
  -- A setting that would leave a team above the most members is refused.
  IF EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
              GROUP BY m.team_id HAVING count(*) > p_max_size) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_enabled, p_min_size, p_max_size, p_formation, v_mode,
          v_ctx.o_user_id);
  RETURN QUERY SELECT p_enabled, p_min_size, p_max_size, p_formation, v_mode;
END
$$;

-- The setter without a mode keeps the mode in force (it would otherwise write
-- the column default into the new version).
CREATE OR REPLACE FUNCTION app.set_assignment_team_setting(p_assignment_id uuid, p_enabled boolean, p_min_size integer,
                                                           p_max_size integer, p_formation text)
RETURNS TABLE (enabled boolean, min_size integer, max_size integer, formation text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.enabled, s.min_size, s.max_size, s.formation
    FROM app.set_assignment_team_setting(p_assignment_id, p_enabled, p_min_size, p_max_size, p_formation, NULL::text) s
$$;

-- The document mode of an assignment, for its students and the teachers of its
-- course (the notice of a student and the setting screen of a teacher).
CREATE FUNCTION app.assignment_team_document_mode(p_assignment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_institution AND a.course_id IS NOT NULL)
     OR coalesce(institution.work_relation(v_user, p_assignment_id), '') NOT IN ('student', 'teacher') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN institution.work_team_document_mode_of(p_assignment_id);
END
$$;

-- The changes of a team's document in their order, each with its author: for
-- the current members of that team and the teachers of the course. No document
-- yet is no rows.
CREATE FUNCTION app.team_document_changes(p_assignment_id uuid, p_team_id uuid)
RETURNS TABLE (document_id uuid, change_no integer, author_id uuid, given_name text, family_name text,
               changed_at timestamptz, content_hash bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_part text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_part := institution.work_relation(v_user, p_assignment_id);
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_institution AND a.course_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team t
                     WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_institution)
     OR coalesce(v_part, '') NOT IN ('student', 'teacher')
     OR (v_part = 'student' AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id AND m.student_id = v_user)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT c.document_id, (row_number() OVER (ORDER BY c.seq))::integer, c.author_id, n.given_name, n.family_name,
           c.at, c.content_hash
      FROM institution.work_team_document_change c
      LEFT JOIN identity.person_name n ON n.user_id = c.author_id AND n.institution_id = v_institution
     WHERE c.team_id = p_team_id AND c.assignment_id = p_assignment_id
     ORDER BY c.seq;
END
$$;

-- A current member records a change of the own team's document (made on the
-- first change). Only while teams are on and the mode is shared_document.
-- Returns the number of the change in the document.
CREATE FUNCTION app.team_document_record_change(p_assignment_id uuid, p_content_hash bytea) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_team uuid;
  v_document uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'student');
  IF p_content_hash IS NULL OR octet_length(p_content_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.work_team_lock(p_assignment_id);
  -- The setting and the membership as they are under the lock.
  SELECT s.o_enabled INTO v_ctx.o_enabled FROM institution.work_team_setting_of(p_assignment_id) s;
  SELECT m.team_id INTO v_team
    FROM institution.work_team_members_now(p_assignment_id) m
   WHERE m.student_id = v_ctx.o_user_id;
  IF NOT v_ctx.o_enabled OR v_team IS NULL
     OR institution.work_team_document_mode_of(p_assignment_id) <> 'shared_document' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT d.id INTO v_document FROM institution.work_team_document d WHERE d.team_id = v_team;
  IF v_document IS NULL THEN
    INSERT INTO institution.work_team_document (institution_id, assignment_id, team_id, created_by)
    VALUES (v_ctx.o_institution_id, p_assignment_id, v_team, v_ctx.o_user_id)
    RETURNING id INTO v_document;
  END IF;
  INSERT INTO institution.work_team_document_change
    (institution_id, assignment_id, team_id, document_id, author_id, content_hash)
  VALUES (v_ctx.o_institution_id, p_assignment_id, v_team, v_document, v_ctx.o_user_id, p_content_hash);
  RETURN (SELECT count(*) FROM institution.work_team_document_change c WHERE c.document_id = v_document)::integer;
END
$$;

REVOKE ALL ON FUNCTION institution.work_team_document_mode_of(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_assignment_team_setting(uuid, boolean, integer, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assignment_team_document_mode(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.team_document_changes(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.team_document_record_change(uuid, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_assignment_team_setting(uuid, boolean, integer, integer, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.assignment_team_document_mode(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.team_document_changes(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.team_document_record_change(uuid, bytea) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.team_document_record_change(uuid, bytea);
DROP FUNCTION app.team_document_changes(uuid, uuid);
DROP FUNCTION app.assignment_team_document_mode(uuid);
-- The setter without a mode as 20261219310000 made it.
CREATE OR REPLACE FUNCTION app.set_assignment_team_setting(p_assignment_id uuid, p_enabled boolean, p_min_size integer,
                                                           p_max_size integer, p_formation text)
RETURNS TABLE (enabled boolean, min_size integer, max_size integer, formation text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_enabled IS NULL OR p_min_size IS NULL OR p_max_size IS NULL OR p_formation IS NULL
     OR p_min_size NOT BETWEEN 2 AND 6 OR p_max_size NOT BETWEEN 2 AND 6 OR p_min_size > p_max_size
     OR p_formation NOT IN ('student_choice', 'teacher_assigned') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.work_team_lock(p_assignment_id);
  IF EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
              GROUP BY m.team_id HAVING count(*) > p_max_size) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_enabled, p_min_size, p_max_size, p_formation, v_ctx.o_user_id);
  RETURN QUERY SELECT p_enabled, p_min_size, p_max_size, p_formation;
END
$$;
DROP FUNCTION app.set_assignment_team_setting(uuid, boolean, integer, integer, text, text);
DROP FUNCTION institution.work_team_document_mode_of(uuid);
DROP TABLE institution.work_team_document_change;
DROP TABLE institution.work_team_document;
ALTER TABLE institution.assignment_team_setting DROP CONSTRAINT assignment_team_setting_document_mode_check;
ALTER TABLE institution.assignment_team_setting DROP COLUMN document_mode;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
