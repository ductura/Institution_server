-- migrate:up
-- STE-UPI-1-SRV: the results of a questionnaire for its students. A teacher of the
-- course publishes the results of a closed questionnaire and may take the publication
-- back; while it stands, the students it was meant for read them, only as totals. No
-- sheet, no person and no free text leaves the database here.
--
--   app.publish_questionnaire_results  a teacher of the course; ZD409 for a
--                                      questionnaire that is not closed or has fewer
--                                      than 5 sheets (the least number of the export,
--                                      questionnaire-export-v1); a repeat changes nothing
--   app.withdraw_questionnaire_results a teacher of the course; from then on it reads as
--                                      never published; without one it changes nothing
--   app.student_questionnaire_results_list  the published results the caller may read
--   app.student_questionnaire_results  one of them, a row per question. Every number
--                                      passes institution.questionnaire_counts_safe
--                                      (small counts) or is NULL, which never says why;
--                                      a text question has only the number of answers
--   app.teacher_questionnaire          also gives results_published_on
--   audit.questionnaire_results_event  who published and who took back, and when; a row
--                                      per change, never changed or deleted
--
-- app.institution_exit_sources() gains the audit table.
--
-- Meant for a student (C-23, from the relation): an open student member of the course
-- who answered it, or who was a student member while it was open. A student who came
-- after it closed, another course, another institution, a draft, an open and a not
-- published questionnaire are all the same ZD404.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit, app TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- When it was opened and closed says who it was meant for; it says nothing about a
-- sheet. NULL for a step made before this migration.
ALTER TABLE institution.questionnaire
  ADD COLUMN opened_at timestamptz,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN results_published_at timestamptz,
  -- The column is new and empty, so there is nothing to check.
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT questionnaire_results_closed_check CHECK (results_published_at IS NULL OR state = 'closed');

CREATE TABLE audit.questionnaire_results_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  questionnaire_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('published', 'withdrawn')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (questionnaire_id, institution_id) REFERENCES institution.questionnaire (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX questionnaire_results_event_questionnaire_idx
  ON audit.questionnaire_results_event (questionnaire_id, institution_id, occurred_at);
CREATE INDEX questionnaire_results_event_course_idx ON audit.questionnaire_results_event (course_id, institution_id);
CREATE INDEX questionnaire_results_event_actor_idx ON audit.questionnaire_results_event (actor_id, institution_id);
CREATE INDEX questionnaire_results_event_institution_idx
  ON audit.questionnaire_results_event (institution_id, occurred_at);
CREATE TRIGGER questionnaire_results_event_append_only BEFORE UPDATE OR DELETE ON audit.questionnaire_results_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER questionnaire_results_event_no_truncate BEFORE TRUNCATE ON audit.questionnaire_results_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
-- Forced RLS with only the owner's policy: the two functions below write it, no client reads it.
ALTER TABLE audit.questionnaire_results_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.questionnaire_results_event FORCE ROW LEVEL SECURITY;
CREATE POLICY questionnaire_results_event_owner ON audit.questionnaire_results_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.questionnaire_results_event FROM PUBLIC, ductus_app;

-- As in 20261219380000; the times are the trigger's own. The results of a closed
-- questionnaire are published or taken back; the time of a publication does not change.
CREATE OR REPLACE FUNCTION institution.reject_questionnaire_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.id, NEW.institution_id, NEW.course_id, NEW.author_id, NEW.created_on, NEW.opened_at, NEW.closed_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.institution_id, OLD.course_id, OLD.author_id, OLD.created_on,
                               OLD.opened_at, OLD.closed_at)
     AND (NEW.results_published_at IS NOT DISTINCT FROM OLD.results_published_at
          OR NEW.results_published_at IS NULL
          OR (OLD.results_published_at IS NULL AND OLD.state = 'closed'))
     AND ((OLD.state = 'draft' AND NEW.state IN ('draft', 'open')
           AND (NEW.title = OLD.title OR NEW.state = 'draft'))
          OR (OLD.state = 'open' AND NEW.state IN ('open', 'closed') AND NEW.title = OLD.title)
          OR (OLD.state = 'closed' AND NEW.state = 'closed' AND NEW.title = OLD.title)) THEN
    IF OLD.state = 'draft' AND NEW.state = 'open' THEN
      NEW.opened_at := pg_catalog.now();
    ELSIF OLD.state = 'open' AND NEW.state = 'closed' THEN
      NEW.closed_at := pg_catalog.now();
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;

