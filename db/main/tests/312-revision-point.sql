-- SRV-ED-VERZIJA-TOCKA (B74, "Spremi točku"): the owning student names the
-- revision her work is at now. Only she names, the server takes the revision
-- (never one the client names), one name per revision stays; every other
-- caller gets not_found. The owner and the teacher of the assignment read the
-- name in the versions list (through app.read_work_version_points); another
-- student reads nothing. Every person, document, text and hash is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.point(p_actor text, p_name text, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_point(%L, %L) $q$,
    p_document, p_name))
$$;
-- The names an actor reads for the given revisions of doc-a, as r<revision>=<name>.
CREATE FUNCTION pg_temp.names(p_actor text, p_revisions bigint[], p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(CASE WHEN outcome = 'found' THEN 'r' || revision || '=' || name ELSE outcome END,
                                   ',' ORDER BY revision DESC NULLS LAST), '')
          FROM app.read_work_version_points(%L, %L::bigint[]) $q$,
    p_document, p_revisions))
$$;
CREATE FUNCTION pg_temp.records() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(revision || '=' || name, ',' ORDER BY revision), '')
    FROM evidence.revision_point
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters).
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_revision > 1 THEN repeat(
                         (ARRAY['b', 'c', '7', '8', '9'])[(p_revision - 1)::int], 64) END),
    p_revision - 1, repeat(p_from, 64), repeat(p_to, 64), repeat(p_segment_hash, 64))
$$;

-- Shape: the table belongs to the evidence role, with forced RLS and no
-- right for any runtime role; the entries are the identity role's, for the
-- web role; the helpers are the evidence role's, for the identity role alone.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole,
  'the names of saved points have forced RLS and belong to the evidence role')
  FROM pg_class c WHERE c.oid = 'evidence.revision_point'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, 'evidence.revision_point', p) $$,
  'no runtime role reads or writes the names directly');
SELECT is(
  (SELECT string_agg(format('%s %s %s', policyname, cmd, roles::text), ';')
     FROM pg_policies WHERE schemaname = 'evidence' AND tablename = 'revision_point'),
  'evidence_revision_point_owner ALL {ductus_evidence}',
  'the one policy is the owner''s');
SELECT is(
  (SELECT string_agg(format('%s %s %s %s %s', p.oid::regprocedure, proowner::regrole, provolatile, prosecdef,
                            'search_path=""' = ANY (proconfig)), '; ' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p
    WHERE p.oid IN ('app.record_revision_point(text,text)'::regprocedure,
                    'app.revision_point_record(text,text)'::regprocedure,
                    'app.read_work_version_points(text,bigint[])'::regprocedure,
                    'app.work_version_point_rows(text,bigint[])'::regprocedure)),
  'app.read_work_version_points(text,bigint[]) ductus_identity v t t; '
  || 'app.record_revision_point(text,text) ductus_identity v t t; '
  || 'app.revision_point_record(text,text) ductus_evidence v t t; '
  || 'app.work_version_point_rows(text,bigint[]) ductus_evidence s t t',
  'the entries are the identity role''s, the helpers the evidence role''s, all SECURITY DEFINER with an empty path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.record_revision_point(text,text)', 'app.revision_point_record(text,text)',
                              'app.read_work_version_points(text,bigint[])',
                              'app.work_version_point_rows(text,bigint[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.record_revision_point(text,text)'),
            ('ductus_identity app.record_revision_point(text,text)'),
            ('ductus_identity app.revision_point_record(text,text)'),
            ('ductus_evidence app.revision_point_record(text,text)'),
            ('ductus_app app.read_work_version_points(text,bigint[])'),
            ('ductus_identity app.read_work_version_points(text,bigint[])'),
            ('ductus_identity app.work_version_point_rows(text,bigint[])'),
            ('ductus_evidence app.work_version_point_rows(text,bigint[])') $$,
  'the web role executes the entries, never the helpers; PUBLIC executes none');
SELECT is(pg_get_function_arguments('app.record_revision_point(text,text)'::regprocedure),
  'p_document_id text, p_name text', 'the client names the document and the name, never a revision');
