-- migrate:up
-- SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): the
-- extra tools of the profile of an assignment (formula, code, chemistry) that the student's editor
-- offers. Until now the editor guessed them from invented faculty profiles; now the teacher of the
-- assignment sets them on the assignment and the student of the assignment reads them.
--
-- Expand only: a new column with a constant default, so every assignment that exists, and every one
-- made by a path that does not name the tools, offers none of them (the editor's basic tools, as
-- today). The tools are an aid of the editor, not a rule of the work: they enter no evidence, no
-- receipt, no grade and no export, and a change writes no revision.
--
--   institution.assignment.profile_tools  the tools, a subset of formula, code, chem in that order;
--                   '{}' by default
--   institution.is_profile_tools          the rule of the column: known tools, each once, in order
--   audit.profile_tools_event             every change of the tools, with who and when; append-only
--   institution.profile_tools_setting(),  the teacher of the assignment reads and sets them; the
--   set_profile_tools()                   setter takes the assignment row FOR UPDATE and writes the
--                   audit row in the same call; the tools in force again write nothing
--   institution.student_profile_tools()   the student of the assignment reads them
--
-- Who may comes from the relation, never the role (C-23): institution.work_relation of the session's
-- user and the assignment, within the user's own institution. The teacher of the course (or the
-- mentor of a mentorship's assignment) reads and sets; a student of the course (or of the
-- mentorship) reads. Anyone else, an unknown and a null assignment get the same ZD403.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- Known tools, each once, in the order formula, code, chem; '{}' is none. Null, a null element and a
-- second dimension are not.
CREATE FUNCTION institution.is_profile_tools(p_tools text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_tools IS NOT NULL
     AND coalesce(array_ndims(p_tools), 1) = 1
     AND p_tools = ARRAY(SELECT k.tool FROM unnest(ARRAY['formula', 'code', 'chem']) WITH ORDINALITY k(tool, n)
                          WHERE k.tool = ANY (p_tools) ORDER BY k.n)
$$;
REVOKE ALL ON FUNCTION institution.is_profile_tools(text[]) FROM PUBLIC;

-- A constant default keeps existing and legacy-created assignments as today.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.assignment ADD COLUMN profile_tools text[] NOT NULL DEFAULT '{}';
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.assignment ADD CONSTRAINT assignment_profile_tools_valid
  CHECK (institution.is_profile_tools(profile_tools));

-- Every change of the tools, append-only; written by the setter in the same call as the change.
CREATE TABLE audit.profile_tools_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  assignment_id uuid NOT NULL,
  tools text[] NOT NULL CHECK (institution.is_profile_tools(tools)),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX profile_tools_event_assignment_idx
  ON audit.profile_tools_event (institution_id, assignment_id, occurred_at);
CREATE INDEX profile_tools_event_actor_idx ON audit.profile_tools_event (actor_id, institution_id);
CREATE TRIGGER profile_tools_event_append_only BEFORE UPDATE OR DELETE
  ON audit.profile_tools_event FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER profile_tools_event_no_truncate BEFORE TRUNCATE
  ON audit.profile_tools_event FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.profile_tools_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.profile_tools_event FORCE ROW LEVEL SECURITY;
CREATE POLICY profile_tools_event_owner ON audit.profile_tools_event TO ductus_identity
  USING (true) WITH CHECK (true);

-- The tools in force and when they were last changed (null: never, none). No access check: only the
-- two functions below, which check first, call it.
CREATE FUNCTION institution.profile_tools_of(p_assignment_id uuid)
RETURNS TABLE (tools text[], changed_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT a.profile_tools,
         (SELECT max(e.occurred_at) FROM audit.profile_tools_event e
           WHERE e.assignment_id = a.id AND e.institution_id = a.institution_id)
    FROM institution.assignment a WHERE a.id = p_assignment_id
$$;
REVOKE ALL ON FUNCTION institution.profile_tools_of(uuid) FROM PUBLIC;

-- The relation of a user to an assignment of the user's own institution: 'teacher', 'student' or null.
CREATE FUNCTION institution.profile_tools_relation(p_user_id uuid, p_assignment_id uuid)
RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM institution.assignment a
                             JOIN identity.user_account u ON u.institution_id = a.institution_id
                            WHERE a.id = p_assignment_id AND u.id = p_user_id)
              THEN institution.work_relation(p_user_id, p_assignment_id) END
$$;
REVOKE ALL ON FUNCTION institution.profile_tools_relation(uuid, uuid) FROM PUBLIC;

-- The teacher of the assignment reads the tools.
CREATE FUNCTION institution.profile_tools_setting(p_assignment_id uuid)
RETURNS TABLE (tools text[], changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.profile_tools_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT s.tools, s.changed_at FROM institution.profile_tools_of(p_assignment_id) s;
END
$$;

-- The teacher of the assignment sets the tools, in any order, each once; they are kept in the order
-- formula, code, chem. A change writes its audit row in the same call; the tools in force again write
-- nothing and are returned unchanged.
CREATE FUNCTION institution.set_profile_tools(p_assignment_id uuid, p_tools text[])
RETURNS TABLE (tools text[], changed_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_tools text[];
  v_current text[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_tools IS NULL OR coalesce(array_ndims(p_tools), 1) <> 1 OR array_position(p_tools, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_tools := ARRAY(SELECT k.tool FROM unnest(ARRAY['formula', 'code', 'chem']) WITH ORDINALITY k(tool, n)
                    WHERE k.tool = ANY (p_tools) ORDER BY k.n);
  -- An unknown tool or one named twice leaves a shorter canonical list.
  IF cardinality(v_tools) <> cardinality(p_tools) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.profile_tools_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT a.profile_tools INTO v_current FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_current IS DISTINCT FROM v_tools THEN
    UPDATE institution.assignment a SET profile_tools = v_tools
     WHERE a.id = p_assignment_id AND a.institution_id = v_institution;
    INSERT INTO audit.profile_tools_event (institution_id, assignment_id, tools, actor_id)
    VALUES (v_institution, p_assignment_id, v_tools, v_user);
  END IF;
  RETURN QUERY SELECT s.tools, s.changed_at FROM institution.profile_tools_of(p_assignment_id) s;
END
$$;

-- The student of the assignment reads the tools; nothing about who set them or when.
CREATE FUNCTION institution.student_profile_tools(p_assignment_id uuid)
RETURNS TABLE (tools text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.profile_tools_relation(v_user, p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT s.tools FROM institution.profile_tools_of(p_assignment_id) s;
END
$$;
REVOKE ALL ON FUNCTION institution.profile_tools_setting(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_profile_tools(uuid, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.student_profile_tools(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.profile_tools_setting(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.set_profile_tools(uuid, text[]) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.student_profile_tools(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_profile_tools(uuid);
DROP FUNCTION institution.set_profile_tools(uuid, text[]);
DROP FUNCTION institution.profile_tools_setting(uuid);
DROP FUNCTION institution.profile_tools_relation(uuid, uuid);
DROP FUNCTION institution.profile_tools_of(uuid);
DROP TABLE audit.profile_tools_event;
ALTER TABLE institution.assignment DROP CONSTRAINT assignment_profile_tools_valid;
ALTER TABLE institution.assignment DROP COLUMN profile_tools;
DROP FUNCTION institution.is_profile_tools(text[]);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;
