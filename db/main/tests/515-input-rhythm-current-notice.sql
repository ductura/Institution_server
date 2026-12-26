-- EF-183. A narrower assignment version needs a new notice before the next
-- burst, even in an already open work. Use the same switch and package
-- throughout. All people, work and intervals are synthetic.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.burst(p_key integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$
    SELECT concat_ws(' ', recorded, replayed)
      FROM app.input_rhythm_record_with_key('doc-a', %L, ARRAY[40, 60])
  $q$, '00000000-0000-4000-8000-' || lpad(p_key::text, 12, '0')))
$$;
CREATE FUNCTION pg_temp.kept() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM evidence.input_rhythm
   WHERE institution_id = pg_temp.id('fak_a') AND assignment_id = pg_temp.id('z1')
     AND student_id = pg_temp.id('ana')
$$;

SELECT is(pg_temp.burst(1), 't f', 'Ana acknowledged the extended profile of Z1 at version 2');
SELECT is(pg_temp.kept(), 1::bigint, 'one burst before the change');
SELECT is(pg_temp.ask('vesna', $q$
  SELECT institution.publish_assignment_version({z1}, 2, 'Z1', 'Upute za izmišljeni zadatak.',
    'essay', now(), now() + interval '30 days', 'partially_allowed', '{proofreading}', 'basic', true, NULL, NULL)
$q$), '3', 'the teacher narrows the evidence profile only');
SELECT is(pg_temp.ask('ana', 'SELECT institution.has_acknowledged_current({z1})::text'), 'false',
  'the previous acknowledgment does not cover version 3');
SELECT is(pg_temp.ask('ana', $$ SELECT enabled FROM app.input_rhythm_state('doc-a') $$), 'true',
  'the recording switch is still on');
SELECT is(pg_temp.burst(1), 't t', 'an old receipt is recoverable without a second write');
SELECT is(pg_temp.burst(2), 'f f', 'no new burst with a key until the current notice is acknowledged');
SELECT is(pg_temp.ask('ana', $$ SELECT app.input_rhythm_record('doc-a', ARRAY[40, 60]) $$),
  'false', 'the same rule holds without a key');
SELECT is(pg_temp.kept(), 1::bigint, 'only the old burst remains');

SELECT is(pg_temp.ask('ana', 'SELECT institution.acknowledge_notice({z1}, 3, 1) IS NOT NULL'), 'true',
  'Ana acknowledges version 3');
SELECT is(pg_temp.burst(2), 'f t', 'a repeat cannot backfill a burst that was not kept');
SELECT is(pg_temp.burst(3), 't f', 'a fresh burst follows the switch on the acknowledged basic profile');
SELECT is(pg_temp.ask('vesna', 'SELECT enabled FROM app.input_rhythm_switch({z1}, false)'), 'false',
  'the teacher switches recording off');
SELECT is(pg_temp.burst(4), 'f f', 'acknowledgment never overrides an off switch');
SELECT is(pg_temp.kept(), 2::bigint, 'only one burst was added after the new acknowledgment');
SELECT * FROM finish();
ROLLBACK;
