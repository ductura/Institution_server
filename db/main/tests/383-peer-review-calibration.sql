-- SRV-V19-KALIBRACIJA-SRV: calibration samples, the reviewer's levels against the teacher's, and
-- the author's rating of how useful a review was. Invented data only (fixtures/peer-review.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
\ir fixtures/peer-review.inc

CREATE FUNCTION pg_temp.lv(a integer, b integer) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('r1', a, 'r2', b)::text
$$;
CREATE FUNCTION pg_temp.add_sample(who text, title text, body text, levels text, assignment text DEFAULT '{z1}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.msg(who, format('SELECT app.add_peer_review_calibration_sample(%s, %L, %L, %L::jsonb)',
                                 assignment, title, body, levels))
$$;

-- No round: a teacher has nothing to add the sample to.
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Izmišljen tekst.', pg_temp.lv(3, 3)), 'ZD404: not found',
  'no round, no sample');
SELECT is(pg_temp.set_round('vesna', 2), 'ok', 'the round is set');
SELECT pg_temp.submit(ARRAY['dora','boris','ivo','jana','karlo']);
SELECT is(pg_temp.ask('vesna', 'SELECT app.allocate_peer_review({z1})'), '10', 'allocated, two reviews each');

-- Only a teacher of the course adds a sample.
SELECT is(pg_temp.add_sample(who, 'Primjer', 'Izmišljen tekst.', pg_temp.lv(3, 3)), 'ZD404: not found',
  who || ' cannot add a sample') FROM unnest(ARRAY['ana','marko','iva','petra','tomo','dora','lena']) who;
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Izmišljen tekst.', pg_temp.lv(3, 3), '{z2}'), 'ZD404: not found',
  'a teacher of another course cannot add to this one through another assignment');
-- Invalid input.
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', '{"r1":3}'), 'ZD422: invalid input', 'a level is missing');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', '{"r1":3,"r2":3,"r3":3}'), 'ZD422: invalid input', 'an unknown rubric');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', pg_temp.lv(0, 3)), 'ZD422: invalid input', 'level 0');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', pg_temp.lv(3, 6)), 'ZD422: invalid input', 'level 6');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', '{"r1":"3","r2":3}'), 'ZD422: invalid input', 'a level as text');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', '{"r1":2.5,"r2":3}'), 'ZD422: invalid input', 'a fractional level');
SELECT is(pg_temp.add_sample('vesna', ' ', 'Tekst', pg_temp.lv(3, 3)), 'ZD422: invalid input', 'a blank title');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', '   ', pg_temp.lv(3, 3)), 'ZD422: invalid input', 'a blank text');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', repeat('a', 6001), pg_temp.lv(3, 3)), 'ZD422: invalid input', 'text too long');
SELECT is(pg_temp.add_sample('vesna', 'Primjer', 'Tekst', NULL), 'ZD422: invalid input', 'no levels');

INSERT INTO ref SELECT 's1', substr(pg_temp.ask('vesna', format('SELECT app.add_peer_review_calibration_sample({z1}, %L, %L, %L::jsonb)',
  'Prvi primjer', 'Izmišljen odlomak o jeseni.', pg_temp.lv(4, 2))), 1, 36);
SELECT ok(pg_temp.id('s1') IS NOT NULL, 'the teacher adds a sample');
INSERT INTO ref SELECT 's2', substr(pg_temp.ask('vesna', format('SELECT app.add_peer_review_calibration_sample({z1}, %L, %L, %L::jsonb)',
  'Drugi primjer', 'Izmišljen odlomak o proljeću.', pg_temp.lv(1, 5))), 1, 36);

-- The reviewer reads the samples without the teacher's levels until they have rated.
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(ord || ':' || title || ':' || (teacher_levels IS NULL) || ':' || (own_levels IS NULL),
                                          '|' ORDER BY ord) FROM app.peer_review_calibration_samples({z1}) $$),
          '1:Prvi primjer:true:true|2:Drugi primjer:true:true', 'before rating: no levels of the teacher');
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(DISTINCT rubrics::text, '') FROM app.peer_review_calibration_samples({z1}) $$),
          (SELECT rubrics::text FROM institution.peer_review_round WHERE id = (SELECT round_id FROM institution.peer_review_calibration_sample LIMIT 1)),
          'the rubrics of the round come with the sample');