-- Was the questionnaire meant for this student: answered it, or was a student member
-- of its course at some time while it was open.
CREATE FUNCTION institution.questionnaire_meant_for(p_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.questionnaire_participation p
                  WHERE p.questionnaire_id = p_id AND p.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM institution.questionnaire q
                   JOIN institution.course_member m
                     ON m.course_id = q.course_id AND m.institution_id = q.institution_id
                    AND m.user_id = p_user_id AND m.role = 'student'
                  WHERE q.id = p_id AND m.member_from <= q.closed_at
                    AND (m.member_to IS NULL OR m.member_to >= coalesce(q.opened_at, q.created_on)))
$$;

-- May these counts of one question be shown: p_responses sheets, p_answers of them with an
-- answer, p_counts how many chose each option, step or value (empty: only p_answers itself
-- is shown). The only place of the rule for small counts (as partitionIsSafe in
-- server/database/course-aggregate): every count, and what is left without it, is 0 or at
-- least 5. A result in which everyone answered the same is not shown (the owner's decision of
-- 2026-12-26, docs/contracts/questionnaire-results-v1.md). NULL reads as not shown.
CREATE FUNCTION institution.questionnaire_counts_safe(p_responses integer, p_answers integer, p_counts integer[])
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_answers >= 5
     AND p_responses - p_answers NOT BETWEEN 1 AND 4
     AND p_answers <> ALL (p_counts)
     AND NOT EXISTS (SELECT 1 FROM unnest(p_counts) c (n)
                      WHERE c.n BETWEEN 1 AND 4 OR p_answers - c.n BETWEEN 1 AND 4)
$$;

CREATE FUNCTION app.publish_questionnaire_results(p_id uuid)
RETURNS date
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_state text;
  v_published timestamptz;
BEGIN
  SELECT * INTO v_ctx FROM institution.questionnaire_context(p_id, 'teacher');
  SELECT q.state, q.results_published_at INTO v_state, v_published
    FROM institution.questionnaire q WHERE q.id = p_id FOR UPDATE;
  IF v_published IS NULL THEN
    IF v_state <> 'closed'
       OR (SELECT count(*) FROM institution.questionnaire_response r WHERE r.questionnaire_id = p_id) < 5 THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_published := pg_catalog.now();
    UPDATE institution.questionnaire SET results_published_at = v_published WHERE id = p_id;
    -- The time after the lock, so that the rows stand in the order of the changes.
    INSERT INTO audit.questionnaire_results_event
      (institution_id, course_id, questionnaire_id, kind, actor_id, occurred_at)
    VALUES (v_ctx.o_institution_id, v_ctx.o_course_id, p_id, 'published', v_ctx.o_user_id, pg_catalog.clock_timestamp());
  END IF;
  RETURN v_published::date;
END
$$;

