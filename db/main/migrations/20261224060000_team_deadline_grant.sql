-- migrate:up
-- TIM-ROK-IZNIMKA-SRV (docs/contracts/work-team-v1.md, "Zajednički dokument";
-- the later task named in 20261224040000): the teacher gives a whole work team
-- an extension of its deadline or an exception of a late submission, and the
-- submission of the team's shared document honours it.
--
--   institution.team_deadline_grant  the grants; forced RLS, append-only by
--                                    trigger. A grant is never changed or
--                                    removed; a later grant is a new row. The
--                                    reason is one of the closed list of N-13
--                                    (justified, technical, agreement); there
--                                    is no free text. The row is its own trail
--                                    (author, time, previous deadline), as
--                                    institution.deadline_extension: no audit
--                                    table.
--   institution.grant_team_deadline   the teacher records one
--   institution.team_deadline_grants  the grants of an assignment, for its
--                                     teacher
--   app.team_effective_due_at         now also the team's latest extension
--   app.team_late_exception_until     the team's latest late exception
--   app.request_submission            honours the team's late exception for
--                                     the team's document
--
-- Not a column of deadline_extension: there a NULL student already means every
-- student. Who may grant or read comes from the caller's relation to the work
-- (institution.work_relation) and, for each current member of the team, the
-- boundary of reading that member's work (institution.actor_course_work or
-- actor_group_work, as 20261221010000), never from a role alone (C-23). A team
-- with no current member, a team of another assignment or institution, a team
-- that does not exist, another teacher and a student are all the same refusal
-- (ZD403). The reason is private: a teacher's list shows it only on the grants
-- that teacher wrote. The institution and the author come from the session.
--
-- A grant only lengthens (ZD422): an extension must be later than the team's
-- deadline that holds; a late exception later than now, than that deadline and
-- than the team's latest late exception. A member's own extension or late
-- exception still does not move the team's deadline (20261224040000). A grant
-- belongs to the team: a member who joins later has it, one who leaves loses it.
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD422 invalid
-- input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.team_deadline_grant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The order of the grants; the latest of a kind for a team holds.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('extension', 'late_exception')),
  -- The team's deadline the extension replaced; only on an extension.
  previous_at timestamptz,
  at timestamptz NOT NULL,
  reason_id text NOT NULL CHECK (reason_id IN ('justified', 'technical', 'agreement')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((kind = 'extension') = (previous_at IS NOT NULL)),
  CHECK (previous_at IS NULL OR at > previous_at),
  FOREIGN KEY (team_id, assignment_id, institution_id)
    REFERENCES institution.work_team (id, assignment_id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX team_deadline_grant_team_idx
  ON institution.team_deadline_grant (team_id, assignment_id, institution_id, kind, seq);
CREATE INDEX team_deadline_grant_assignment_idx ON institution.team_deadline_grant (assignment_id, institution_id);
CREATE INDEX team_deadline_grant_author_idx ON institution.team_deadline_grant (created_by, institution_id);

ALTER TABLE institution.team_deadline_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.team_deadline_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY team_deadline_grant_owner ON institution.team_deadline_grant TO ductus_identity
  USING (true) WITH CHECK (true);

CREATE FUNCTION institution.reject_team_deadline_grant_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'team deadline grant is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER team_deadline_grant_immutable BEFORE UPDATE OR DELETE ON institution.team_deadline_grant
  FOR EACH ROW EXECUTE FUNCTION institution.reject_team_deadline_grant_change();
CREATE TRIGGER team_deadline_grant_no_truncate BEFORE TRUNCATE ON institution.team_deadline_grant
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_team_deadline_grant_change();

-- The team's deadline on the assignment, for a student of it: the latest
-- extension for all students, else the version's deadline, unless the latest
-- extension of the caller's team is later; no extension for one student counts.
CREATE OR REPLACE FUNCTION app.team_effective_due_at(p_assignment_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT greatest(institution.effective_due_at(a.id, NULL), (
    SELECT max(g.at) FROM institution.team_deadline_grant g
     WHERE g.assignment_id = a.id AND g.institution_id = a.institution_id AND g.kind = 'extension'
       AND g.team_id = app.shared_document_team_of(a.id, c.user_id)))
    FROM institution.assignment a
    JOIN app.current_actor() c ON a.institution_id = c.institution_id
   WHERE a.id = p_assignment_id
     AND institution.work_relation(c.user_id, a.id) = 'student'
$$;

-- The latest late exception of the caller's team on the assignment, for a
-- current member who is a student of it; NULL when there is none.
CREATE FUNCTION app.team_late_exception_until(p_assignment_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT max(g.at)
    FROM institution.team_deadline_grant g
    JOIN app.current_actor() c ON g.institution_id = c.institution_id
   WHERE g.assignment_id = p_assignment_id AND g.kind = 'late_exception'
     AND institution.work_relation(c.user_id, p_assignment_id) = 'student'
     AND g.team_id = app.shared_document_team_of(p_assignment_id, c.user_id)
$$;
REVOKE ALL ON FUNCTION app.team_late_exception_until(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_late_exception_until(uuid) TO ductus_evidence;

-- The team's deadline as institution.effective_due_at has it for a team: the
-- assignment's, unless a later extension of the team holds. The institution
-- is the team's own (the grant's key on institution.work_team), never an
-- argument (rule U1).
CREATE FUNCTION institution.team_due_at(p_assignment_id uuid, p_team_id uuid)
RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT greatest(institution.effective_due_at(p_assignment_id, NULL), (
    SELECT max(g.at) FROM institution.team_deadline_grant g
      JOIN institution.work_team t
        ON t.id = g.team_id AND t.assignment_id = g.assignment_id AND t.institution_id = g.institution_id
     WHERE g.assignment_id = p_assignment_id AND g.team_id = p_team_id AND g.kind = 'extension'))
$$;
REVOKE ALL ON FUNCTION institution.team_due_at(uuid, uuid) FROM PUBLIC;

-- The team is of the assignment in the caller's institution (from the
-- session, rule U1) and every current member's work is within the caller's
-- boundary (the caller's relation is asked apart).
CREATE FUNCTION institution.actor_team_work(p_assignment_id uuid, p_team_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1 FROM institution.work_team t
             JOIN app.current_actor() c ON c.institution_id = t.institution_id
            WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id)
     AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id
              AND NOT (institution.actor_course_work(p_assignment_id, m.student_id)
                       OR institution.actor_group_work(p_assignment_id, m.student_id)))
$$;
REVOKE ALL ON FUNCTION institution.actor_team_work(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION institution.grant_team_deadline(p_assignment_id uuid, p_team_id uuid, p_kind text,
                                                p_at timestamptz, p_reason_id text)
RETURNS TABLE (id uuid, team_id uuid, kind text, previous_at timestamptz, at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_due timestamptz;
  v_floor timestamptz;
  v_id uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR p_at IS NULL
     OR NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR NOT isfinite(p_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher'
     OR NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
                     WHERE m.team_id = p_team_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_due := institution.team_due_at(p_assignment_id, p_team_id);
  IF p_kind = 'extension' THEN
    v_floor := v_due;
  ELSE
    SELECT greatest(statement_timestamp(), v_due, max(g.at)) INTO v_floor
      FROM institution.team_deadline_grant g
     WHERE g.assignment_id = p_assignment_id AND g.team_id = p_team_id
       AND g.institution_id = v_institution AND g.kind = 'late_exception';
  END IF;
  IF v_floor IS NULL OR p_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.team_deadline_grant AS g
    (institution_id, assignment_id, team_id, kind, previous_at, at, reason_id, created_by)
  VALUES (v_institution, p_assignment_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END,
          p_at, p_reason_id, v_user)
  RETURNING g.id, g.created_at INTO v_id, v_created;
  RETURN QUERY SELECT v_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END, p_at, p_reason_id,
                      v_user, v_created;
END
$$;
REVOKE ALL ON FUNCTION institution.grant_team_deadline(uuid, uuid, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.grant_team_deadline(uuid, uuid, text, timestamptz, text) TO ductus_app;

-- The grants of an assignment for its teacher, oldest first; a grant of a team
-- with a current member outside the caller's boundary is left out, the reason
-- only on the own rows. A team that has no member any more keeps its grants.
CREATE FUNCTION institution.team_deadline_grants(p_assignment_id uuid)
RETURNS TABLE (id uuid, team_id uuid, kind text, previous_at timestamptz, at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT g.id, g.team_id, g.kind, g.previous_at, g.at, CASE WHEN g.created_by = v_user THEN g.reason_id END,
           g.created_by, g.created_at
      FROM institution.team_deadline_grant g
     WHERE g.institution_id = v_institution AND g.assignment_id = p_assignment_id
       AND institution.actor_team_work(p_assignment_id, g.team_id)
     ORDER BY g.seq;
END
$$;
REVOKE ALL ON FUNCTION institution.team_deadline_grants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.team_deadline_grants(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The team's document honours the team's late exception; any other work keeps
-- the student's own. Changed in place as 20261224040000 did; the replacement
-- must apply exactly once.
DO $do$
DECLARE
  v_def text;
  v_new text;
  v_old text := $p$coalesce(CASE WHEN app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NULL
                     THEN app.student_late_exception_until(v_project.assignment_id) END, '-infinity'::timestamptz)$p$;
BEGIN
  v_def := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'TIM-ROK-IZNIMKA-SRV: the late exception of app.request_submission is not found once';
  END IF;
  v_new := replace(v_def, v_old,
    $p$coalesce(CASE WHEN app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NULL
                     THEN app.student_late_exception_until(v_project.assignment_id)
                     ELSE app.team_late_exception_until(v_project.assignment_id) END, '-infinity'::timestamptz)$p$);
  IF v_new = v_def THEN
    RAISE EXCEPTION 'TIM-ROK-IZNIMKA-SRV: app.request_submission is unchanged';
  END IF;
  EXECUTE v_new;
END
$do$;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6),
-- and a team's submission accepted by a grant cannot go back to a deadline
-- that refuses it. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'TIM-ROK-IZNIMKA-SRV (20261224060000) does not go down; recreate the local database';
END
$$;
