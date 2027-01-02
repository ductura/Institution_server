-- The state of an assignment whose work belongs to a team
-- (docs/contracts/work-team-v1.md, "Zajednički dokument"): each present member
-- reads the state of the team's document, the holder keeps it while teams are
-- switched off, a former member has nothing started, and nobody else is
-- answered. Every reader of the caller's own submission follows the same rule:
-- state, confirmation code, history and withdrawal terms. Personas of
-- institution.inc and evidence-acceptance.inc on Z1 of K1 (Vesna): doc-a is
-- Ana's work, and Ana and Dora are the team. Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('nina', 'Nina', 'Kovač')) AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'student'
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id('nina'));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
  FROM (VALUES ('dora'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s.who));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;

-- The team's state and the submission state of the caller, as ductus_app reads them.
CREATE FUNCTION pg_temp.state(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', p_actor,
    coalesce(pg_temp.ask(p_actor, 'SELECT app.my_team_work_state({z1})'), '-'),
    pg_temp.ask(p_actor, 'SELECT state FROM app.my_submission_state({z1})'))
$$;
-- What the other readers of the caller's own submission answer: the confirmation
-- code, the events of the history (or its refusal), and the withdrawal terms.
CREATE FUNCTION pg_temp.reads(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', p_actor,
    pg_temp.ask(p_actor, 'SELECT outcome FROM app.my_submission_confirmation_code({z1})'),
    split_part(pg_temp.ask(p_actor, 'SELECT count(*)::text FROM app.my_submission_history({z1})'), ':', 1),
    pg_temp.ask(p_actor, 'SELECT concat_ws(''/'', outcome, allowed) FROM app.my_withdrawal_terms({z1})'))
$$;
-- One step of a case, 'who action [whom]'; an unexpected answer ends the test.
CREATE FUNCTION pg_temp.step(p_step text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  who text := split_part(p_step, ' ', 1);
  act text := split_part(p_step, ' ', 2);
  whom text := split_part(p_step, ' ', 3);
  team uuid := (SELECT m.team_id FROM institution.work_team_members_now(pg_temp.id('z1')) m
                 WHERE m.student_id = pg_temp.id(nullif(whom, '')));
  answer text;
BEGIN
  IF act = 'write' THEN
    answer := pg_temp.call(who, 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64));
  ELSIF act = 'record' THEN
    answer := pg_temp.ask(who, format('SELECT outcome FROM app.record_submission(%L, pg_temp.h(''d''))',
      (SELECT q.id FROM evidence.submission_request q WHERE q.document_id = 'doc-a')));
  ELSIF act = 'end' THEN
    UPDATE institution.course_member SET member_to = now()
     WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id(who) AND member_to IS NULL;
    answer := CASE WHEN FOUND THEN 'ok' END;
  ELSIF act = 'return' THEN
    INSERT INTO evidence.submission_return
      (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
    SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', pg_temp.id(who), 'Izmišljeni komentar.'
      FROM evidence.submission s WHERE s.assignment_id = pg_temp.id('z1');
    answer := 'ok';
  ELSE
    answer := pg_temp.ask(who, CASE act
      WHEN 'create' THEN $$ SELECT 'ok' FROM app.team_action({z1}, 'create', NULL) $$
      WHEN 'join' THEN format($$ SELECT 'ok' FROM app.team_action({z1}, 'join', %L) $$, team)
      WHEN 'leave' THEN $$ SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL) $$
      WHEN 'remove' THEN format($$ SELECT 'ok' FROM app.teacher_team_member({z1}, %L, {%s}, 'remove') $$, team, whom)
      WHEN 'start' THEN 'SELECT outcome FROM app.open_student_work({z1}, true)'
      WHEN 'request' THEN $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$
      WHEN 'off' THEN $$ SELECT 'ok' FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document') $$
    END);
  END IF;
  IF answer IS NULL OR answer NOT IN ('ok', 'opened', 'reserved', 'requested', 'recorded') THEN
    RAISE EXCEPTION 'step "%": %', p_step, answer;
  END IF;
END
$f$;
-- What each student reads after the steps, which are then rolled back.
CREATE FUNCTION pg_temp.after(p_steps text, p_view text DEFAULT 'state') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  s text;
  seen text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY string_to_array(p_steps, ', ') LOOP PERFORM pg_temp.step(s); END LOOP;
    seen := (SELECT string_agg(CASE p_view WHEN 'state' THEN pg_temp.state(w.who) ELSE pg_temp.reads(w.who) END, ' | ' ORDER BY w.who)
               FROM (VALUES ('ana'), ('dora'), ('nina')) AS w (who));
    RAISE EXCEPTION USING ERRCODE = 'ZZ446';
  EXCEPTION WHEN SQLSTATE 'ZZ446' THEN NULL;
  END;
  RETURN seen;
