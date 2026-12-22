-- ARH-S8b: a teacher reads and decides a peer review only when they reach the
-- work of its author: the same relation as for the work itself (C-23).
-- Invented data only (fixtures/peer-review.inc). Vesna taught K1 from the start,
-- Nina and "x", a student of K1 before, teach it from later on, Marko teaches K2.
-- "e" and "x" wrote a work started before that, "o" one started after it.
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
INSERT INTO part VALUES ('x', 'dora'), ('e', 'boris'), ('o', 'ivo');
CREATE FUNCTION pg_temp.who(p_role text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT who FROM part WHERE role = p_role), p_role) $$;
-- The reviewer of each of the three works submits a review: {rx}, {re} and {ro}.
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
SELECT is(pg_temp.review_of(role), 'ok', 'the review of the work of ' || role || ' is submitted') FROM (VALUES ('x'), ('e'), ('o')) AS v (role);

-- Every work but that of o started two hours ago; Nina and x teach K1 for one hour.
UPDATE evidence.project SET created_at = now() - interval '2 hours' WHERE principal_id <> pg_temp.id(pg_temp.who('o'));
UPDATE institution.course_member SET member_from = now() - interval '3 hours' WHERE course_id = pg_temp.id('k1');
UPDATE institution.course_member SET member_to = now() - interval '1 hour'
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id(pg_temp.who('x')) AND member_to IS NULL;
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id(pg_temp.who('x')), 'teacher', pg_temp.id('iva'), now());
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(pg_temp.who(t.role)), 'teacher', now() - interval '1 hour'
  FROM (VALUES ('nina'), ('x')) AS t (role);

-- The authors of the reviews a teacher lists, as roles; "-" for the two not named here.
CREATE FUNCTION pg_temp.listed(p_actor text, p_fn text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(coalesce(p.role, '-'), ',' ORDER BY coalesce(p.role, '-')), 'none')
  FROM unnest(string_to_array(pg_temp.ask(p_actor, format('SELECT string_agg(author_id::text, '','') FROM app.%s({z1})', p_fn)), ',')) a
  LEFT JOIN part p ON pg_temp.id(p.who)::text = a
$$;
SELECT is(pg_temp.listed(pg_temp.who(a.who), f), a.said, a.who || ' lists ' || a.said || ': ' || f)
  FROM (VALUES ('vesna', '-,-,e,o,x'), ('nina', 'o'), ('x', 'o')) AS a (who, said)
  CROSS JOIN (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);

CREATE FUNCTION pg_temp.act(p_actor text, p_call text, p_role text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.msg(pg_temp.who(p_actor), CASE p_call
    WHEN 'detail' THEN format('SELECT * FROM app.peer_review_detail({z1}, {r%s})', p_role)
    WHEN 'approve' THEN format('SELECT app.moderate_peer_review({z1}, {r%s}, ''approve'', NULL)', p_role)
    WHEN 'return' THEN format('SELECT app.moderate_peer_review({z1}, {r%s}, ''return'', ''Dopuni'')', p_role)
    WHEN 'withdraw' THEN format('SELECT app.withdraw_peer_review({z1}, {r%s}, ''Razlog'')', p_role) END)
$$;
SELECT is(pg_temp.act(a.who, c.call, r.role), 'ZD404: not found', format('%s: no %s of the review of %s', a.who, c.call, r.role))
  FROM (VALUES ('nina'), ('x')) AS a (who) CROSS JOIN (VALUES ('detail'), ('approve'), ('return')) AS c (call)
  CROSS JOIN (VALUES ('x'), ('e')) AS r (role);
SELECT is(pg_temp.act('marko', c.call, 'o'), 'ZD404: not found', 'the teacher of another course: no ' || c.call)
  FROM (VALUES ('detail'), ('approve'), ('withdraw')) AS c (call);
-- Marko taught K1 before: a relation that ended is no relation, although the
-- boundary alone refuses nothing to a person without an open membership.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from, member_to)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '3 hours', now() - interval '1 hour');
SELECT is(pg_temp.act('marko', c.call, r.role), 'ZD404: not found', format('a former teacher of the course: no %s of the review of %s', c.call, r.role))
  FROM (VALUES ('detail'), ('approve'), ('return'), ('withdraw')) AS c (call) CROSS JOIN (VALUES ('x'), ('o')) AS r (role);
