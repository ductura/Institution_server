-- E27, 5-M11 (20261231010000): the reason of a rejected suggestion. Who may
-- write it, that both sides read the same one, the input rule, that it stands
-- only on a rejected suggestion, and the calls of the previous server version.
-- Personas of institution.inc and evidence-acceptance.inc, all invented, as 260.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('body-a', '{"nodes":[],"schemaVersion":1,"synthetic":"izmisljeni tekst A"}'),
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}');
SELECT is(split_part(pg_temp.ask('ana', $$ SELECT outcome FROM collaboration.publish_live_state('doc-a', NULL, {body-a}) $$), '|', 1),
  'accepted', 'fixture: Ana publishes her live state');
INSERT INTO ref SELECT 'hash-a', content_hash FROM collaboration.live_state WHERE document_id = 'doc-a';

CREATE FUNCTION pg_temp.reject(p_actor text, p_id text, p_reason text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.reject_suggestion(%L::uuid, %L)::text', p_id, p_reason))
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(concat_ws('|', l.text, l.state,
      coalesce(l.reject_reason, '-')), ';' ORDER BY l.n), 'none')
    FROM collaboration.list_suggestions_v2('doc-a') WITH ORDINALITY AS l(suggestion_id, anchor, text, state,
      is_own, base_hash, created_window, decided_window, reject_reason, n) $q$)
$$;
CREATE FUNCTION pg_temp.stored(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', s.state, coalesce(s.reject_reason, '-')) FROM collaboration.suggestion s
   WHERE s.id::text = (SELECT val FROM ref WHERE name = p_name)
$$;
INSERT INTO ref SELECT v.name, pg_temp.ask('vesna', format(
    'SELECT collaboration.create_suggestion(''doc-a'', {anchor}::jsonb, %L, {hash-a})::text', v.text))
  FROM (VALUES ('s1', 'drugi odlomak'), ('s2', 'treći odlomak'), ('s3', 'četvrti odlomak'), ('s4', 'peti odlomak')) v(name, text);
SELECT is((SELECT count(*)::int FROM collaboration.suggestion WHERE document_id = 'doc-a'), 4, 'fixture: four pending suggestions');

-- 1. Catalogue: definer, an empty path, only for the application.
SELECT ok(p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY(p.proconfig)
    AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_retention', p.oid, 'EXECUTE'),
  format('%s is a definer RPC with an empty path, only for the application', p.oid::regprocedure))
  FROM pg_proc p WHERE p.oid IN ('collaboration.reject_suggestion(uuid,text)'::regprocedure,
    'collaboration.list_suggestions_v2(text)'::regprocedure);
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT ok(convalidated, 'the check of the reason holds for the rows from before too')
  FROM pg_constraint WHERE conname = 'suggestion_reject_reason_check';

-- 2. Who: the student owner only. The relation is decided before the reason,
-- so nobody else learns whether a reason would do.
SELECT is(pg_temp.reject(p.actor, (SELECT val FROM ref WHERE name = 's1'), p.reason), p.want, p.why)
  FROM (VALUES ('vesna', 'Ne slažem se.', 'ZD403: forbidden', 'a teacher of the work cannot reject'),
               ('dora', 'Ne slažem se.', 'ZD404: not found', 'another student reads it as missing'),
               ('marko', 'Ne slažem se.', 'ZD404: not found', 'a teacher of another course reads it as missing'),
               ('tomo', '  ', 'ZD404: not found', 'another institution reads it as missing, also with a bad reason'),
               ('vesna', '  ', 'ZD403: forbidden', 'a teacher with a bad reason is refused by the relation')) p(actor, reason, want, why);
SELECT is(pg_temp.reject('ana', gen_random_uuid()::text, 'Ne slažem se.'), 'ZD404: not found', 'an unknown suggestion is not found');

-- 3. The input rule; a refused reason leaves the suggestion pending.
SELECT is(pg_temp.reject('ana', (SELECT val FROM ref WHERE name = 's1'), m.reason), 'ZD422: invalid input', m.why)
  FROM (VALUES ('', 'an empty reason'), ('   ', 'a blank reason'),
               (repeat('a', 301), 'a reason above 300 characters'),
               (E'a\nb', 'a line break'), (E'a\u0007b', 'a control character'), (E'a\u0085b', 'a C1 control character'),
               (E'a\u202Eb', 'a bidi override'), (E'e\u0301', 'a reason that is not NFC')) m(reason, why);
SELECT is(pg_temp.stored('s1'), 'pending|-', 'no refused reject decided or wrote anything');

-- 4. With a reason and without one; both sides read the same rows.
SELECT is(pg_temp.reject('ana', (SELECT val FROM ref WHERE name = 's1'), 'Izraz „prvi” je naziv iz izvora.'), '', 'the student owner rejects with a reason');
SELECT is(pg_temp.reject('ana', (SELECT val FROM ref WHERE name = 's2'), NULL), '', 'and without one');
SELECT is(pg_temp.reject('ana', (SELECT val FROM ref WHERE name = 's3'), repeat('č', 300)), '', 'a reason of exactly 300 characters');
SELECT is(pg_temp.reject('ana', (SELECT val FROM ref WHERE name = 's1'), 'Drugi razlog.'), 'ZD409: not allowed', 'a decided suggestion takes no second reason');
SELECT is(pg_temp.stored('s1'), 'rejected|Izraz „prvi” je naziv iz izvora.', 'the first reason stays');
SELECT is(pg_temp.listed(a.actor),
  'drugi odlomak|rejected|Izraz „prvi” je naziv iz izvora.;treći odlomak|rejected|-;četvrti odlomak|rejected|'
    || repeat('č', 300) || ';peti odlomak|pending|-', format('%s reads the reasons, oldest first', a.actor))
  FROM (VALUES ('ana'), ('vesna')) a(actor);
SELECT is(pg_temp.listed(a.actor), 'ZD404: not found', format('%s reads the work as missing', a.actor))
  FROM (VALUES ('dora'), ('marko'), ('tomo')) a(actor);

-- 5. Only a rejected suggestion holds a reason, whoever writes it.
SELECT throws_ok($$ UPDATE collaboration.suggestion SET reject_reason = 'Razlog.' WHERE state = 'pending' $$,
  '23514', NULL, 'a pending suggestion takes no reason');

-- 6. The previous server version still rejects and lists.
SELECT is(pg_temp.ask('ana', format('SELECT count(*) FROM collaboration.decide_suggestion(%L::uuid, ''reject'')',
  (SELECT val FROM ref WHERE name = 's4'))), '1', 'decide_suggestion still rejects');
SELECT is(pg_temp.stored('s4'), 'rejected|-', 'without a reason');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_suggestions('doc-a') $$), '4', 'list_suggestions still lists');

SELECT * FROM finish();
ROLLBACK;
