-- Moderation is selected at creation and never added to an existing round.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
\ir fixtures/peer-review.inc
\ir fixtures/one-join-method.inc

CREATE FUNCTION pg_temp.mode(who text, flag boolean, work text DEFAULT '{z1}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(who, format(
    'SELECT moderated::text FROM app.set_peer_review_round_v2(%s, now() - interval ''1 hour'',
      now() + interval ''1 day'', 1, %L, %L)', work, pg_temp.rubrics(2), flag))
$$;
SELECT is(pg_temp.mode(who, true), 'ZD404: not found', who || ' cannot set moderation')
  FROM unnest(ARRAY['ana','marko','iva','petra','tomo']) who;
SELECT is(pg_temp.mode('marko', NULL, '{z2}'), 'false', 'omitted mode starts a classic round');
SELECT is(pg_temp.mode('marko', true, '{z2}'), 'ZD422: invalid input', 'existing classic round stays classic');
SELECT is(pg_temp.mode('vesna', true), 'true', 'the teacher opts in at creation');
SELECT is(pg_temp.mode('vesna', false), 'ZD422: invalid input', 'an explicit conflicting update fails');
SELECT is(pg_temp.mode('vesna', NULL), 'true', 'omitted mode keeps moderation');
SELECT is(pg_temp.set_round('vesna', 1), 'ok', 'editing via the original RPC still works');
SELECT is(pg_temp.ask('vesna', 'SELECT moderated::text FROM app.peer_review_round_v2({z1})'), 'true',
  'the original setter preserves moderation');
-- The refusal does not depend on the plan (ARH-S9a): nobody is allocated yet, so a join
-- that starts from the empty table would never ask who the caller is.
ANALYZE institution.peer_review_allocation;
SELECT is((SELECT count(*) FROM institution.peer_review_allocation), 0::bigint, 'nobody is allocated yet');
SELECT is(pg_temp.ask_by(method, who, 'SELECT count(*) FROM app.peer_review_overview_v2({z1})'),
          pg_temp.ask(who, 'SELECT count(*) FROM app.peer_review_overview({z1})'),
          who || ' is refused over an empty table as by the original overview, by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method
 CROSS JOIN unnest(ARRAY['ana', 'dora', 'marko', 'iva', 'petra', 'tomo', 'anon', 'expired', 'unknown']) who;
SELECT is(pg_temp.ask_by(method, 'ana', 'SELECT count(*) FROM app.peer_review_overview_v2({z1})'),
          'ZD404: not found', 'a student of the course is refused by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method;
SELECT is(pg_temp.ask_by(method, 'vesna', 'SELECT count(*) FROM app.peer_review_overview_v2({z1})'),
          '0', 'the teacher reads an empty overview by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method;
SELECT pg_temp.submit(ARRAY['dora','boris','ivo','jana','karlo']);
SELECT is(pg_temp.ask('vesna', 'SELECT app.allocate_peer_review({z1})'), '5', 'the usual minimum and allocations apply');
INSERT INTO ref VALUES ('task', pg_temp.task('dora')::text);
CREATE FUNCTION pg_temp.author() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.author_of(pg_temp.task('dora'))
$$;
CREATE FUNCTION pg_temp.revise(previous uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dora', format('SELECT app.add_peer_review_v2({task}, %L, ''Nova verzija'', %L)',
                                   pg_temp.good_review(), previous))
$$;
SELECT is(pg_temp.ask('dora', 'SELECT concat_ws(''/'', moderated,task_state,moderation) FROM app.peer_review_task_info({task})'),
          't/pending', 'reviewer starts with no attempt');
SELECT is(pg_temp.review('dora', pg_temp.task('dora'), pg_temp.good_review(), 'Prvi osvrt'), 'ok',
          'even an old client creates only a candidate');
INSERT INTO ref SELECT 'first', id::text FROM institution.peer_review_attempt WHERE task_id = pg_temp.task('dora');
SELECT is(pg_temp.received_json(pg_temp.author()), '[]', 'old author reads see no candidate');
SELECT is(pg_temp.ask(pg_temp.author(), 'SELECT count(*) FROM app.peer_reviews_received_v2({z1})'), '0',
  'new author reads see no candidate');
SELECT is(pg_temp.ask('vesna', $$ SELECT concat_ws('/', state, moderation) FROM app.peer_review_overview_v2({z1})
                                    WHERE review_id = {first} $$), 'submitted/awaiting', 'teacher sees current candidate');
SELECT is(pg_temp.ask('vesna', $$ SELECT general FROM app.peer_review_detail({z1}, {first}) $$), 'Prvi osvrt',
  'teacher can read candidate text');
SELECT is(pg_temp.code(who, 'SELECT * FROM app.peer_review_detail({z1}, {first})'), 'ZD404', who || ' cannot inspect a candidate')
  FROM unnest(ARRAY['ana','dora','marko','iva','tomo','petra']) who;
SELECT is(pg_temp.code(who, $$ SELECT app.moderate_peer_review({z1}, {first}, 'approve', NULL) $$), 'ZD404',
  who || ' cannot approve a candidate') FROM unnest(ARRAY['ana','dora','marko','iva','tomo','petra']) who;
SELECT is(pg_temp.code(pg_temp.author(), $$ SELECT app.respond_peer_review({z1}, {first}, 'Hvala') $$),
          'ZD404', 'no response before approval');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {first}, 'return', ' ') $$),
          'ZD422', 'a return needs an explanation');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {first}, 'approve', 'Tajno') $$),
          'ZD422', 'approval never accepts a private reason');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {first}, 'return', 'Privatno') $$),
          'ok', 'teacher returns an attempt');
