-- 5-M21-SRV (20261231050000): a submission made after its deadline is shown with that deadline and the rule about
-- late submissions that stood at it, the same to the student and to a reader of the work; a rule set after the
-- deadline is never given as that rule. Nobody else reads it, and an assignment that does not exist reads the same
-- (C-23). Every person, assignment and date is invented (fixtures/institution.inc); everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Each late submission as attempt:how late:rule:how long before the deadline the rule was set.
CREATE FUNCTION pg_temp.late(p_actor text, p_call text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(concat_ws(':', attempt, requested_at - due_at, coalesce(late_submission_allowed::text, 'none'),
                 coalesce(consequence, '-'), due_at - rule_set_at), ' | ' ORDER BY attempt), 'nothing') FROM app.%s $q$, p_call))
$$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.late(p_actor, format('my_late_submissions({%s})', p_assignment))
$$;
CREATE FUNCTION pg_temp.theirs(p_actor text, p_student text DEFAULT 'ana', p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.late(p_actor, format('teacher_late_submissions({%s}, {%s})', p_assignment, p_student))
$$;

-- Grants: the application calls the two readers; what they are built of has no access check and is nobody else's.
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_identity', 'ductus_evidence', 'public']) r
      CROSS JOIN unnest(ARRAY['my_late_submissions(uuid)', 'teacher_late_submissions(uuid,uuid)',
                              'late_submissions_with_rule(uuid,uuid)', 'late_submissions_of(uuid,uuid)']) f
      WHERE has_function_privilege(r, 'app.' || f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app my_late_submissions(uuid)'), ('ductus_app teacher_late_submissions(uuid,uuid)'),
            ('ductus_identity my_late_submissions(uuid)'), ('ductus_identity teacher_late_submissions(uuid,uuid)'),
            ('ductus_identity late_submissions_with_rule(uuid,uuid)'),
            ('ductus_identity late_submissions_of(uuid,uuid)'), ('ductus_evidence late_submissions_of(uuid,uuid)') $$,
  'only the application reads, through the two checked readers');

SELECT is(pg_temp.mine('ana'), 'nothing', 'before any submission there is nothing late');

-- Ana submits three times: exactly at her deadline of ten days ago, 90 seconds after it, and after a deadline moved to
-- two days ago. Dora submits late too.
CREATE TEMP TABLE made (n integer, who text, project text, document text, attempt integer, due_at timestamptz, late interval);
INSERT INTO made VALUES
  (1, 'ana', 'project-a', 'doc-a', 1, now() - interval '10 days', '0'),
  (2, 'ana', 'project-a', 'doc-a', 2, now() - interval '10 days', '90 seconds'),
  (3, 'ana', 'project-a', 'doc-a', 3, now() - interval '2 days', '1 day'),
  (4, 'dora', 'project-d', 'doc-d', 1, now() - interval '30 days', '1 second');
GRANT SELECT ON made TO ductus_evidence;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('a'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT d.document, pg_temp.id('fak_a'), d.revision, nullif(d.revision, 0) - 1, pg_temp.id(d.who), pg_temp.h('a')
  FROM (VALUES ('doc-a', 'ana', 1), ('doc-a', 'ana', 2), ('doc-a', 'ana', 3), ('doc-d', 'dora', 0), ('doc-d', 'dora', 1))
    AS d (document, who, revision);
-- One at a time: a submission belongs to the newest request.
DO $$
DECLARE
  m record;
  v_id uuid;
BEGIN
  FOR m IN SELECT * FROM made ORDER BY n LOOP
    INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id, document_id,
      principal_id, revision, content_hash, requested_at, due_at, attempt)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 2, m.project, m.document, pg_temp.id(m.who), m.attempt, pg_temp.h('a'),
            m.due_at + m.late, m.due_at, m.attempt) RETURNING id INTO v_id;
    INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
      revision, artifact_hash, requested_at, due_at, request_due_at, recorded_at)
    VALUES (v_id, pg_temp.id('fak_a'), pg_temp.id(m.who), pg_temp.id('z1'), 2, m.attempt, pg_temp.h('a'),
            m.due_at + m.late, m.due_at, m.due_at, m.due_at + m.late + interval '2 seconds');
  END LOOP;
