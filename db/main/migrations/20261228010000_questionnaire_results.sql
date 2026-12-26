-- migrate:up
-- STE-UPI-1-SRV: the results of a questionnaire for its students. A teacher of the
-- course publishes the results of a closed questionnaire (one way); the students it
-- was meant for then read them, only as totals. No sheet, no person and no free text
-- leaves the database here.
--
--   app.publish_questionnaire_results  a teacher of the course; ZD409 for a
--                                      questionnaire that is not closed or has fewer
--                                      than 5 sheets (the least number of the export,
--                                      questionnaire-export-v1); a repeat changes nothing
--   app.student_questionnaire_results_list  the published results the caller may read
--   app.student_questionnaire_results  one of them, a row per question. A question with
--                                      fewer than 5 answers comes without any number;
--                                      a text question only with the number of answers
--   app.teacher_questionnaire          also gives results_published_on
--
-- Meant for a student (C-23, from the relation): an open student member of the course
-- who answered it, or who was a student member while it was open. A student who came
-- after it closed, another course, another institution, a draft, an open and a not
-- published questionnaire are all the same ZD404.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;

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

-- As in 20261219380000; the times are the trigger's own, and the results of a closed
-- questionnaire are published once.
CREATE OR REPLACE FUNCTION institution.reject_questionnaire_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.id, NEW.institution_id, NEW.course_id, NEW.author_id, NEW.created_on, NEW.opened_at, NEW.closed_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.institution_id, OLD.course_id, OLD.author_id, OLD.created_on,
                               OLD.opened_at, OLD.closed_at)
     AND (NEW.results_published_at IS NOT DISTINCT FROM OLD.results_published_at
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

CREATE FUNCTION app.publish_questionnaire_results(p_id uuid)
RETURNS date
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_state text;
  v_published timestamptz;
BEGIN
  PERFORM institution.questionnaire_context(p_id, 'teacher');
  SELECT q.state, q.results_published_at INTO v_state, v_published
    FROM institution.questionnaire q WHERE q.id = p_id FOR UPDATE;
  IF v_published IS NULL THEN
    IF v_state <> 'closed'
       OR (SELECT count(*) FROM institution.questionnaire_response r WHERE r.questionnaire_id = p_id) < 5 THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_published := pg_catalog.now();
    UPDATE institution.questionnaire SET results_published_at = v_published WHERE id = p_id;
  END IF;
  RETURN v_published::date;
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
  SELECT q.id, q.course_id, q.title, q.results_published_at::date,
         (SELECT count(*)::integer FROM institution.questionnaire_response r WHERE r.questionnaire_id = q.id),
         x.id, x.ord, x.kind, x.body,
         -- Below the least number nothing about the question is given, not even how few.
         CASE WHEN n.answers >= 5 THEN n.answers END,
         CASE WHEN n.answers >= 5 AND x.kind IN ('single', 'multiple') THEN
           (SELECT jsonb_agg(jsonb_build_object('code', o.v ->> 'code', 'label', o.v ->> 'label', 'count',
                     (SELECT count(*) FROM institution.questionnaire_answer a
                       WHERE a.question_id = x.id
                         AND CASE x.kind WHEN 'single' THEN a.value = o.v -> 'code'
                                         ELSE a.value @> jsonb_build_array(o.v -> 'code') END)) ORDER BY o.i)
              FROM jsonb_array_elements(x.options) WITH ORDINALITY o (v, i)) END,
         CASE WHEN n.answers >= 5 AND x.kind = 'scale' THEN
           (SELECT jsonb_agg(jsonb_build_object('value', s.v, 'count',
                     (SELECT count(*) FROM institution.questionnaire_answer a
                       WHERE a.question_id = x.id AND a.value = to_jsonb(s.v))) ORDER BY s.v)
              FROM generate_series((x.scale ->> 'min')::integer, (x.scale ->> 'max')::integer) s (v)) END,
         CASE WHEN n.answers >= 5 AND x.kind IN ('scale', 'number') THEN
           (SELECT round(avg((a.value #>> '{}')::numeric), 2)::double precision
              FROM institution.questionnaire_answer a WHERE a.question_id = x.id) END
    FROM institution.questionnaire q
    JOIN institution.questionnaire_question x ON x.questionnaire_id = q.id
    CROSS JOIN LATERAL (SELECT count(*)::integer AS answers FROM institution.questionnaire_answer a
                         WHERE a.question_id = x.id) n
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
REVOKE ALL ON FUNCTION app.publish_questionnaire_results(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_questionnaire_results_list() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_questionnaire_results(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_questionnaire(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.publish_questionnaire_results(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_questionnaire_results_list() TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_questionnaire_results(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_questionnaire(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.student_questionnaire_results(uuid);
DROP FUNCTION app.student_questionnaire_results_list();
DROP FUNCTION app.publish_questionnaire_results(uuid);
DROP FUNCTION institution.questionnaire_meant_for(uuid, uuid);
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
