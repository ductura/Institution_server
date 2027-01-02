-- LEKTA-IZVOZ-VERZIJE (20261227620000; attack plan Ductus#2089): the export of one
-- version follows the rules of the latest submission of that version, returned,
-- withdrawn or replaced too; any other version follows the submission that holds,
-- or none. K1/Z1 (fak-a) and K3/Z3 (fak-b) of institution.inc; names and
-- profiles are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
\ir fixtures/rules-profiles.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
-- Two more versions of Ana's work, with the same invented text.
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT pg_temp.val('doc_ana'), pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.text_hash() FROM generate_series(2, 3) AS r;
INSERT INTO evidence.document_checkpoint(document_id,institution_id,revision,body)
SELECT document_id,institution_id,revision,'Prvi odlomak.' FROM evidence.document_revision
 WHERE document_id = pg_temp.val('doc_ana') AND revision > 0;
SELECT pg_temp.tick();

CREATE FUNCTION pg_temp.rules(p_actor text, p_doc text, p_revision text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('':'', outcome, rules_source, lekta_release, profile_id) FROM app.work_export_rules(%L, %s)', p_doc, p_revision))
$$;
-- Report owner and teacher results separately when their visible versions differ.
CREATE FUNCTION pg_temp.ana(p_revision text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN s = t THEN s ELSE s || ' <> ' || t END
    FROM (SELECT pg_temp.rules('ana', pg_temp.val('doc_ana'), p_revision) AS s,
                 pg_temp.rules('vesna', pg_temp.val('doc_ana'), p_revision) AS t) x
$$;
CREATE FUNCTION pg_temp.submit_as(p_attempt integer, p_revision bigint, p_release text, p_ago interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM settings.value WHERE level = 'institution' AND institution_id = pg_temp.id('fak_a') AND key = 'lekta.profile';
  INSERT INTO settings.value (level, institution_id, key, value)
  VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', to_jsonb('demo-' || p_release));
  PERFORM set_config('app.lekta_release', repeat(p_release, 12), true);
  PERFORM pg_temp.submit('ana', p_attempt, p_ago, p_revision);
END
$$;

SELECT is(pg_temp.ana('NULL'), 'none', 'a work in progress: no submission decides');
SELECT is(pg_temp.ana('1'), 'none', 'nor for a version of it');

SELECT pg_temp.submit_as(1, 1, 'a', '5 hours');
SELECT is(pg_temp.ana('NULL'), 'submitted:click:aaaaaaaaaaaa:demo-a', 'submitted: the rules of the submission that holds');
SELECT is(pg_temp.ana('1'), pg_temp.ana('NULL'), 'the same by its version');
SELECT is(pg_temp.rules('vesna', pg_temp.val('doc_dora'), 'NULL'), 'none', 'the other student''s work has none');

SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.ana('NULL'), 'none <> submitted:click:aaaaaaaaaaaa:demo-a', 'after return only the teacher still follows P1');
SELECT is(pg_temp.ana('2'), 'none', 'as does a version never submitted');
SELECT is(pg_temp.ana('1'), 'submitted:click:aaaaaaaaaaaa:demo-a', 'the returned version keeps its rules');

SELECT pg_temp.submit_as(2, 3, 'b', '4 hours');
SELECT is(pg_temp.ana('NULL'), 'submitted:click:bbbbbbbbbbbb:demo-b', 'submitted again: the rules of the new submission');
SELECT is(pg_temp.ana('2'), 'submitted:click:bbbbbbbbbbbb:demo-b <> none', 'the owner keeps the active rules for the intervening private revision');
SELECT is(pg_temp.ana('1'), 'submitted:click:aaaaaaaaaaaa:demo-a', 'the replaced version keeps its own');

SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.ana('NULL'), 'none <> submitted:click:aaaaaaaaaaaa:demo-a', 'withdrawal restores the teacher view of returned P1');
SELECT is(pg_temp.ana('3'), 'submitted:click:bbbbbbbbbbbb:demo-b <> none', 'only the owner can still read the withdrawn rules');

SELECT pg_temp.submit_as(3, 3, 'c', '3 hours');
SELECT is(pg_temp.ana('3'), 'submitted:click:cccccccccccc:demo-c', 'one version submitted twice: its latest submission decides');
SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.ana('3'), 'submitted:click:cccccccccccc:demo-c', 'also when that one was returned');

-- Nobody else, and the same answer for everything that is not there.
SELECT is(pg_temp.rules(a.name, pg_temp.val('doc_ana'), r.revision), 'not_found', format('%s reads nothing of version %s', a.name, r.revision))
FROM (VALUES ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name), (VALUES ('1'), ('2'), ('NULL')) AS r (revision);
SELECT is(pg_temp.rules('vesna', a.id, '1'), 'not_found', format('the id %L reads nothing', a.id))
FROM (VALUES ('doc-nema'), (' '), (NULL)) AS a (id);
SELECT is(pg_temp.ana(r.revision), 'none', format('the version %s was never submitted', r.revision))
FROM (VALUES ('0'), ('-1'), ('9007199254740991')) AS r (revision);
SELECT matches(pg_temp.rules('anon', pg_temp.val('doc_ana'), '1'), '^ZD401', 'the rules of a version need a session');

SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, p.provolatile, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.work_export_rules(text,bigint)', 't s t ductus_identity t t f'),
               ('app.submission_rules_of(uuid,uuid,uuid,text,bigint)', 't s t ductus_evidence f t f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