SELECT is(pg_get_function_result('app.record_revision_point(text,text)'::regprocedure),
  'TABLE(outcome text, revision bigint)', 'the answer is one outcome and the revision the name is against');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
  AND NOT has_schema_privilege('ductus_identity', 'evidence', 'USAGE'),
  'the migration leaves no schema right behind');

-- Nothing saved yet: nothing is named.
SELECT is(pg_temp.point('ana', 'Prije prve rečenice'), 'no_saved_revision', 'a work at revision 0 has no point to name');
SELECT is(pg_temp.records(), '', 'nothing is kept');

-- Ana writes d (revision 1) and e (revision 2) and names the work as it is.
SELECT is(pg_temp.commit(1, 'a', 'd', 'b'), 'reserved', 'fixture: revision 1 is d');
SELECT is(pg_temp.point('ana', 'Prva verzija uvoda'), 'saved@1', 'Ana names revision 1, the one the work is at');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c'), 'reserved', 'fixture: revision 2 is e');
SELECT is(pg_temp.point('ana', 'Prije preslagivanja Analize'), 'saved@2', 'Ana names revision 2');
SELECT is(pg_temp.point('ana', 'Drugi naziv'), 'already_saved@2', 'a second name for revision 2 keeps the first');
SELECT is(pg_temp.records(), '1=Prva verzija uvoda,2=Prije preslagivanja Analize', 'two names, one per revision');

-- The owner reads the names; the teacher cannot read private names before submission.
SELECT is(pg_temp.names('ana', ARRAY[2, 1]::bigint[]),
  'r2=Prije preslagivanja Analize,r1=Prva verzija uvoda', 'Ana reads the names of her saved points');
SELECT is(pg_temp.names('vesna', ARRAY[2, 1]::bigint[]), '', 'Vesna reads no private names before submission');
SELECT is(pg_temp.names('ana', ARRAY[1]::bigint[]), 'r1=Prva verzija uvoda', 'only the revisions asked for');
SELECT is(pg_temp.names('ana', ARRAY[]::bigint[]), '', 'no revision asked, no name');
SELECT is(pg_temp.names(a.name, ARRAY[2, 1]::bigint[]), 'not_found', a.name || ' reads not_found')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.names('ana', ARRAY[2, 1]::bigint[], 'doc-b'), 'not_found', 'Ana reads not_found for Tomo''s work');
SELECT is(pg_temp.names('anon', ARRAY[1]::bigint[]), 'ZD401: not authenticated', 'no session, no names');
SELECT is(pg_temp.names('ana', NULL), 'ZD422: invalid input', 'a NULL list is refused');
SELECT is(pg_temp.names('ana', (SELECT array_agg(g) FROM generate_series(1, 202) g)), 'ZD422: invalid input',
  'more revisions than one page holds are refused');

-- Everyone else gets the answer for a missing document and names nothing (C-23).
SELECT is(pg_temp.point(a.name, 'Tuđa točka'), 'not_found', a.name || ' gets not_found and names nothing')
FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.point('ana', 'Tuđa točka', 'doc-b'), 'not_found', 'Ana gets not_found for Tomo''s work');
SELECT is(pg_temp.point('ana', 'Točka', d.id), 'not_found', 'Ana gets not_found for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'),
             (NULL, 'no id'))
  AS d (id, label);