-- Not a reviewer of the round: the same refusal.
SELECT is(pg_temp.code(who, 'SELECT * FROM app.peer_review_calibration_samples({z1})'), 'ZD404', who || ' reads no samples')
  FROM unnest(ARRAY['ana','marko','iva','petra','tomo','lena','maja','vesna']) who;
SELECT is(pg_temp.code('dora', 'SELECT * FROM app.peer_review_calibration_samples({z2})'), 'ZD404', 'another assignment: 404');

-- Rating.
CREATE FUNCTION pg_temp.rate(who text, sample text, levels text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.msg(who, format('SELECT 1 FROM app.rate_peer_review_calibration({z1}, %s, %L::jsonb)', sample, levels))
$$;
SELECT is(pg_temp.rate('dora', '{s1}', '{"r1":4}'), 'ZD422: invalid input', 'levels incomplete');
SELECT is(pg_temp.rate('dora', '{s1}', pg_temp.lv(4, 6)), 'ZD422: invalid input', 'level out of range');
SELECT is(pg_temp.rate('dora', quote_literal(gen_random_uuid()::text), pg_temp.lv(4, 2)), 'ZD404: not found', 'unknown sample');
SELECT is(pg_temp.rate('lena', '{s1}', pg_temp.lv(4, 2)), 'ZD404: not found', 'not a reviewer');
SELECT is(pg_temp.rate('vesna', '{s1}', pg_temp.lv(4, 2)), 'ZD404: not found', 'the teacher is not a reviewer');
SELECT is(pg_temp.ask('dora', $$ SELECT concat_ws('/', own_levels, teacher_levels, deviation) FROM app.rate_peer_review_calibration({z1}, {s1}, '{"r1":2,"r2":2}') $$),
          '{"r1": 2, "r2": 2}/{"r1": 4, "r2": 2}/{"r1": 2, "r2": 0}', 'the deviation per rubric comes back at once');
SELECT is(pg_temp.rate('dora', '{s1}', pg_temp.lv(4, 2)), 'ZD409: conflict', 'rated once only');
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(ord || ':' || coalesce(deviation::text, '-'), '|' ORDER BY ord)
                                   FROM app.peer_review_calibration_samples({z1}) $$),
          '1:{"r1": 2, "r2": 0}|2:-', 'only the rated sample shows the teacher''s levels');
SELECT is(pg_temp.ask('boris', $$ SELECT count(*) FROM app.peer_review_calibration_samples({z1}) WHERE own_levels IS NOT NULL $$), '0',
          'another reviewer sees none of dora''s ratings');
SELECT is(pg_temp.rate('boris', '{s2}', pg_temp.lv(5, 5)), 'ok', 'another reviewer rates');

-- The teacher's overview: samples, one line per sample and reviewer, no sum or rank.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'sample' $$), '2', 'two samples');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'calibration' $$), '10',
          'two samples times five reviewers');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'calibration' AND own_levels IS NOT NULL $$), '2',
          'two ratings so far');
SELECT is(pg_temp.ask('vesna', $$ SELECT deviation::text FROM app.peer_review_calibration_overview({z1})
                                   WHERE part = 'calibration' AND sample_id = {s2} AND reviewer_id = {boris} $$),
          '{"r1": 4, "r2": 0}', 'the deviation of one reviewer');
SELECT is(pg_temp.code(who, 'SELECT * FROM app.peer_review_calibration_overview({z1})'), 'ZD404', who || ' reads no overview')
  FROM unnest(ARRAY['ana','marko','iva','petra','tomo','dora','lena']) who;

-- At most five samples a round: the fifth goes in, the sixth is a conflict.
SELECT is(pg_temp.add_sample('vesna', 'Treći primjer', 'Probni odlomak 3.', pg_temp.lv(3, 3)), 'ok',
  'the third sample is added');
SELECT is(pg_temp.add_sample('vesna', 'Četvrti primjer', 'Probni odlomak 4.', pg_temp.lv(2, 4)), 'ok',
  'the fourth sample is added');
SELECT is(pg_temp.add_sample('vesna', 'Peti primjer', 'Probni odlomak 5.', pg_temp.lv(5, 5)), 'ok',
  'the fifth sample is added');
SELECT is(pg_temp.add_sample('vesna', 'Šesti primjer', 'Probni odlomak 6.', pg_temp.lv(1, 1)), 'ZD409: conflict',
  'the sixth sample is a conflict');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'sample' $$), '5',
  'five samples and no more');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM app.peer_review_calibration_samples({z1}) $$), '5', 'the reviewer reads five');