CREATE FUNCTION app.withdraw_questionnaire_results(p_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_published timestamptz;
BEGIN
  SELECT * INTO v_ctx FROM institution.questionnaire_context(p_id, 'teacher');
  -- The lock first, so that it waits for a publication that is just being made.
  SELECT q.results_published_at INTO v_published
    FROM institution.questionnaire q WHERE q.id = p_id FOR UPDATE;
  IF v_published IS NOT NULL THEN
    UPDATE institution.questionnaire SET results_published_at = NULL WHERE id = p_id;
    INSERT INTO audit.questionnaire_results_event
      (institution_id, course_id, questionnaire_id, kind, actor_id, occurred_at)
    VALUES (v_ctx.o_institution_id, v_ctx.o_course_id, p_id, 'withdrawn', v_ctx.o_user_id, pg_catalog.clock_timestamp());
  END IF;
END
$$;

CREATE FUNCTION app.student_questionnaire_results_list()
RETURNS TABLE (id uuid, course_id uuid, title text, published_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT q.id, q.course_id, q.title, q.results_published_at::date
    FROM institution.questionnaire q
    JOIN institution.course_member m
      ON m.course_id = q.course_id AND m.institution_id = q.institution_id AND m.user_id = v_user
     AND m.role = 'student' AND m.member_to IS NULL
   WHERE q.institution_id = v_institution AND q.results_published_at IS NOT NULL
     AND institution.questionnaire_meant_for(q.id, v_user)
   ORDER BY q.results_published_at DESC, q.id;
END
$$;

CREATE FUNCTION app.student_questionnaire_results(p_id uuid)
RETURNS TABLE (questionnaire_id uuid, course_id uuid, title text, published_on date, response_count integer,
               question_id uuid, ord integer, kind text, body text,
               answer_count integer, options jsonb, steps jsonb, mean double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.questionnaire_context(p_id, 'student');
  IF NOT EXISTS (SELECT 1 FROM institution.questionnaire q WHERE q.id = p_id AND q.results_published_at IS NOT NULL)
     OR NOT institution.questionnaire_meant_for(p_id, v_ctx.o_user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT q.id, q.course_id, q.title, q.results_published_at::date, n.responses,
         x.id, x.ord, x.kind, x.body,
         CASE WHEN institution.questionnaire_counts_safe(n.responses, n.answers, '{}') THEN n.answers END,
         CASE WHEN x.kind IN ('single', 'multiple') AND s.shown THEN d.cells END,
         CASE WHEN x.kind = 'scale' AND s.shown THEN d.cells END,
         -- The mean says as much as the counts it comes from, so it is shown only with counts that
         -- may be shown; for a number those are the counts of its different values.
         CASE WHEN x.kind IN ('scale', 'number') AND s.shown THEN
           (SELECT round(avg((a.value #>> '{}')::numeric), 2)::double precision
              FROM institution.questionnaire_answer a WHERE a.question_id = x.id) END
    FROM institution.questionnaire q
    JOIN institution.questionnaire_question x ON x.questionnaire_id = q.id
    CROSS JOIN LATERAL (
      SELECT (SELECT count(*)::integer FROM institution.questionnaire_response r WHERE r.questionnaire_id = q.id) AS responses,
             (SELECT count(*)::integer FROM institution.questionnaire_answer a WHERE a.question_id = x.id) AS answers) n
    CROSS JOIN LATERAL (
      SELECT array_agg(k.n) AS counts,
             jsonb_agg(k.cell || jsonb_build_object('count', k.n) ORDER BY k.place) AS cells
        FROM (SELECT o.i AS place, jsonb_build_object('code', o.v ->> 'code', 'label', o.v ->> 'label') AS cell,
                     (SELECT count(*)::integer FROM institution.questionnaire_answer a
                       WHERE a.question_id = x.id
                         AND CASE x.kind WHEN 'single' THEN a.value = o.v -> 'code'
                                         ELSE a.value @> jsonb_build_array(o.v -> 'code') END) AS n
                FROM jsonb_array_elements(CASE WHEN x.kind IN ('single', 'multiple') THEN x.options END)
                     WITH ORDINALITY o (v, i)
              UNION ALL
              SELECT s.v, jsonb_build_object('value', s.v),
                     (SELECT count(*)::integer FROM institution.questionnaire_answer a
                       WHERE a.question_id = x.id AND a.value = to_jsonb(s.v))
                FROM generate_series((x.scale ->> 'min')::integer, (x.scale ->> 'max')::integer) s (v)
               WHERE x.kind = 'scale'
              UNION ALL
              SELECT 0, NULL, count(*)::integer FROM institution.questionnaire_answer a
               WHERE a.question_id = x.id AND x.kind = 'number' GROUP BY a.value) k) d
    CROSS JOIN LATERAL (SELECT institution.questionnaire_counts_safe(n.responses, n.answers, d.counts) AS shown) s
   WHERE q.id = p_id ORDER BY x.ord;
END
$$;

-- The columns of the answer change, so it is dropped and made again in this transaction
-- (the callers read the columns by name).
-- squawk-ignore ban-drop-function
DROP FUNCTION app.teacher_questionnaire(uuid);
-- One questionnaire with its questions in order, for its teachers (one row per question),
-- and the day its results were published.
CREATE FUNCTION app.teacher_questionnaire(p_id uuid)
RETURNS TABLE (questionnaire_id uuid, course_id uuid, title text, state text,
               question_id uuid, ord integer, kind text, body text, options jsonb, scale jsonb,
               results_published_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.questionnaire_context(p_id, 'teacher');
  RETURN QUERY
  SELECT q.id, q.course_id, q.title, q.state, x.id, x.ord, x.kind, x.body, x.options, x.scale,
         q.results_published_at::date
    FROM institution.questionnaire q
    JOIN institution.questionnaire_question x ON x.questionnaire_id = q.id
   WHERE q.id = p_id ORDER BY x.ord;
END
$$;

REVOKE ALL ON FUNCTION institution.questionnaire_meant_for(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.questionnaire_counts_safe(integer, integer, integer[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.publish_questionnaire_results(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.withdraw_questionnaire_results(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_questionnaire_results_list() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_questionnaire_results(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_questionnaire(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.publish_questionnaire_results(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.withdraw_questionnaire_results(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_questionnaire_results_list() TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_questionnaire_results(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_questionnaire(uuid) TO ductus_app;

DO $$
DECLARE
  v_line constant text := '    (''audit.profile_tools_event'', 26, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'STE-UPI-1-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''audit.questionnaire_results_event'', 26, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''audit.questionnaire_results_event'', 26, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.student_questionnaire_results(uuid);
DROP FUNCTION app.student_questionnaire_results_list();
DROP FUNCTION app.withdraw_questionnaire_results(uuid);
DROP FUNCTION app.publish_questionnaire_results(uuid);
DROP FUNCTION institution.questionnaire_counts_safe(integer, integer, integer[]);
DROP FUNCTION institution.questionnaire_meant_for(uuid, uuid);
DROP TABLE audit.questionnaire_results_event;
DROP FUNCTION app.teacher_questionnaire(uuid);
CREATE FUNCTION app.teacher_questionnaire(p_id uuid)
RETURNS TABLE (questionnaire_id uuid, course_id uuid, title text, state text,
               question_id uuid, ord integer, kind text, body text, options jsonb, scale jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.questionnaire_context(p_id, 'teacher');
  RETURN QUERY
  SELECT q.id, q.course_id, q.title, q.state, x.id, x.ord, x.kind, x.body, x.options, x.scale
    FROM institution.questionnaire q
    JOIN institution.questionnaire_question x ON x.questionnaire_id = q.id
   WHERE q.id = p_id ORDER BY x.ord;
END
$$;
REVOKE ALL ON FUNCTION app.teacher_questionnaire(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_questionnaire(uuid) TO ductus_app;
CREATE OR REPLACE FUNCTION institution.reject_questionnaire_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.id, NEW.institution_id, NEW.course_id, NEW.author_id, NEW.created_on)
         IS NOT DISTINCT FROM (OLD.id, OLD.institution_id, OLD.course_id, OLD.author_id, OLD.created_on)
     AND ((OLD.state = 'draft' AND NEW.state IN ('draft', 'open')
           AND (NEW.title = OLD.title OR NEW.state = 'draft'))
          OR (OLD.state = 'open' AND NEW.state IN ('open', 'closed') AND NEW.title = OLD.title)
          OR (OLD.state = 'closed' AND NEW.state = 'closed' AND NEW.title = OLD.title)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
ALTER TABLE institution.questionnaire
  DROP CONSTRAINT questionnaire_results_closed_check,
  DROP COLUMN results_published_at,
  DROP COLUMN closed_at,
  DROP COLUMN opened_at;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
