-- ARH-D4: a teacher of the course who was a student of it before reads and
-- decides the peer reviews of the course as any teacher of it, but not those of
-- their own work, nor of the shared document of a team they are or were in; a
-- review they wrote themselves they read, and another teacher decides it.
-- Invented data only (fixtures/peer-review.inc). "x" is the student who becomes a
-- teacher, "t" the holder of the document of the team x was in, "o" another author.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
\ir fixtures/peer-review.inc

SELECT is(pg_temp.ask('vesna', format('SELECT moderated::text FROM app.set_peer_review_round_v2({z1}, now() - interval ''1 hour'',
  now() + interval ''1 day'', 1, %L, true)', pg_temp.rubrics(2))), 'true', 'a moderated round of one review each');
SELECT pg_temp.submit(ARRAY['dora','boris','ivo','jana','karlo']);
SELECT is(pg_temp.ask('vesna', 'SELECT app.allocate_peer_review({z1})'), '5', 'five allocations');

CREATE TEMP TABLE part (role text PRIMARY KEY, who text NOT NULL);
GRANT SELECT ON part TO PUBLIC;
INSERT INTO part SELECT 'x', pg_temp.author_of(pg_temp.task('dora'));
INSERT INTO part
SELECT (ARRAY['t', 'o'])[row_number() OVER (ORDER BY p.name)], p.name
  FROM institution.peer_review_allocation a
  JOIN person p ON p.id = a.author_id JOIN person r ON r.id = a.reviewer_id
 WHERE NOT EXISTS (SELECT 1 FROM part WHERE who IN (p.name, r.name))
 ORDER BY p.name LIMIT 2;
CREATE FUNCTION pg_temp.who(p_role text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT who FROM part WHERE role = p_role $$;
-- The reviewer of each of the three works submits a review: {rx}, {rt} and {ro}.
CREATE FUNCTION pg_temp.review_of(p_role text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_task uuid;
  v_reviewer text;
  v_answer text;
BEGIN
  SELECT a.id, r.name INTO v_task, v_reviewer FROM institution.peer_review_allocation a JOIN person r ON r.id = a.reviewer_id
   WHERE a.author_id = pg_temp.id(pg_temp.who(p_role));
  v_answer := pg_temp.review(v_reviewer, v_task, pg_temp.good_review(), 'Osvrt ' || p_role);
  INSERT INTO ref SELECT 'r' || p_role, x.id::text FROM institution.peer_review_attempt x WHERE x.task_id = v_task;
  RETURN v_answer;
END
$$;
SELECT is(pg_temp.review_of(role), 'ok', 'the review of the work of ' || role || ' is submitted') FROM (VALUES ('x'), ('t'), ('o')) AS v (role);

-- x reviews as well, a work of someone else: {rown}.
SELECT is(pg_temp.review(pg_temp.who('x'), pg_temp.task(pg_temp.who('x')), pg_temp.good_review(), 'Moj osvrt'), 'ok', 'x submits a review');
INSERT INTO ref SELECT 'rown', a.id::text FROM institution.peer_review_attempt a WHERE a.task_id = pg_temp.task(pg_temp.who('x'));

-- x was in the team whose shared document t holds, left it, left the course and now teaches it.
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000000429', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000429', pg_temp.id(pg_temp.who(e.role)), e.action,
       pg_temp.id('vesna'), 'teacher'
  FROM (VALUES (1, 't', 'join'), (2, 'x', 'join'), (3, 'x', 'leave')) AS e (n, role, action) ORDER BY e.n;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
SELECT 'doc-pr-' || who, pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000429', pg_temp.id(who)
  FROM part WHERE role = 't';
RESET ROLE;
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id(pg_temp.who('x')) AND member_to IS NULL;
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id(pg_temp.who('x')), 'teacher', pg_temp.id('iva'), now());
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(pg_temp.who('x')), 'teacher');

-- The authors of the reviews a teacher lists, as roles; "-" for the two not named here.
CREATE FUNCTION pg_temp.listed(p_actor text, p_fn text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(coalesce(p.role, '-'), ',' ORDER BY coalesce(p.role, '-'))
  FROM unnest(string_to_array(pg_temp.ask(p_actor, format('SELECT string_agg(author_id::text, '','') FROM app.%s({z1})', p_fn)), ',')) a
  LEFT JOIN part p ON pg_temp.id(p.who)::text = a
$$;
SELECT is(pg_temp.listed('vesna', f), '-,-,o,t,x', 'Vesna lists every review: ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);
SELECT is(pg_temp.listed(pg_temp.who('x'), f), '-,-,o', 'x lists neither that of their own work nor that of the team: ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);
SELECT is(pg_temp.msg(pg_temp.who('x'), format('SELECT * FROM app.peer_review_detail({z1}, {r%s})', r)), 'ZD404: not found',
  'x does not read the review of ' || r) FROM (VALUES ('x'), ('t')) AS v (r);
SELECT is(pg_temp.ask(pg_temp.who('x'), 'SELECT general FROM app.peer_review_detail({z1}, {ro})'), 'Osvrt o', 'x reads the review of another work');
SELECT is(pg_temp.msg(pg_temp.who('x'), format('SELECT app.moderate_peer_review({z1}, {r%s}, %L, %L)', r, a, w)), 'ZD404: not found',
  'x does not ' || a || ' the review of ' || r)
  FROM (VALUES ('x'), ('t')) AS v (r) CROSS JOIN (VALUES ('approve', NULL), ('return', 'Dopuni')) AS d (a, w);
SELECT is(pg_temp.msg(pg_temp.who('x'), $$ SELECT app.moderate_peer_review({z1}, {ro}, 'approve', NULL) $$), 'ok', 'x approves the review of another work');
SELECT is((SELECT count(*) FROM institution.peer_review_decision), 1::bigint, 'only that decision is written');
SELECT is(pg_temp.msg('vesna', format('SELECT app.moderate_peer_review({z1}, {r%s}, ''approve'', NULL)', r)), 'ok', 'Vesna approves the review of ' || r)
  FROM (VALUES ('x'), ('t')) AS v (r);
-- Published reviews: the usefulness rows name a reviewer beside a review.
CREATE FUNCTION pg_temp.useful(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(f.name, ',' ORDER BY f.name)
  FROM unnest(string_to_array(pg_temp.ask(p_actor, $q$ SELECT string_agg(review_id::text, ',')
         FROM app.peer_review_calibration_overview({z1}) WHERE part = 'usefulness' $q$), ',')) u
  JOIN ref f ON f.val = u
$$;
SELECT is(pg_temp.useful('vesna'), 'ro,rt,rx', 'Vesna reads the usefulness of every published review');
SELECT is(pg_temp.useful(pg_temp.who('x')), 'ro', 'x only that of the review of another work');
SELECT is(pg_temp.msg(pg_temp.who('x'), format('SELECT app.withdraw_peer_review({z1}, {r%s}, ''Razlog'')', r)), 'ZD404: not found',
  'x does not withdraw the review of ' || r) FROM (VALUES ('x'), ('t')) AS v (r);
SELECT is(pg_temp.msg(pg_temp.who('x'), $$ SELECT app.withdraw_peer_review({z1}, {ro}, 'Razlog') $$), 'ok', 'x withdraws the review of another work');
SELECT is(pg_temp.msg('vesna', $$ SELECT app.withdraw_peer_review({z1}, {rx}, 'Razlog') $$), 'ok', 'Vesna withdraws the one of x');

-- The review x wrote: read, never decided.
SELECT is(pg_temp.ask(pg_temp.who('x'), 'SELECT general FROM app.peer_review_detail({z1}, {rown})'), 'Moj osvrt', 'x reads the review they wrote');
SELECT is(pg_temp.msg(pg_temp.who('x'), format('SELECT app.moderate_peer_review({z1}, {rown}, %L, %L)', a, w)), 'ZD404: not found',
  'x does not ' || a || ' it') FROM (VALUES ('approve', NULL), ('return', 'Dopuni')) AS d (a, w);
SELECT is(pg_temp.msg('vesna', $$ SELECT app.moderate_peer_review({z1}, {rown}, 'approve', NULL) $$), 'ok', 'Vesna approves it');
SELECT is(pg_temp.msg(pg_temp.who('x'), $$ SELECT app.withdraw_peer_review({z1}, {rown}, 'Razlog') $$), 'ZD404: not found', 'x does not withdraw it');
SELECT is(pg_temp.msg('vesna', $$ SELECT app.withdraw_peer_review({z1}, {rown}, 'Razlog') $$), 'ok', 'Vesna does');

SELECT * FROM finish();
ROLLBACK;