SELECT is(pg_temp.ask('dora', $$ SELECT concat_ws('/', task_state, moderation, reason, general, by_rubric->0->>'label')
                                   FROM app.peer_review_tasks_v2({z1}) $$), 'pending/returned/Privatno/Prvi osvrt/Rubrika 1',
          'only the assigned reviewer gets the return and their text');
SELECT is(pg_temp.code(pg_temp.author(), 'SELECT * FROM app.peer_review_task_info({task})'), 'ZD404',
          'the author cannot read the return');
SELECT is(pg_temp.revise(NULL), 'ZD409: already_reviewed', 'the original submission cannot be replayed as a revision');
SELECT is(pg_temp.revise(gen_random_uuid()), 'ZD409: already_reviewed', 'revision must name the returned attempt');
INSERT INTO ref VALUES ('second', pg_temp.revise(pg_temp.id('first')));
SELECT ok(pg_temp.id('first') <> pg_temp.id('second'), 'revision has a fresh decision target');
SELECT is(pg_temp.code('vesna', 'SELECT * FROM app.peer_review_detail({z1}, {first})'), 'ZD404', 'detail is current only');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {first}, 'approve', NULL) $$),
          'ZD409', 'stale approval does not act on a new revision');
SELECT is(pg_temp.received_json(pg_temp.author()), '[]', 'nothing published after return or resubmission');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {second}, 'approve', NULL) $$), 'ok',
          'approval publishes the new revision');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {second}, 'return', 'Kasno') $$),
          'ZD409', 'one decision per attempt');
SELECT is(pg_temp.ask(pg_temp.author(), $$ SELECT concat_ws('/', moderated, general) FROM app.peer_reviews_received_v2({z1}) $$),
          't/Nova verzija', 'author gets the approved text and no superseded version');
SELECT ok(pg_temp.ask(pg_temp.author(), $$ SELECT to_jsonb(r)::text FROM app.peer_reviews_received_v2({z1}) r $$)
            !~ 'Privatno|Dora|reviewer|task_id|author_id|reason|assignment_id', 'no identities or reason reach the author');
