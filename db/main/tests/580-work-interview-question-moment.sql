-- EF-172, R-30: a question of the interview preparation may name the moment of
-- the work's record it is about (20270101050000): a saved revision the teacher
-- may see, checked as for a comment (231). The student reads the same moments
-- from the invitation on; nobody without a relation learns anything. Every
-- person, document, text and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- A new question as p_actor at p_revision: the moment it carries, '-' for none, or the refusal.
CREATE FUNCTION pg_temp.question(p_actor text, p_revision bigint, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(institution.add_work_interview_question(%L, NULL, %L, %L::bigint)->>'atRevision', '-') $q$,
    p_document, format('Pitanje uz %s?', coalesce(p_revision::text, 'cijeli rad')), p_revision))
$$;
-- The moments p_actor reads in the preparation, in its order.
CREATE FUNCTION pg_temp.moments(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT string_agg(coalesce(q.item->>'atRevision', CASE WHEN q.item ? 'atRevision' THEN 'null' ELSE '-' END), ',' ORDER BY q.nr)
      FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') WITH ORDINALITY q (item, nr) $q$)
$$;
CREATE FUNCTION pg_temp.req() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'
$$;

-- 1. Catalogue: the web role alone calls it, the earlier form stays, and the table stays closed.
SELECT bag_eq(
  $$ SELECT r.rolname::text FROM pg_roles r
      WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND NOT r.rolsuper
        AND has_function_privilege(r.oid, 'institution.add_work_interview_question(text,text,text,bigint)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app'), ('ductus_identity') $$, 'only the web role and the owner execute the RPC');
SELECT ok(NOT has_function_privilege('public', 'institution.add_work_interview_question(text,text,text,bigint)', 'EXECUTE'),
  'nobody else executes it');
SELECT is((SELECT format('%s %s %s', proowner::regrole, prosecdef, 'search_path=""' = ANY (proconfig))
             FROM pg_proc WHERE oid = 'institution.add_work_interview_question(text,text,text,bigint)'::regprocedure),
  'ductus_identity t t', 'it is a SECURITY DEFINER function of the identity role');
SELECT ok(NOT has_table_privilege('ductus_app', 'institution.work_interview_question', p), 'the web role has no ' || p || ' on the questions')
FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p;

-- Ana commits revisions 1 to 3 and requests revision 1.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('f', 64), repeat('9', 64)), 'reserved', 'fixture: Ana commits revision 3');

-- 2. Before a submission: any saved revision up to the current one, and a question without a moment as before.
-- Separate statements: questions of one statement share the time the order goes by.
SELECT is(pg_temp.question('vesna', 3), '3', 'Vesna asks at revision 3');
SELECT is(pg_temp.question('vesna', 1), '1', 'Vesna asks at revision 1');
SELECT is(pg_temp.question('vesna', NULL), '-', 'a question without a moment carries none');
SELECT is(pg_temp.ask('vesna', $$ SELECT (institution.add_work_interview_question('doc-a', NULL, 'Opće pitanje?') ? 'atRevision')::text $$),
  'false', 'the earlier form of the RPC still asks, without a moment');
SELECT is(pg_temp.question('vesna', r), 'ZD422: invalid input', 'revision ' || r || ' is refused')
FROM (VALUES (4::bigint), (0), (-1), (9007199254740991), (9223372036854775807)) v (r);
SELECT is((SELECT count(*)::text FROM institution.work_interview_question), '4', 'a refused question is not stored');

-- 3. Who asks: a teacher of the work only; a stranger reads the same refusal for a revision that is there and one that is not.
SELECT is(pg_temp.question(a.name, r), 'ZD403: forbidden', a.name || ' asks nothing at revision ' || r)
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('tomo'), ('petra'), ('lea')) a (name)
CROSS JOIN (VALUES (1), (99)) v (r);
SELECT matches(pg_temp.question(t.name, 1), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) t (name);
SELECT is(pg_temp.question('vesna', 1, d), 'ZD403: forbidden', d || ' reads as a forbidden work')
FROM (VALUES ('doc-b'), ('doc-nema')) v (d);

-- 4. Who reads: the author before the invitation, the student the same list after it.
SELECT is(pg_temp.moments('vesna'), '3,1,-,-', 'Vesna reads her list of moments in the order she asked');
SELECT is(pg_temp.moments('ana'), 'ZD403: forbidden', 'Ana reads nothing before the invitation');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.invite_work_interview('doc-a')->>'invitedAt' $$), '^20', 'Vesna invites Ana');
SELECT is(pg_temp.moments('ana'), pg_temp.moments('vesna'), 'Ana reads the same moments as the teacher');
SELECT is(pg_temp.moments(a.name), 'ZD403: forbidden', a.name || ' reads no moment')
FROM (VALUES ('dora'), ('boris'), ('tomo'), ('lea')) a (name);

-- 5. After the submission of revision 1 the teacher sees the work up to that one.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(), pg_temp.h('d'))),
  'recorded', 'fixture: the submission of revision 1 is recorded');
SELECT is(pg_temp.question('vesna', r), 'ZD422: invalid input', 'Vesna does not ask at revision ' || r || ' after the submission')
FROM (VALUES (2), (3)) v (r);
SELECT is(pg_temp.question('vesna', 1), '1', 'she asks at the submitted one');
SELECT is(pg_temp.moments('ana'), '3,1,-,-,1', 'an earlier question keeps its moment');

-- 6. Closing keeps the moment; the work is only read.
SELECT is(pg_temp.ask('vesna', format($$ SELECT institution.close_work_interview_question('doc-a', %L, false, 'Objašnjenje je dovoljno.')->>'atRevision' $$,
  (SELECT id FROM institution.work_interview_question WHERE at_revision = 3))), '3', 'a closed question keeps its moment');
SELECT is((SELECT string_agg(r.revision::text, ',' ORDER BY r.revision) FROM evidence.document_revision r WHERE r.document_id = 'doc-a'),
  '0,1,2,3', 'the questions changed no revision of the work');

SELECT * FROM finish();
ROLLBACK;
