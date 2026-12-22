-- FUN-ETAPE-PREDAJA-BAZA (Daniel 29. 11., FUN2-P1): the student owner submits a milestone of
-- a course assignment, and the teacher of that course asks for a revision or approves it.
-- Personas of institution.inc and mentorship.inc, all invented: Vesna teaches K1 and its
-- assignment Z1 (doc-a is Ana's work in Z1); Marko teaches K2 and mentors Ana's zm1; Ana and
-- Dora study in K1; Iva administers fak-a; Nina's teacher role is unconfirmed; Petra and
-- Tomo are of another institution. The mentorship flow is in 220.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
\ir fixtures/work-reach.inc
SELECT no_plan();

-- The three functions keep their shape: SECURITY DEFINER, empty search_path, only the
-- application calls them.
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'], p.oid::regprocedure::text || ' is SECURITY DEFINER with an empty search_path')
  FROM pg_proc p
 WHERE p.oid IN ('app.submit_work_milestone(text,uuid)'::regprocedure,
                 'app.request_work_milestone_revision(text,uuid,text,timestamptz)'::regprocedure,
                 'app.approve_work_milestone(text,uuid,text)'::regprocedure);
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'ductus_app calls ' || f)
  FROM unnest(ARRAY['app.submit_work_milestone(text,uuid)', 'app.request_work_milestone_revision(text,uuid,text,timestamptz)',
                    'app.approve_work_milestone(text,uuid,text)']) AS f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('ductus_worker'), ('public')) AS x(r)
  CROSS JOIN unnest(ARRAY['app.submit_work_milestone(text,uuid)', 'app.request_work_milestone_revision(text,uuid,text,timestamptz)',
                          'app.approve_work_milestone(text,uuid,text)']) AS f;

-- Two milestones of Z1: the first goes through the whole flow, the second shows who may.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES ('00000000-0000-4000-8000-000000000401', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt'),
       ('00000000-0000-4000-8000-000000000402', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'Poglavlje');
RESET ROLE;

-- One call on doc-a as state|ever_submitted|submitted_revision|revision_comment|approval_message,
-- or the error.
CREATE FUNCTION pg_temp.act(p_actor text, p_fn text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT concat_ws(%L, state, ever_submitted, submitted_revision, coalesce(revision_comment, %L), coalesce(approval_message, %L)) FROM app.%s(%L%s)',
    '|', '-', '-', p_fn, 'doc-a', p_args))