SELECT is(pg_temp.code(who, $$ SELECT app.respond_peer_review({z1}, {second}, 'Drugi') $$), 'ZD404', who || ' is no author')
  FROM unnest(ARRAY['ana','dora','marko','vesna','tomo','petra']) who;
SELECT is(pg_temp.code(pg_temp.author(), $$ SELECT app.respond_peer_review({z1}, {second}, ' ') $$), 'ZD422', 'no blank reply');
SELECT is(pg_temp.code(pg_temp.author(), $$ SELECT app.respond_peer_review({z1}, {second}, 'Hvala') $$), 'ok', 'author replies');
SELECT is(pg_temp.code(pg_temp.author(), $$ SELECT app.respond_peer_review({z1}, {second}, 'Opet') $$), 'ZD409', 'reply only once');
SELECT is(pg_temp.ask('vesna', 'SELECT response FROM app.peer_review_detail({z1}, {second})'), 'Hvala', 'teacher sees reply');
SELECT is(pg_temp.ask('dora', 'SELECT response FROM app.peer_review_task_info({task})'), 'Hvala', 'reviewer gets reply');
SELECT is(pg_temp.code('vesna', $$ SELECT app.withdraw_peer_review({z1}, {second}, 'Povučeno') $$), 'ok', 'withdrawal still works');
SELECT is(pg_temp.ask(pg_temp.author(), 'SELECT count(*) FROM app.peer_reviews_received_v2({z1})'), '0', 'withdrawal hides review');
SELECT is(pg_temp.ask('dora', 'SELECT count(response) FROM app.peer_review_tasks_v2({z1})'), '0', 'withdrawal hides response');
SELECT is(pg_temp.code(pg_temp.author(), $$ SELECT app.respond_peer_review({z1}, {second}, 'Opet') $$), 'ZD404',
  'withdrawn review is inaccessible');
SELECT throws_ok('DELETE FROM institution.peer_review_attempt', 'ZD409', 'conflict', 'attempts are immutable');
SELECT throws_ok('UPDATE institution.peer_review_decision SET reason = NULL', 'ZD409', 'conflict', 'decisions are immutable');
SELECT throws_ok('TRUNCATE institution.peer_review_response', 'ZD409', 'conflict', 'responses are immutable');

-- Once closed, a teacher may release an existing review but may not ask the
-- reviewer to submit again. The author still has the right to answer.
SELECT is(pg_temp.review('ivo', pg_temp.task('ivo'), pg_temp.good_review()), 'ok', 'another reviewer submits');
INSERT INTO ref SELECT 'last', id::text FROM institution.peer_review_attempt WHERE task_id = pg_temp.task('ivo');
ALTER TABLE institution.peer_review_round DISABLE TRIGGER peer_review_round_append_only;
UPDATE institution.peer_review_round SET opens_at = now() - interval '2 days', due_at = now() - interval '1 day';
ALTER TABLE institution.peer_review_round ENABLE TRIGGER peer_review_round_append_only;
SELECT is(pg_temp.code('dora', 'SELECT * FROM app.peer_review_task_info({task})'), 'ZD404', 'no task detail after close');
SELECT is(pg_temp.msg('vesna', $$ SELECT app.moderate_peer_review({z1}, {last}, 'return', 'Dopuni') $$),
          'ZD409: closed', 'no return after close');
SELECT is(pg_temp.code('vesna', $$ SELECT app.moderate_peer_review({z1}, {last}, 'approve', NULL) $$), 'ok',
          'approval remains possible after close');
SELECT is(pg_temp.code(pg_temp.author_of(pg_temp.task('ivo')), $$ SELECT app.respond_peer_review({z1}, {last}, 'Odgovor') $$),
          'ok', 'the author may respond after close');
SELECT is(pg_temp.ask('ivo', 'SELECT response FROM app.peer_review_tasks_v2({z1})'), 'Odgovor',
          'the reviewer can read a reply without reopening the work');

SELECT * FROM finish();
ROLLBACK;
