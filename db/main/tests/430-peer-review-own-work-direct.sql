-- ARH-D4: the rule of 429 in a round without moderation, where a review is
-- published at once, and with two reviews per student: every review of the
-- teacher's own work is left out, and a review they wrote is withdrawn only by
-- another teacher. Invented data only (fixtures/peer-review.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
\ir fixtures/peer-review.inc

SELECT is(pg_temp.set_round('vesna', 2), 'ok', 'a round of two reviews each, without moderation');
SELECT pg_temp.submit(ARRAY['dora','boris','ivo','jana','karlo']);
SELECT is(pg_temp.ask('vesna', 'SELECT app.allocate_peer_review({z1})'), '10', 'ten allocations');
SELECT is(pg_temp.review(p.name, a.id, pg_temp.good_review()), 'ok', p.name || ' reviews the work of ' || w.name)
  FROM institution.peer_review_allocation a JOIN person p ON p.id = a.reviewer_id JOIN person w ON w.id = a.author_id
 ORDER BY p.name, w.name;

-- Ivo leaves the course as a student and teaches it.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ivo') AND member_to IS NULL;
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ivo'), 'teacher', pg_temp.id('iva'), now());
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ivo'), 'teacher');

-- What the actor lists: all the reviews, those of Ivo's work and those Ivo wrote.
CREATE FUNCTION pg_temp.listed(p_actor text, p_fn text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT concat_ws('/', count(*), count(*) FILTER (WHERE author_id = {ivo}),
    count(*) FILTER (WHERE reviewer_id = {ivo})) FROM app.%s({z1}) $q$, p_fn))
$$;
SELECT is(pg_temp.listed('vesna', f), '10/2/2', 'Vesna lists every review: ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);
SELECT is(pg_temp.listed('ivo', f), '8/0/2', 'Ivo lists neither of the two of his work, and the two he wrote: ' || f)
  FROM (VALUES ('peer_review_overview'), ('peer_review_overview_v2')) AS v (f);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'usefulness' $$), c.n,
  c.actor || ' reads the usefulness of ' || c.n || ' reviews') FROM (VALUES ('vesna', '10'), ('ivo', '8')) AS c (actor, n);

-- Withdrawing each of the ten: Ivo not the two of his work nor the two he wrote.
CREATE TEMP TABLE own AS
SELECT r.id, a.author_id = pg_temp.id('ivo') OR a.reviewer_id = pg_temp.id('ivo') AS ivos
  FROM institution.peer_review r JOIN institution.peer_review_allocation a ON a.id = r.task_id;
SELECT is(pg_temp.msg('ivo', format('SELECT app.withdraw_peer_review({z1}, %L, ''Razlog'')', o.id)),
          CASE WHEN o.ivos THEN 'ZD404: not found' ELSE 'ok' END,
          'Ivo and a review ' || CASE WHEN o.ivos THEN 'of his work or of his own' ELSE 'of others' END)
  FROM own o ORDER BY o.ivos DESC, o.id;
SELECT is((SELECT count(*) FROM institution.peer_review_withdrawal), 6::bigint, 'Ivo withdrew only the other six');
SELECT is(pg_temp.msg('vesna', format('SELECT app.withdraw_peer_review({z1}, %L, ''Razlog'')', o.id)), 'ok', 'Vesna withdraws it')
  FROM own o WHERE o.ivos ORDER BY o.id;

SELECT * FROM finish();
ROLLBACK;