$$;
CREATE FUNCTION pg_temp.submit(p_actor text, p_milestone text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.act(p_actor, 'submit_work_milestone', format(', %L::uuid', p_milestone))
$$;
CREATE FUNCTION pg_temp.revise(p_actor text, p_milestone text, p_comment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.act(p_actor, 'request_work_milestone_revision', format(', %L::uuid, %L, NULL', p_milestone, p_comment))
$$;
CREATE FUNCTION pg_temp.approve(p_actor text, p_milestone text, p_message text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.act(p_actor, 'approve_work_milestone', format(', %L::uuid, %L', p_milestone, p_message))
$$;

-- ARH-C1: the same two for the version the teacher was shown.
CREATE FUNCTION pg_temp.shown(p_actor text, p_milestone text, p_revision text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.act(p_actor, 'request_work_milestone_revision_for_revision', format(', %L::uuid, %s, %L, NULL', p_milestone, p_revision, 'Doradi.')) || ' / '
      || pg_temp.act(p_actor, 'approve_work_milestone_for_revision', format(', %L::uuid, %s, NULL', p_milestone, p_revision))
$$;

-- One call whose change is undone.
CREATE FUNCTION pg_temp.tried(p_fn text, p_args text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  BEGIN
    v_result := pg_temp.act('vesna', p_fn, p_args);
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  RETURN v_result;
END
$$;

-- Access matrix on Ana's doc-a, before anything is submitted.
SELECT is(pg_temp.submit('anon', '00000000-0000-4000-8000-000000000402'), 'ZD401: not authenticated', 'submitting needs a session');
SELECT is(pg_temp.submit('vesna', '00000000-0000-4000-8000-000000000402'), 'ZD403: forbidden', 'the course teacher cannot submit');
SELECT is(pg_temp.revise('ana', '00000000-0000-4000-8000-000000000402', 'x'), 'ZD403: forbidden', 'the student owner cannot ask for a revision');
SELECT is(pg_temp.approve('ana', '00000000-0000-4000-8000-000000000402', NULL), 'ZD403: forbidden', 'the student owner cannot approve');
SELECT is(pg_temp.submit(a, '00000000-0000-4000-8000-000000000402'), 'ZD404: not found', a || ' cannot submit')
  FROM (VALUES ('dora'), ('marko'), ('iva'), ('nina'), ('boris'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.revise(a, '00000000-0000-4000-8000-000000000402', 'x'), 'ZD404: not found', a || ' cannot ask for a revision')
  FROM (VALUES ('dora'), ('marko'), ('iva'), ('nina'), ('boris'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.approve(a, '00000000-0000-4000-8000-000000000402', NULL), 'ZD404: not found', a || ' cannot approve')
  FROM (VALUES ('dora'), ('marko'), ('iva'), ('nina'), ('boris'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.approve('vesna', '00000000-0000-4000-8000-000000000402', NULL), 'ZD409: conflict', 'the course teacher has nothing to approve yet');
SELECT is(pg_temp.revise('vesna', '00000000-0000-4000-8000-000000000402', 'x'), 'ZD409: conflict', 'nor to send back');

-- Submit, ask for a revision, submit again, approve.
SELECT is(pg_temp.submit('ana', '00000000-0000-4000-8000-000000000401'), 'submitted|t|0|-|-', 'Ana submits a course milestone');
SELECT is(pg_temp.submit('ana', '00000000-0000-4000-8000-000000000401'), 'ZD409: conflict', 'a submitted milestone cannot be submitted again');
SELECT is(pg_temp.shown('vesna', '00000000-0000-4000-8000-000000000401', r), 'ZD409: conflict / ZD409: conflict', 'another version than the one it was sent with is refused: ' || r)
  FROM unnest(ARRAY['1', 'NULL']) r;
SELECT is(pg_temp.shown(a, '00000000-0000-4000-8000-000000000401', r), e || ' / ' || e, a || ' gets the same refusal with version ' || r)
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD404: not found'), ('marko', 'ZD404: not found'), ('petra', 'ZD404: not found')) AS t(a, e), unnest(ARRAY['0', '1']) r;
SELECT is(pg_temp.tried('approve_work_milestone_for_revision', ', ''00000000-0000-4000-8000-000000000401''::uuid, 0, ''Dobro'''), 'approved|t|0|-|Dobro', 'the version the teacher was shown is approved');
SELECT is(pg_temp.tried('request_work_milestone_revision_for_revision', ', ''00000000-0000-4000-8000-000000000401''::uuid, 0, ''Doradi.'', NULL'), 'revision_requested|t|0|Doradi.|-', 'or sent back');
SELECT is((SELECT count(*)::int FROM institution.work_milestone_event WHERE milestone_id = '00000000-0000-4000-8000-000000000401'), 1, 'and only the submission is recorded');
-- Once submitted, still only the course teacher reviews it.
SELECT is(pg_temp.revise(a, '00000000-0000-4000-8000-000000000401', 'x'), e, a || ' cannot ask for a revision of the submitted milestone')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD404: not found'), ('marko', 'ZD404: not found'),
               ('iva', 'ZD404: not found'), ('petra', 'ZD404: not found')) AS t(a, e);
SELECT is(pg_temp.approve(a, '00000000-0000-4000-8000-000000000401', NULL), e, a || ' cannot approve the submitted milestone')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD404: not found'), ('marko', 'ZD404: not found'),
               ('iva', 'ZD404: not found'), ('petra', 'ZD404: not found')) AS t(a, e);
SELECT is(pg_temp.revise('vesna', '00000000-0000-4000-8000-000000000401', '   '), 'ZD422: invalid input', 'the comment is required');
SELECT is(pg_temp.revise('vesna', '00000000-0000-4000-8000-000000000401', NULL), 'ZD422: invalid input', 'the comment is not null');
SELECT is(pg_temp.revise('vesna', '00000000-0000-4000-8000-000000000401', 'Dopuni uvod'),
  'revision_requested|t|0|Dopuni uvod|-', 'the course teacher asks for a revision');
SELECT is(pg_temp.approve('vesna', '00000000-0000-4000-8000-000000000401', NULL), 'ZD409: conflict', 'a milestone under revision cannot be approved');
SELECT is(pg_temp.submit('ana', '00000000-0000-4000-8000-000000000401'), 'submitted|t|0|-|-', 'Ana submits again');
SELECT is(pg_temp.approve('vesna', '00000000-0000-4000-8000-000000000401', repeat('x', 1001)), 'ZD422: invalid input', 'the message has a limit');
SELECT is(pg_temp.approve('vesna', '00000000-0000-4000-8000-000000000401', 'Dobro'), 'approved|t|0|-|Dobro', 'the course teacher approves');
SELECT is(pg_temp.submit('ana', '00000000-0000-4000-8000-000000000401'), 'ZD409: conflict', 'an approved milestone cannot be submitted');
SELECT is(pg_temp.revise('vesna', '00000000-0000-4000-8000-000000000401', 'Opet'), 'ZD409: conflict', 'an approved milestone takes no revision request');

-- The events: who did what, in order.
SELECT is((SELECT string_agg(e.kind || ':' || p.name, ',' ORDER BY e.occurred_at, e.kind DESC)
             FROM institution.work_milestone_event e
             JOIN (VALUES ('ana'), ('vesna')) AS p(name) ON pg_temp.id(p.name) = e.actor_id
            WHERE e.milestone_id = '00000000-0000-4000-8000-000000000401'),
  'submitted:ana,revision_requested:vesna,submitted:ana,approved:vesna', 'four events: two submissions, one revision request, one approval');
SELECT is((SELECT count(*)::int FROM institution.work_milestone_event WHERE milestone_id = '00000000-0000-4000-8000-000000000402'),
  0, 'the refused calls left no event');
SELECT is(pg_temp.ask('vesna', format('SELECT string_agg(state, %L ORDER BY title) FROM app.read_work_milestone_states(%L)', ',', 'doc-a')),
  'approved,not_submitted', 'the course teacher reads the states');

-- Delete stays the mentor's.
SELECT is(pg_temp.ask('vesna', format('SELECT 1 FROM app.delete_work_milestone(%L, %L::uuid)', 'doc-a', '00000000-0000-4000-8000-000000000402')),
  'ZD403: forbidden', 'the course teacher cannot delete a milestone of a work');

-- The boundary of the course (review of #1121): a teacher who reaches the work, but not as
-- the teacher of its course, still writes no transition. On a submitted milestone, so that a
-- wider rule would let the call through instead of answering ZD403.
SELECT is(pg_temp.submit('ana', '00000000-0000-4000-8000-000000000402'), 'submitted|t|0|-|-', 'Ana submits the second milestone');
-- Marko (teacher of K2 only) teaches Ana in a seminar group of K1 that Vesna opens.
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Izmišljena grupa') $$));
SELECT is(pg_temp.ask('vesna', v.sql), 'ok', v.what)
FROM (VALUES
  (1, $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$, 'Marko becomes the teacher of the group'),
  (2, $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$, 'Ana joins the group')
) AS v (n, sql, what) ORDER BY v.n;
SELECT is(pg_temp.ask('marko', $$ SELECT institution.can('read', 'doc-a')::text $$), 'true',
  'the group teacher reaches Ana''s work');
SELECT is(pg_temp.revise('marko', '00000000-0000-4000-8000-000000000402', 'x'), 'ZD403: forbidden',
  'a teacher who reaches the work only through a seminar group cannot ask for a revision');
SELECT is(pg_temp.approve('marko', '00000000-0000-4000-8000-000000000402', NULL), 'ZD403: forbidden',
  'nor approve');
-- A minute later Marko joins the teaching team of K1: Ana's work was started before his
-- membership, so the course does not reach it (actor_course_work); the group still does.
SELECT pg_temp.tick();
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.can('read', 'doc-a')::text $$), 'true',
  'the late teacher of the course still reaches Ana''s work through the group');
SELECT is(pg_temp.revise('marko', '00000000-0000-4000-8000-000000000402', 'x'), 'ZD403: forbidden',
  'a teacher of the course whose membership began after the work cannot ask for a revision');
SELECT is(pg_temp.approve('marko', '00000000-0000-4000-8000-000000000402', NULL), 'ZD403: forbidden',
  'nor approve');
SELECT is((SELECT string_agg(e.kind, ',') FROM institution.work_milestone_event e
            WHERE e.milestone_id = '00000000-0000-4000-8000-000000000402'),
  'submitted', 'the refused calls of the group and the late teacher left no event');
-- The teacher of the course still approves the same milestone.
SELECT is(pg_temp.approve('vesna', '00000000-0000-4000-8000-000000000402', NULL), 'approved|t|0|-|-',
  'the course teacher approves the second milestone');

SELECT * FROM finish();
ROLLBACK;