SELECT is(pg_temp.msg('marko', format('SELECT * FROM app.%s({z1})', f)), 'ZD404: not found', 'and no ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2'), ('peer_review_calibration_overview')) AS v (f);
SELECT is((SELECT count(*) FROM institution.peer_review_decision), 0::bigint, 'and no decision is written');
SELECT is((SELECT count(*) FROM institution.peer_review_withdrawal), 0::bigint, 'and no withdrawal');
SELECT is(pg_temp.act(a.who, 'detail', 'o'), 'ok', a.who || ' reads the review of a work they reach') FROM (VALUES ('vesna'), ('nina'), ('x')) AS a (who);
SELECT is(pg_temp.act('vesna', 'detail', r.role), 'ok', 'Vesna reads the review of ' || r.role) FROM (VALUES ('x'), ('e')) AS r (role);
-- Nina also takes a group with "e": the review of that work opens, no other.
-- An act is undone, for the checks below.
CREATE FUNCTION pg_temp.tried(p_call text, p_role text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_said text;
BEGIN
  v_said := pg_temp.act('nina', p_call, p_role);
  RAISE EXCEPTION USING ERRCODE = 'ZZ433';
EXCEPTION WHEN SQLSTATE 'ZZ433' THEN RETURN v_said;
END
$$;
CREATE FUNCTION pg_temp.place(p_open boolean) RETURNS void LANGUAGE sql AS $$
  UPDATE institution.seminar_group_teacher SET valid_to = CASE WHEN p_open THEN NULL ELSE now() END WHERE group_id = pg_temp.id('g433')
$$;
INSERT INTO ref VALUES ('g433', '00000000-0000-4000-8000-000000043301');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g433'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Skupina 433', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('g433'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(pg_temp.who('e')), pg_temp.id('vesna'), now() - interval '3 hours');
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('g433'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'), now() - interval '3 hours');
SELECT is(pg_temp.listed('nina', f), 'e,o', 'with a place in the group Nina lists e,o: ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);
SELECT is(pg_temp.tried(c.call, r.role), r.said, format('with a place in the group: %s of the review of %s', c.call, r.role))
  FROM (VALUES ('detail'), ('approve'), ('return')) AS c (call) CROSS JOIN (VALUES ('e', 'ok'), ('x', 'ZD404: not found')) AS r (role, said);
SELECT pg_temp.place(false);

SELECT is(pg_temp.act('nina', 'approve', 'o'), 'ok', 'Nina approves the review of a work she reaches');
SELECT is(pg_temp.act('vesna', 'approve', r.role), 'ok', 'Vesna approves the review of ' || r.role) FROM (VALUES ('x'), ('e')) AS r (role);

-- Published reviews: the usefulness rows name a reviewer beside a review.
CREATE FUNCTION pg_temp.useful(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(f.name, ',' ORDER BY f.name)
  FROM unnest(string_to_array(pg_temp.ask(pg_temp.who(p_actor), $q$ SELECT string_agg(review_id::text, ',')
         FROM app.peer_review_calibration_overview({z1}) WHERE part = 'usefulness' $q$), ',')) u
  JOIN ref f ON f.val = u
$$;
SELECT is(pg_temp.useful(a.who), a.said, a.who || ' reads the usefulness of ' || a.said)
  FROM (VALUES ('vesna', 're,ro,rx'), ('nina', 'ro'), ('x', 'ro')) AS a (who, said);
SELECT is(pg_temp.act(a.who, 'withdraw', r.role), 'ZD404: not found', format('%s: no withdrawal of the review of %s', a.who, r.role))
  FROM (VALUES ('nina'), ('x')) AS a (who) CROSS JOIN (VALUES ('x'), ('e')) AS r (role);
SELECT pg_temp.place(true);
SELECT is(pg_temp.useful('nina'), 're,ro', 'with a place in the group Nina reads the usefulness of re,ro');
SELECT is(pg_temp.tried('withdraw', r.role), r.said, 'with a place in the group: withdraw of the review of ' || r.role)
  FROM (VALUES ('e', 'ok'), ('x', 'ZD404: not found')) AS r (role, said);
SELECT pg_temp.place(false);
SELECT is(pg_temp.act('nina', 'withdraw', 'o'), 'ok', 'Nina withdraws the review of a work she reaches');

-- ARH-D4: the holder the course is handed to reaches the started works.
SELECT is(pg_temp.msg('vesna', 'SELECT institution.set_course_holder({k1}, {vesna})'), 'ok', 'Vesna holds K1');
SELECT is(pg_temp.msg('iva', 'SELECT institution.hand_over_course({k1}, {marko}, {vesna})'), 'ok', 'Iva hands K1 over to Marko');
SELECT is(pg_temp.listed('marko', 'peer_review_overview_v2'), '-,-,e,o,x', 'the new holder lists every review');
SELECT is(pg_temp.act('marko', c.call, 'e'), 'ok', 'the new holder: ' || c.call) FROM (VALUES ('detail'), ('withdraw')) AS c (call);
SELECT is(pg_temp.act('vesna', 'detail', 'e'), 'ZD404: not found', 'the previous holder no longer');

SELECT * FROM finish();
ROLLBACK;