END
$f$;

-- 0. Who may ask, and as whom the functions answer.
SELECT is((SELECT string_agg(r.rolname, ' ' ORDER BY r.rolname) FROM pg_catalog.pg_roles r
            WHERE r.rolname IN ('ductus_app', 'ductus_auth', 'ductus_worker', 'ductus_identity', 'ductus_evidence', 'ductus_migrator')
              AND has_function_privilege(r.oid, f.sig, 'EXECUTE')), f.roles, f.sig || ': who executes it')
FROM (VALUES ('app.my_team_work_state(uuid)', 'ductus_app ductus_evidence'),
             ('app.work_team_now(uuid,uuid)', 'ductus_evidence ductus_identity'),
             ('app.my_submission_principal(uuid)', 'ductus_identity')) AS f (sig, roles);
SELECT is((SELECT concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proconfig::text,
                            has_function_privilege('public', p.oid, 'EXECUTE'))
             FROM pg_catalog.pg_proc p WHERE p.oid = f.sig::regprocedure),
  f.owner || ' t s {"search_path=\"\""} f', f.sig || ': owner, rights, volatility and search path; nothing for PUBLIC')
FROM (VALUES ('app.my_team_work_state(uuid)', 'ductus_evidence'), ('app.work_team_now(uuid,uuid)', 'ductus_identity'),
             ('app.my_submission_principal(uuid)', 'ductus_identity'), ('app.my_submission_state(uuid)', 'ductus_identity'),
             ('app.my_submission_confirmation_code(uuid)', 'ductus_identity'),
             ('app.my_unconfirmed_submission_receipt(uuid)', 'ductus_identity'),
             ('app.my_submission_history(uuid)', 'ductus_identity'),
             ('app.my_withdrawal_terms(uuid)', 'ductus_identity')) AS f (sig, owner);

-- 1. No team: the caller's own work says its state.
SELECT is(pg_temp.state(a.who), a.who || ' - ' || a.submission, a.who || ' without a team')
FROM (VALUES ('ana', 'none'), ('dora', 'none'), ('nina', 'none'), ('vesna', 'not_found'), ('marko', 'not_found'),
             ('iva', 'not_found'), ('tomo', 'not_found'), ('lea', 'not_found'), ('petra', 'not_found')) AS a (who, submission);

-- 2. The state after each course of the team's work.
SELECT is(pg_temp.after(c.steps), c.expected, c.name)
FROM (VALUES
  ('a team without a document', 'ana create, dora join ana', 'ana - none | dora - none | nina - none'),
  ('each member of a working team', 'ana create, dora join ana, ana start',
   'ana in_progress none | dora in_progress none | nina - none'),
  ('a submission in the making', 'ana create, dora join ana, ana start, ana write, ana request',
   'ana in_progress none | dora in_progress none | nina - none'),
  ('a submitted document', 'ana create, dora join ana, ana start, ana write, ana request, ana record',
   'ana submitted ceka | dora submitted ceka | nina - none'),
  ('a returned document', 'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return',
   'ana returned none | dora returned none | nina - none'),
  ('the holder left', 'ana create, dora join ana, ana start, ana leave',
   'ana not_started not_found | dora in_progress none | nina - none'),
  ('the teacher removed the holder', 'ana create, dora join ana, ana start, vesna remove ana',
   'ana not_started not_found | dora in_progress none | nina - none'),
  ('the holder left and the team submitted',
   'ana create, dora join ana, ana start, ana write, ana leave, dora request, dora record',
   'ana not_started not_found | dora submitted ceka | nina - none'),
  ('the holder left after a return',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, ana leave',
   'ana not_started not_found | dora returned none | nina - none'),
  ('the holder came back', 'ana create, dora join ana, ana start, ana leave, ana join dora',
   'ana in_progress none | dora in_progress none | nina - none'),
  ('another member left', 'ana create, dora join ana, ana start, dora leave',
   'ana in_progress none | dora - none | nina - none'),
  ('the holder in a new team without a document',
   'ana create, dora join ana, ana start, ana leave, ana create, nina join ana',
   'ana not_started not_found | dora in_progress none | nina - none'),
  ('the holder in a new team with a document of another member',
   'ana create, dora join ana, ana start, ana leave, ana create, nina join ana, nina start',
   'ana in_progress none | dora in_progress none | nina in_progress none'),
  ('teams off while the team works', 'ana create, dora join ana, ana start, vesna off',
   'ana in_progress none | dora - none | nina - none'),
  ('teams off after the submission',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna off',
   'ana submitted ceka | dora - none | nina - none'),
  ('teams off after a return',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, vesna off',
   'ana returned none | dora - none | nina - none'),
  ('teams off after the holder left', 'ana create, dora join ana, ana start, ana leave, vesna off',
   'ana not_started not_found | dora - none | nina - none')
) AS c (name, steps, expected);

