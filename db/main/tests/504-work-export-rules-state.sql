-- LEKTA-IZVOZ-VERZIJE (20261227680000; attack plan Ductus#2089, addition 2): what is
-- known about the rules an export of one version follows, answered to exactly the
-- people and for exactly the versions app.read_work_export answers. K1/Z1 (fak-a)
-- of institution.inc and one practice assignment; names, texts and profiles are
-- invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT pg_temp.val('doc_ana'), pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.text_hash() FROM generate_series(2, 4) AS r;

-- Dora's work belongs to a practice assignment of the same course.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref SELECT 'practice', pg_temp.ask('vesna', $q$
  SELECT institution.create_assignment({k1}, '00000000-0000-4000-8000-000000001901'::uuid,
    'Probna vježba', 'Izmišljene upute', 'essay', now(), now() + interval '1 day',
    'partially_allowed', '{proofreading}', 'basic', false, NULL, NULL, 1, true) $q$);
SELECT pg_temp.add_work('dora', 'fak_a', 'practice');

-- Every version but revision 4 of Ana's work has its saved text.
INSERT INTO evidence.document_checkpoint (document_id, revision, institution_id, content_hash, body)
SELECT r.document_id, r.revision, r.institution_id, r.content_hash, 'Prvi odlomak.'
  FROM evidence.document_revision r
 WHERE r.revision BETWEEN 1 AND 3;
SELECT pg_temp.tick();

CREATE FUNCTION pg_temp.state(p_actor text, p_doc text, p_revision text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.work_export_rules_state(%L, %s)', p_doc, p_revision))
$$;
-- Compare both roles. When access differs, the owner comes first.
CREATE FUNCTION pg_temp.ana(p_revision text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN s = t THEN s ELSE s || ' <> ' || t END
    FROM (SELECT pg_temp.state('ana', pg_temp.val('doc_ana'), p_revision) AS s,
                 pg_temp.state('vesna', pg_temp.val('doc_ana'), p_revision) AS t) x
$$;
-- Every question the two functions disagree about whether it has an answer.
CREATE FUNCTION pg_temp.unlike_the_export() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s %s %s: %s, %s', q.actor, q.doc, q.revision, q.export, q.state), '; '), 'none')
    FROM (
      SELECT a.actor, d.doc, r.revision,
             pg_temp.ask(a.actor, format('SELECT outcome FROM app.read_work_export(%L, %s)', d.doc, r.revision)) AS export,
             pg_temp.state(a.actor, d.doc, r.revision) AS state
        FROM (VALUES ('ana'), ('dora'), ('vesna'), ('tomo'), ('petra'), ('iva'), ('anon')) AS a (actor),
             (VALUES (pg_temp.val('doc_ana')), (pg_temp.val('doc_dora')), ('doc-nema'), (' '), (NULL)) AS d (doc),
             (VALUES ('NULL'), ('-1'), ('0'), ('1'), ('2'), ('3'), ('4'), ('9007199254740991')) AS r (revision)) q
   WHERE CASE WHEN q.export = 'found' THEN q.state NOT IN ('in_force', 'found', 'not_recorded')
              ELSE q.state IS DISTINCT FROM q.export END
$$;

SELECT is(pg_temp.ana('NULL'), 'in_force <> not_found', 'only the owner can inspect rules for a private draft');
SELECT is(pg_temp.ana('4'), 'not_found', 'a version without its text is not there');
SELECT is(pg_temp.unlike_the_export(), 'none', 'before a submission: the readers and versions of the export');

-- A practice work is exported to nobody, and says nothing here either.
SELECT is(pg_temp.state(a.name, pg_temp.val('doc_dora'), r.revision), 'not_found',
          format('%s reads nothing of a practice work, version %s', a.name, r.revision))
FROM (VALUES ('dora'), ('vesna')) AS a (name), (VALUES ('NULL'), ('1')) AS r (revision);

SELECT pg_temp.submit('ana', 1, '5 hours', 2);
SELECT is(pg_temp.ana('NULL'), 'in_force', 'submitted: its rules are recorded');
SELECT is(pg_temp.ana('2'), 'in_force', 'the same by its version');
SELECT is(pg_temp.ana('1'), 'in_force <> not_found', 'only the owner can inspect the earlier unsubmitted version');
SELECT is(pg_temp.state(a.name, pg_temp.val('doc_ana'), '3'), 'not_found', a.name || ' reads nothing of a version after the submission')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.unlike_the_export(), 'none', 'submitted: the readers and versions of the export');

-- As the migration that recorded the earlier submissions left them (20261227530000).
ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
UPDATE evidence.submission_request SET rules_source = 'history' WHERE document_id = pg_temp.val('doc_ana');
SELECT is(pg_temp.ana('2'), 'in_force', 'rules known from the history of the settings');
UPDATE evidence.submission_request SET rules_source = 'found' WHERE document_id = pg_temp.val('doc_ana');
SELECT is(pg_temp.ana(r.revision), CASE WHEN r.revision = '1' THEN 'found <> not_found' ELSE 'found' END, 'rules found when recording began, version ' || r.revision)
FROM (VALUES ('NULL'), ('1'), ('2')) AS r (revision);
UPDATE evidence.submission_request SET rules_source = NULL, rules_profile_id = NULL, lekta_release = NULL
 WHERE document_id = pg_temp.val('doc_ana');
SELECT is(pg_temp.ana(r.revision), CASE WHEN r.revision = '1' THEN 'not_recorded <> not_found' ELSE 'not_recorded' END, 'a submission without a record, version ' || r.revision)
FROM (VALUES ('NULL'), ('1'), ('2')) AS r (revision);
SELECT is(pg_temp.unlike_the_export(), 'none', 'without a record: the readers and versions of the export');

SELECT pg_temp.return_work('ana', 'vesna');
SELECT is(pg_temp.ana('NULL'), 'in_force <> not_recorded', 'after return the teacher still follows P1 and the owner follows current rules');
SELECT is(pg_temp.ana('2'), 'not_recorded', 'the returned version still has no record');
SELECT is(pg_temp.ana('3'), 'in_force <> not_found', 'after return the newer draft belongs only to its author');
SELECT is(pg_temp.unlike_the_export(), 'none', 'returned: the readers and versions of the export');

-- Only the export opened the work: the state writes nothing.
CREATE TEMP TABLE opened AS SELECT count(*) AS n FROM audit.access_log;
SELECT is(pg_temp.ana('2'), 'not_recorded', 'the teacher asks for the state');
SELECT ok((SELECT n > 0 FROM opened), 'the exports above were written to the access log');
SELECT is((SELECT count(*) FROM audit.access_log), (SELECT n FROM opened), 'the state writes no opening to it');

SELECT matches(pg_temp.state('anon', pg_temp.val('doc_ana'), '1'), '^ZD401', 'the state needs a session');
SELECT matches(pg_temp.state('ana', pg_temp.val('doc_ana'), '0'), '^ZD422', 'a revision below 1 is refused');
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, p.provolatile, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = 'app.work_export_rules_state(text,bigint)'::regprocedure),
  't s t ductus_identity t f', 'a read of the identity role that only the application calls');

SELECT * FROM finish();
ROLLBACK;