END
$$;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

SELECT is(pg_temp.mine('ana'), '2:00:01:30:none:- | 3:1 day:none:-',
  'a rule recorded only now is not given as the rule at an earlier deadline; a submission at the deadline is not late');

-- The record of the rule: set 20 days ago, changed 5 days ago and once more after both deadlines.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_late_rule_change (assignment_id, institution_id, late_submission_allowed, consequence, set_at)
VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'Manje bodova.', now() - interval '20 days'),
       (pg_temp.id('z1'), pg_temp.id('fak_a'), true, NULL, now() - interval '5 days'),
       (pg_temp.id('z1'), pg_temp.id('fak_a'), false, 'Kasnije pravilo.', now() - interval '1 day');
RESET ROLE;
SELECT is(pg_temp.mine('ana'), '2:00:01:30:true:Manje bodova.:10 days | 3:1 day:true:-:3 days',
  'each late submission carries the last rule set by its own deadline, and since when');
SELECT is(pg_temp.theirs('vesna'), pg_temp.mine('ana'), 'the teacher sees exactly what the student sees');
SELECT is(pg_temp.mine('dora'), '1:00:00:01:none:-', 'Dora reads only her own; no rule had been set by her deadline');
SELECT is(pg_temp.theirs('vesna', 'dora'), pg_temp.mine('dora'), 'and the teacher the same');

-- A rule set exactly at the deadline stood at it.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_late_rule_change (assignment_id, institution_id, late_submission_allowed, consequence, set_at)
VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'Točno na rok.', now() - interval '30 days');
RESET ROLE;
SELECT is(pg_temp.mine('dora'), '1:00:00:01:true:Točno na rok.:00:00:00', 'a rule set exactly at the deadline stood at it');

-- Who else asks reads the same refusal as for an assignment that does not exist.
SELECT is(pg_temp.mine(c.actor, c.assignment), c.result, format('own read: %s on %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('vesna', 'z1', 'ZD403: forbidden'), ('marko', 'z1', 'ZD403: forbidden'), ('nina', 'z1', 'ZD403: forbidden'),
  ('boris', 'z1', 'ZD403: forbidden'), ('iva', 'z1', 'ZD403: forbidden'), ('tomo', 'z1', 'ZD403: forbidden'),
  ('ana', 'z3', 'ZD403: forbidden'), ('ana', 'nobody', 'ZD403: forbidden'), ('anon', 'z1', 'ZD401: not authenticated'),
  ('tomo', 'z3', 'nothing')
) AS c (actor, assignment, result);
SELECT is(pg_temp.theirs(c.actor, c.student, c.assignment), c.result,
  format('reader: %s of %s on %s: %s', c.actor, c.student, c.assignment, c.result))
FROM (VALUES
  ('ana', 'ana', 'z1', 'ZD403: forbidden'), ('dora', 'ana', 'z1', 'ZD403: forbidden'), ('marko', 'ana', 'z1', 'ZD403: forbidden'),
  ('nina', 'ana', 'z1', 'ZD403: forbidden'), ('petra', 'ana', 'z1', 'ZD403: forbidden'), ('boris', 'ana', 'z1', 'ZD403: forbidden'),
  ('iva', 'ana', 'z1', 'ZD403: forbidden'), ('tomo', 'ana', 'z1', 'ZD403: forbidden'), ('vesna', 'tomo', 'z1', 'ZD403: forbidden'),
  ('vesna', 'nobody', 'z1', 'ZD403: forbidden'), ('vesna', 'ana', 'z3', 'ZD403: forbidden'), ('vesna', 'ana', 'nobody', 'ZD403: forbidden'),
  ('anon', 'ana', 'z1', 'ZD401: not authenticated'), ('petra', 'tomo', 'z3', 'nothing')
) AS c (actor, student, assignment, result);

SELECT * FROM finish();
ROLLBACK;