-- Usefulness: reviews of the author's own work, once, 1 to 5.
SELECT is(pg_temp.review('dora', pg_temp.task('dora'), pg_temp.good_review(), 'Prvi osvrt'), 'ok', 'a review is written');
INSERT INTO ref VALUES ('rev', (SELECT id::text FROM institution.peer_review WHERE task_id = pg_temp.task('dora')));
CREATE FUNCTION pg_temp.useful(who text, review text, rating text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.msg(who, format('SELECT 1 FROM app.rate_peer_review_usefulness({z1}, %s, %s)', review, rating))
$$;
SELECT is(pg_temp.useful('dora', '{rev}', '3'), 'ZD404: not found', 'the reviewer cannot rate their own review');
SELECT is(pg_temp.useful('vesna', '{rev}', '3'), 'ZD404: not found', 'a teacher does not rate');
SELECT is(pg_temp.useful(who, '{rev}', '3'), 'ZD404: not found', who || ' cannot rate another''s review')
  FROM (SELECT n AS who FROM unnest(ARRAY['boris','ivo','jana','karlo']) n WHERE n <> pg_temp.author_of(pg_temp.task('dora'))) q;
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), quote_literal(gen_random_uuid()::text), '3'), 'ZD404: not found', 'unknown review');
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), '{rev}', '0'), 'ZD422: invalid input', 'rating 0');
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), '{rev}', '6'), 'ZD422: invalid input', 'rating 6');
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), '{rev}', 'NULL'), 'ZD422: invalid input', 'no rating');
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), '{rev}', '4'), 'ok', 'the author rates their review');
SELECT is(pg_temp.useful(pg_temp.author_of(pg_temp.task('dora')), '{rev}', '5'), 'ZD409: conflict', 'once only');
SELECT is(pg_temp.ask('dora', 'SELECT string_agg(level::text, '','') FROM app.peer_review_usefulness_received({z1})'), '4',
          'the reviewer reads the rating without the author');
SELECT is(pg_temp.ask('boris', 'SELECT count(*) FROM app.peer_review_usefulness_received({z1})'), '0', 'another reviewer reads none of it');
SELECT is(pg_temp.code('lena', 'SELECT * FROM app.peer_review_usefulness_received({z1})'), 'ZD404', 'not a reviewer: 404');
SELECT is(pg_temp.ask('vesna', $$ SELECT level::text FROM app.peer_review_calibration_overview({z1})
                                   WHERE part = 'usefulness' AND review_id = {rev} $$), '4', 'the teacher reads it');
-- A withdrawn review can no longer be rated or read as rated.
SELECT is(pg_temp.ask('vesna', $$ SELECT app.withdraw_peer_review({z1}, {rev}, 'Razlog') $$), (SELECT val FROM ref WHERE name = 'rev'), 'the teacher withdraws it');
SELECT is(pg_temp.ask('dora', 'SELECT count(*) FROM app.peer_review_usefulness_received({z1})'), '0', 'a withdrawn review shows no rating');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.peer_review_calibration_overview({z1}) WHERE part = 'usefulness' $$), '0',
          'nor in the overview');

-- Nothing is ever changed or removed, for the owner too.
SELECT throws_ok($$ UPDATE institution.peer_review_usefulness SET level = 1 $$, 'ZD409', 'conflict', 'usefulness is append-only');
SELECT throws_ok($$ DELETE FROM institution.peer_review_calibration_rating $$, 'ZD409', 'conflict', 'ratings are append-only');
SELECT throws_ok($$ UPDATE institution.peer_review_calibration_sample SET title = 'x' $$, 'ZD409', 'conflict', 'samples are append-only');
SELECT throws_ok($$ TRUNCATE institution.peer_review_calibration_sample CASCADE $$, 'ZD409', 'conflict', 'no truncate');

-- The web role has no privilege on the tables: only the RPCs.
SELECT ok(NOT has_table_privilege('ductus_app', t, 'SELECT,INSERT,UPDATE,DELETE'), 'ductus_app has no privilege on ' || t)
  FROM unnest(ARRAY['institution.peer_review_calibration_sample', 'institution.peer_review_calibration_rating',
                    'institution.peer_review_usefulness']) t;

SELECT * FROM finish();
ROLLBACK;