SELECT is(pg_temp.point(a.name, 'Točka'), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS a (name);
SELECT is(pg_temp.point('anon', ''), 'ZD401: not authenticated', 'the session is checked before the name');
SELECT is(pg_temp.point('ana', n.name), 'ZD422: invalid input', 'Ana is refused ' || n.label)
FROM (VALUES ('', 'an empty name'), (' Uvod', 'a blank at the start'), ('Uvod ', 'a blank at the end'),
             ('Uvod' || chr(10) || 'novi', 'a new line'), ('Uvod' || chr(7), 'a control character'),
             (repeat('a', 81), '81 characters'), (NULL, 'no name'),
             (U&'\00A0Uvod', 'a no-break space at the start'), (U&'Uvod\2003', 'an em space at the end'),
             (U&'\3000Uvod', 'an ideographic space at the start'), (U&'Uvod\FEFF', 'a BOM at the end'),
             (U&'Uvod\0085', 'a C1 control character'),
             (U&'Uvod \202Eanaliza', 'a bidi override'), (U&'Uvod \2066analiza\2069', 'a bidi isolate'),
             (U&'Pocetak e\0301', 'a name not in NFC'))
  AS n (name, label);
SELECT is(pg_temp.point('ana', U&'Uvod\00A0i\2003analiza'), 'already_saved@2',
  'a Unicode space inside the name is a name');
SELECT is(pg_temp.point('ana', repeat('č', 80)), 'already_saved@2', '80 characters are a name');
SELECT is(pg_temp.point('vesna', ''), 'ZD422: invalid input', 'the name is checked before the access');
SELECT is(pg_temp.records(), '1=Prva verzija uvoda,2=Prije preslagivanja Analize', 'no refused call kept a name');

-- The table's check is the same rule: even its owner cannot keep a name the
-- reader of the versions list would refuse.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', format($$ INSERT INTO evidence.revision_point
  (document_id, institution_id, revision, name, principal_id)
  VALUES ('doc-a', %L, 1, %L, %L) $$, pg_temp.id('fak_a'), n.name, pg_temp.id('ana'))),
  '^23514:', 'the table refuses ' || n.label)
FROM (VALUES (U&'\00A0Uvod', 'a no-break space at the start'), (U&'Uvod \202Eanaliza', 'a bidi override'),
             (U&'Pocetak e\0301', 'a name not in NFC'), (U&'Uvod\0085', 'a C1 control character'))
  AS n (name, label);
SET CONSTRAINTS ALL DEFERRED;

-- Ana asks to submit revision 2 and writes revision 3 before the submission
-- is recorded (as 152); once it is, she names revision 3, the one the work is
-- at. The name is kept, but the list is cut at the submitted revision: neither
-- the teacher nor the owner reads the name of a revision after it.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested',
  'fixture: Ana requests revision 2');
SELECT is(pg_temp.commit(3, 'e', 'f', '7'), 'reserved', 'fixture: revision 3 is f, after the request');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('e'))),
  'recorded', 'fixture: the submission of revision 2 is recorded');
SELECT is(pg_temp.names('vesna', ARRAY[2, 1]::bigint[]),
  'r2=Prije preslagivanja Analize,r1=Prva verzija uvoda', 'Vesna reads the names of the submitted and earlier points');
SELECT is(pg_temp.point('ana', 'Nakon predaje'), 'saved@3', 'Ana names revision 3, after the submission');
SELECT is(pg_temp.records(), '1=Prva verzija uvoda,2=Prije preslagivanja Analize,3=Nakon predaje',
  'the name of revision 3 is kept');
SELECT is(pg_temp.names(a.name, ARRAY[3, 2, 1]::bigint[]),
  'r2=Prije preslagivanja Analize,r1=Prva verzija uvoda', a.name || ' reads no name after the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.names(a.name, ARRAY[3]::bigint[]), '', a.name || ' asks for revision 3 alone and reads nothing')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- The names are append-only, even for their owner, and only on a revision.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.revision_point
  SET name = 'Drugo' WHERE revision = 1 $$), '^ZD403:', 'a name cannot be changed');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ DELETE FROM evidence.revision_point $$),
  '^ZD403:', 'a name cannot be deleted');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', $$ TRUNCATE evidence.revision_point $$),
  '^ZD403:', 'the names cannot be truncated');
SET CONSTRAINTS ALL IMMEDIATE;
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', format($$ INSERT INTO evidence.revision_point
  (document_id, institution_id, revision, name, principal_id)
  VALUES ('doc-a', %L, 9, 'Nema je', %L) $$, pg_temp.id('fak_a'), pg_temp.id('ana'))),
  '^23503:', 'a name of a revision that does not exist is refused');
SET CONSTRAINTS ALL DEFERRED;
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.revision_point $$),
  '^42501:', 'the web role cannot read the table directly');

SELECT * FROM finish();
ROLLBACK;