-- The other readers of the same submission, in the same places.
SELECT is(pg_temp.after(c.steps, 'reads'), c.expected, c.name || ': code, history and withdrawal terms')
FROM (VALUES
  ('a submitted document', 'ana create, dora join ana, ana start, ana write, ana request, ana record',
   'ana found 1 found/t | dora found 1 found/t | nina found 0 found/t'),
  ('the holder left and the team submitted',
   'ana create, dora join ana, ana start, ana write, ana leave, dora request, dora record',
   'ana not_found ZD403 not_found | dora found 1 found/t | nina found 0 found/t'),
  ('another member left after a return',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, dora leave',
   'ana found 1 found/t | dora found 0 found/t | nina found 0 found/t'),
  ('the holder in a new team with a document of another member',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, ana leave, ana create, nina join ana, nina start',
   'ana found 0 found/t | dora found 1 found/t | nina found 0 found/t'),
  ('teams off after the submission',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna off',
   'ana found 1 found/f | dora found 0 found/t | nina found 0 found/t'),
  ('teams off after a return',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, vesna off',
   'ana found 1 found/f | dora found 0 found/t | nina found 0 found/t'),
  ('teams off after the holder left',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna return, ana leave, vesna off',
   'ana not_found ZD403 not_found | dora found 0 found/t | nina found 0 found/t'),
  ('teams off after the holder''s enrolment ended',
   'ana create, dora join ana, ana start, ana write, ana request, ana record, vesna off, ana end',
   'ana not_found ZD403 not_found | dora found 0 found/t | nina found 0 found/t')
) AS c (name, steps, expected);

-- 3. Nobody outside the team learns its state, and no question about another person exists.
SELECT lives_ok($$ SELECT pg_temp.step(s.step) FROM unnest(ARRAY['ana create', 'dora join ana', 'ana start', 'ana write',
  'ana request', 'ana record']) WITH ORDINALITY AS s (step, n) ORDER BY s.n $$, 'the team submits');
SELECT is(pg_temp.state(a.who), a.who || ' - ' || a.submission, a.who || ' reads nothing of the submitted team')
FROM (VALUES ('nina', 'none'), ('vesna', 'not_found'), ('marko', 'not_found'), ('iva', 'not_found'), ('tomo', 'not_found'),
             ('lea', 'not_found'), ('petra', 'not_found')) AS a (who, submission);
SELECT is(pg_temp.reads(a.who), a.who || ' ' || a.answer, a.who || ' reads no code, history or withdrawal terms of it')
FROM (SELECT 'nina', 'found 0 found/t'
      UNION ALL SELECT o.who, 'not_found ZD403 not_found' FROM unnest(ARRAY['vesna', 'marko', 'iva', 'tomo', 'lea', 'petra']) AS o (who)) AS a (who, answer);
SELECT is(pg_temp.ask('anon', 'SELECT app.my_team_work_state({z1})'), NULL, 'without a session there is no answer');
SELECT is(pg_temp.ask('ana', 'SELECT app.my_team_work_state(NULL)'), NULL, 'nor without an assignment');
SELECT is(pg_temp.ask('ana', 'SELECT app.my_team_work_state({z2})'), NULL, 'nor about an assignment without a team document');
SELECT is(substr(pg_temp.ask('ana', 'SELECT app.work_team_now({z1}, {dora})::text'), 1, 5), '42501',
  'the session role does not ask for the team of a person');
SELECT is(substr(pg_temp.ask('ana', 'SELECT app.my_submission_principal({z1})::text'), 1, 5), '42501',
  'nor for the person a submission is stored under');

SELECT * FROM finish();
ROLLBACK;
