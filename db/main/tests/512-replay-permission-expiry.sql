-- R-153: the session and course membership stay open. Only the institution
-- role reaches its end. Check actual replay reads, including a request using
-- a previously known checkpoint hash. All accounts and content are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64),
  repeat('d', 64), repeat('b', 64)), 'reserved', 'fixture: one checkpoint and one writing session');

CREATE FUNCTION pg_temp.replay(p_actor text) RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY[
    pg_temp.ask(p_actor, $q$ SELECT outcome FROM app.read_replay_source('doc-a') $q$),
    pg_temp.ask(p_actor, $q$ SELECT count(*)::text FROM app.read_replay_sessions('doc-a') $q$),
    pg_temp.ask(p_actor, $q$ SELECT count(*)::text FROM app.read_replay_checkpoints('doc-a', ARRAY[pg_temp.h('d')]) $q$)
  ]
$$;

-- An end date limits a teacher's existing relation. No time passes inside
-- the test: the boundary is the transaction timestamp used by role_in_force.
UPDATE institution.institution_role
   SET confirmed_at = now() - interval '1 day', expires_at = now() + interval '1 hour',
       grant_reason = 'Ogledna zamjena'
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';

-- D-205 (3), D-238: the grant is live and opens text, never replay.
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.grant_work_access(
    {z1}, {ana}, {marko}, 'co_mentor', '{read_text}', NULL, now() + interval '1 day')::text $$),
  '^[0-9a-f-]{36}$', 'fixture: a time-limited grant for this work');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.grant_can('read_text', 'doc-a')::text $$),
  'true', 'the co-mentor may read this work as text');
SELECT is(pg_temp.replay('marko'), ARRAY['not_found', '0', '0'],
  'the text grant alone discloses no record, sessions or checkpoints');

SELECT is(pg_temp.replay('vesna'), ARRAY['not_found', '0', '0'], 'the active course role alone cannot read a private draft');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests submission of the checkpoint');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'fixture: Ana submits the checkpoint');
SELECT is(pg_temp.replay('vesna'), ARRAY['found', '1', '1'],
  'the teacher of the course reads the record before the end of the role');
CREATE TEMP TABLE opened AS
  SELECT id FROM audit.access_log WHERE document_id = 'doc-a' AND surface = 'replay'
    AND reader_id = pg_temp.id('vesna') AND owner_id = pg_temp.id('ana');
SELECT is((SELECT count(*) FROM opened), 1::bigint, 'the permitted opening was logged');

UPDATE institution.institution_role SET expires_at = now()
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.ask('vesna', $$ SELECT (user_id = {vesna})::text FROM app.current_actor() $$),
  'true', 'the same teacher is still signed in');
SELECT ok(EXISTS (SELECT FROM institution.course_member WHERE course_id = pg_temp.id('k1')
                    AND user_id = pg_temp.id('vesna') AND role = 'teacher' AND member_to IS NULL),
  'the teaching membership is still open');
SELECT is(pg_temp.replay('vesna'), ARRAY['not_found', '0', '0'],
  'at expiry the same teacher loses every previously successful replay read');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.grant_can('read_text', 'doc-a')::text $$),
  'false', 'even the longer text grant ends when the granting role lapses');
SELECT is(pg_temp.replay('ana'), ARRAY['found', '1', '1'], 'the student still reads the same record');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(entry_id::text, ',')
    FROM app.read_my_access_log('doc-a', 100, NULL, NULL) WHERE surface = 'replay' $$),
  (SELECT id::text FROM opened), 'the student still sees the permitted replay opening alone');

SELECT * FROM finish();
ROLLBACK;
