-- SRV-PREDANO-6 (Ductus#2071): the closing review with a draft under optimistic locking and an
-- idempotent publication of an immutable package (20261223630000, on 20261223570000). A save
-- holds the revision of the draft it replaces, a stale revision is ZD409 and changes nothing, a
-- revision never repeats, a publication of the same draft revision answers the same package, and
-- the student reads the latest package with its version and digest. Only a teacher of the work
-- writes, only the student owner reads. Every person, document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 is not (as 336).
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000356e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000356e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Marko teaches K1 too, so a second teacher of the same work is there; Boris is a
-- co-mentor of Ana's Z1 work by work grant only.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;


CREATE TEMP TABLE kept (k text PRIMARY KEY, v text);
CREATE FUNCTION pg_temp.keep(p_k text, p_v text) RETURNS text LANGUAGE sql AS $$
  INSERT INTO kept VALUES (p_k, p_v) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v RETURNING v $$;
CREATE FUNCTION pg_temp.k(p_k text) RETURNS text LANGUAGE sql AS $$ SELECT v FROM kept WHERE k = p_k $$;
-- The draft text and the version of the latest package.
CREATE FUNCTION pg_temp.tp(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT 'draft:' || coalesce(draft_body, '-') || ' pkg:' || coalesce(package_version::text, '-')
          FROM collaboration.teacher_work_conclusion_package(%L) $q$, p_doc));
$$;
-- The draft revision, '-' for none.
CREATE FUNCTION pg_temp.tprev(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_rev::text, '-') FROM collaboration.teacher_work_conclusion_package(%L) $q$, p_doc));
$$;
-- A save: the new revision ('-' after a clear). p_rev is 'NULL' or a number.
CREATE FUNCTION pg_temp.sv(p_actor text, p_doc text, p_body text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_rev::text, '-') FROM collaboration.save_work_conclusion_draft_rev(%L, %L, %s) $q$,
    p_doc, p_body, p_rev));
$$;
-- A publication: made = latest | made version | latest version | digest right | digest is hex | made = draft.
CREATE FUNCTION pg_temp.pub(p_actor text, p_doc text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT (made_id = package_id) || '|' || made_version || '|' || package_version
               || '|' || (made_sha256 = encode(sha256(convert_to(made_body, 'UTF8')), 'hex'))
               || '|' || (made_sha256 ~ '^[0-9a-f]{64}$') || '|' || (made_body = draft_body)
          FROM collaboration.publish_work_conclusion_package(%L, %s) $q$, p_doc, p_rev));
$$;
CREATE FUNCTION pg_temp.pubid(p_actor text, p_doc text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT made_id::text FROM collaboration.publish_work_conclusion_package(%L, %s) $q$, p_doc, p_rev));
$$;
-- The student's read: count:id|version|digest.
CREATE FUNCTION pg_temp.stu(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(string_agg(package_id || '|' || package_version || '|' || package_sha256, ','), '-')
          FROM collaboration.student_work_conclusion_package(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.txtsha(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;
CREATE FUNCTION pg_temp.idq(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  EXECUTE p_sql INTO v;
  RESET ROLE;
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.rows(p_table text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.idq(format('SELECT count(*)::text FROM collaboration.%I', p_table)) $$;

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.submission_request) AS requests,
       (SELECT count(*) FROM evidence.document_revision) AS revisions,
       (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') AS doc_hash;

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.teacher_work_conclusion_package(text)'::regprocedure,
        'collaboration.save_work_conclusion_draft_rev(text,text,bigint)'::regprocedure,
        'collaboration.publish_work_conclusion_package(text,bigint)'::regprocedure,
        'collaboration.student_work_conclusion_package(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the four package entry points are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.teacher_work_conclusion_package(text)',
        'collaboration.save_work_conclusion_draft_rev(text,text,bigint)',
        'collaboration.publish_work_conclusion_package(text,bigint)',
        'collaboration.student_work_conclusion_package(text)',
        'collaboration.work_conclusion_package(uuid,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.teacher_work_conclusion_package(text)'),
            ('ductus_app collaboration.save_work_conclusion_draft_rev(text,text,bigint)'),
            ('ductus_app collaboration.publish_work_conclusion_package(text,bigint)'),
            ('ductus_app collaboration.student_work_conclusion_package(text)') $$,
  'only the web role calls the four package entry points; the package helper is callable by no runtime role');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_sequence_privilege(r, 'collaboration.work_conclusion_draft_rev', p) $$,
  'no runtime role has any privilege on the draft revision sequence');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.save_work_conclusion_draft_rev(text,text,bigint)'::regprocedure),
  'p_document_id text, p_body text, p_rev bigint',
  'a locked save takes the document, the text and the revision only');
SELECT is(pg_get_function_result('collaboration.student_work_conclusion_package(text)'::regprocedure),
  'TABLE(package_id uuid, package_version integer, package_body text, package_published_at timestamp with time zone, package_sha256 text)',
  'the student reads the package only: no author, no draft revision, no grade');
SELECT is_empty(
  $$ SELECT attname::text FROM pg_attribute
      WHERE attrelid IN ('collaboration.work_conclusion_draft'::regclass, 'collaboration.work_conclusion_publication'::regclass)
        AND attnum > 0 AND (attname ~ 'grade|point|score|level|mark') $$,
  'neither table has a column for a grade, points, a level or a mark');

-- 2. Optimistic locking.
SELECT is(pg_temp.tp('vesna', 'doc-a'), 'draft:- pkg:-', 'before anything the teacher reads one empty row');
SELECT is(pg_temp.tprev('vesna', 'doc-a'), '-', 'there is no draft revision before the first save');
SELECT is(pg_temp.keep('r1', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt jedan.', 'NULL')) ~ '^[0-9]+$', true,
  'a save without a revision creates the draft and answers its revision');
SELECT ok(pg_temp.k('r1')::bigint >= 1, 'the first revision is 1 or more');
SELECT is(pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt jedan b.', 'NULL'), 'ZD409: conflict',
  'a save without a revision on an existing draft is a conflict');
SELECT is(pg_temp.tp('vesna', 'doc-a'), 'draft:Izmišljeni osvrt jedan. pkg:-', 'the refused save changed nothing');
SELECT is(pg_temp.keep('r2', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt dva.', pg_temp.k('r1'))) ~ '^[0-9]+$', true,
  'a save with the current revision succeeds');
SELECT ok(pg_temp.k('r2')::bigint > pg_temp.k('r1')::bigint, 'the new revision is strictly greater');
SELECT is(pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt tri.', pg_temp.k('r1')), 'ZD409: conflict',
  'a save with the stale revision is a conflict');
SELECT is(pg_temp.tp('vesna', 'doc-a'), 'draft:Izmišljeni osvrt dva. pkg:-', 'the draft text is unchanged after the stale save');
SELECT is(pg_temp.tprev('vesna', 'doc-a'), pg_temp.k('r2'), 'the stale save kept the revision');
SELECT is(pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt tri.', '-1'), 'ZD422: invalid input', 'a negative revision is invalid');
SELECT is(pg_temp.sv('vesna', 'doc-a', NULL, pg_temp.k('r1')), 'ZD409: conflict', 'a clear with the stale revision is a conflict');
SELECT is(pg_temp.tp('vesna', 'doc-a'), 'draft:Izmišljeni osvrt dva. pkg:-', 'the refused clear kept the draft');
SELECT is(pg_temp.sv('vesna', 'doc-a', NULL, pg_temp.k('r2')), '-', 'a clear with the current revision removes the draft');
SELECT is(pg_temp.tprev('vesna', 'doc-a'), '-', 'after the clear there is no revision');
SELECT is(pg_temp.keep('r3', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt tri.', 'NULL')) ~ '^[0-9]+$', true,
  'after a clear a new draft is created without a revision');
SELECT ok(pg_temp.k('r3')::bigint > pg_temp.k('r2')::bigint AND pg_temp.k('r3')::bigint > pg_temp.k('r1')::bigint,
  'a revision never repeats after a clear');
SELECT is(pg_temp.tprev('marko', 'doc-a'), '-', 'another teacher of K1 never reads Vesna''s revision');
SELECT is(pg_temp.tp('marko', 'doc-a'), 'draft:- pkg:-', 'another teacher of K1 never reads Vesna''s draft');
-- The unlocked save of 356 also moves the revision.
SELECT is(pg_temp.ask('vesna', $q$ SELECT draft_body FROM collaboration.save_work_conclusion_draft('doc-a', 'Izmišljeni osvrt stari put.') $q$),
  'Izmišljeni osvrt stari put.', 'the unlocked save still works');
SELECT isnt(pg_temp.tprev('vesna', 'doc-a'), pg_temp.k('r3'), 'the unlocked save moved the revision');
SELECT is(pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt novi.', pg_temp.k('r3')), 'ZD409: conflict',
  'a holder of the revision from before the unlocked save gets a conflict');
SELECT is(pg_temp.keep('r4', pg_temp.tprev('vesna', 'doc-a')) ~ '^[0-9]+$', true, 'the current revision is read');
SELECT is(pg_temp.sv('vesna', 'doc-a', t, pg_temp.k('r4')), 'ZD422: invalid input', format('the draft %s is refused', d))
  FROM (VALUES ('', 'empty'), ('   ', 'of spaces only'), (E'Izmi\u0001šljeno', 'with a control character'),
               (E'Izmi‮šljeno', 'with a bidirectional override'), (repeat('a', 8001), 'of 8001 characters'),
               (E'e\u0301', 'not in NFC')) AS x(t, d);
SELECT is(pg_temp.tprev('vesna', 'doc-a'), pg_temp.k('r4'), 'the refused texts left the revision');

-- 3. Publication.
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r3')), 'ZD409: conflict', 'publishing with a stale revision is a conflict');
SELECT is(pg_temp.pub('vesna', 'doc-a', '999999999999'), 'ZD409: conflict', 'publishing with an unknown revision is a conflict');
SELECT is(pg_temp.pub('marko', 'doc-a', pg_temp.k('r4')), 'ZD409: conflict', 'publishing without an own draft is a conflict');
SELECT is(pg_temp.keep('rd', pg_temp.sv('vesna', 'doc-d', 'Izmišljeni osvrt za nepredan rad.', 'NULL')) ~ '^[0-9]+$', true,
  'a draft may wait for a work that is not submitted');
SELECT is(pg_temp.pub('vesna', 'doc-d', pg_temp.k('rd')), 'ZD409: conflict', 'a work that is not submitted is not published');
SELECT is(pg_temp.rows('work_conclusion_publication'), '0', 'the refused publications add nothing');
SELECT is(pg_temp.keep('r5', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt pet.', pg_temp.k('r4'))) ~ '^[0-9]+$', true,
  'Vesna saves the text to publish');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r5')), 'true|1|1|true|true|true',
  'the first publication is version 1 with the digest of its UTF-8 text');
SELECT is(pg_temp.keep('m1', pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r5'))) ~ '^[0-9a-f-]{36}$', true, 'the publication answers its package id');
SELECT is(pg_temp.rows('work_conclusion_publication'), '1', 'the repeated publication of the same revision added no row');
SELECT is(pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r5')), pg_temp.k('m1'), 'the same revision answers the same package');
SELECT is(pg_temp.stu('ana', 'doc-a'), '1:' || pg_temp.k('m1') || '|1|' || pg_temp.txtsha('Izmišljeni osvrt pet.'),
  'Ana reads exactly that package with its version and digest');
SELECT is(pg_temp.idq(format('SELECT draft_rev::text FROM collaboration.work_conclusion_publication WHERE id = %L', pg_temp.k('m1'))),
  pg_temp.k('r5'), 'the publication stores the draft revision it was made from');
SELECT is(pg_temp.tp('marko', 'doc-a'), 'draft:- pkg:1', 'another teacher reads the package, not the draft');
SELECT is(pg_temp.keep('r6', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt šest.', pg_temp.k('r5'))) ~ '^[0-9]+$', true,
  'a new draft takes a new revision');
SELECT is(pg_temp.stu('ana', 'doc-a'), '1:' || pg_temp.k('m1') || '|1|' || pg_temp.txtsha('Izmišljeni osvrt pet.'),
  'a new draft does not change what Ana reads');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r6')), 'true|2|2|true|true|true', 'the correction is version 2');
SELECT is(pg_temp.keep('m2', pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r6'))) <> pg_temp.k('m1'), true, 'the correction is a new package');
SELECT is(pg_temp.rows('work_conclusion_publication'), '2', 'two packages in the chain');
SELECT is(pg_temp.stu('ana', 'doc-a'), '1:' || pg_temp.k('m2') || '|2|' || pg_temp.txtsha('Izmišljeni osvrt šest.'),
  'Ana reads only version 2');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r5')), 'ZD409: conflict', 'replaying the earlier revision is a conflict: the draft moved');
SELECT is(pg_temp.keep('rm', pg_temp.sv('marko', 'doc-a', 'Izmišljeni osvrt šest.', 'NULL')) ~ '^[0-9]+$', true,
  'Marko saves the text of the latest package');
SELECT is(pg_temp.pubid('marko', 'doc-a', pg_temp.k('rm')), pg_temp.k('m2'), 'publishing the text of the latest package answers the latest package');
SELECT is(pg_temp.rows('work_conclusion_publication'), '2', 'the same text adds no row');
-- The reused package is remembered for Marko's revision (Codex, #1638): after Vesna's correction,
-- Marko's retry answers the package it got and does not publish his text over the correction.
SELECT is(pg_temp.idq(format($q$ SELECT published_package_id::text FROM collaboration.work_conclusion_draft
    WHERE document_id = 'doc-a' AND author_id = %L $q$, pg_temp.id('marko'))), pg_temp.k('m2'),
  'the draft revision remembers the reused package');
SELECT is(pg_temp.keep('r7', pg_temp.sv('vesna', 'doc-a', 'Izmišljeni osvrt sedam.', pg_temp.k('r6'))) ~ '^[0-9]+$', true,
  'Vesna saves a further correction');
SELECT is(pg_temp.idq(format($q$ SELECT coalesce(published_package_id::text, '-') FROM collaboration.work_conclusion_draft
    WHERE document_id = 'doc-a' AND author_id = %L $q$, pg_temp.id('vesna'))), '-',
  'a save forgets the package of the revision it replaces');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r7')), 'true|3|3|true|true|true', 'the further correction is version 3');
SELECT is(pg_temp.keep('m3', pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r7'))) <> pg_temp.k('m2'), true, 'version 3 is a new package');
SELECT is(pg_temp.pubid('marko', 'doc-a', pg_temp.k('rm')), pg_temp.k('m2'),
  'Marko''s retry of his revision answers the package it got, not a new one');
SELECT is(pg_temp.rows('work_conclusion_publication'), '3', 'the retry after the correction adds no row');
SELECT is(pg_temp.stu('ana', 'doc-a'), '1:' || pg_temp.k('m3') || '|3|' || pg_temp.txtsha('Izmišljeni osvrt sedam.'),
  'Ana still reads the correction');
-- Clearing while holding no draft deletes nothing (Codex, #1638: no draft created after the check is lost).
SELECT is(pg_temp.sv('lea', 'doc-a', NULL, 'NULL'), 'ZD403: forbidden', 'control: Lea has no relation');
SELECT is(pg_temp.sv('vesna', 'doc-a', NULL, 'NULL'), 'ZD409: conflict', 'clearing without a revision while a draft exists is a conflict');
SELECT is(pg_temp.rows('work_conclusion_draft'), '3', 'the refused clear removed no draft');
SELECT is(pg_temp.idq(format($q$ SELECT body || '|' || version || '|' || content_sha256
    FROM collaboration.work_conclusion_package(%L, %L) $q$, pg_temp.k('m1'), pg_temp.id('fak_a'))),
  'Izmišljeni osvrt pet.|1|' || pg_temp.txtsha('Izmišljeni osvrt pet.'), 'version 1 still reads the same: it is immutable');

-- 4. Refused.
SELECT is(pg_temp.tp(a, 'doc-a'), 'ZD403: forbidden', format('%s does not read the package view of Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.sv(a, 'doc-a', 'Izmišljeni tuđi osvrt.', 'NULL'), 'ZD403: forbidden', format('%s saves no draft on Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.pub(a, 'doc-a', '1'), 'ZD403: forbidden', format('%s publishes nothing on Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.stu(a, 'doc-a'), 'ZD403: forbidden', format('%s does not read Ana''s package', a))
  FROM unnest(ARRAY['vesna', 'marko', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.tp('vesna', 'doc-nepostojeci'), 'ZD403: forbidden', 'an unknown work reads as no relation');
SELECT is(pg_temp.sv('vesna', 'doc-nepostojeci', 'Izmišljeni osvrt.', 'NULL'), 'ZD403: forbidden', 'an unknown work saves nothing');
SELECT is(pg_temp.pub('vesna', 'doc-nepostojeci', '1'), 'ZD403: forbidden', 'an unknown work publishes nothing');
SELECT is(pg_temp.stu('ana', 'doc-nepostojeci'), 'ZD403: forbidden', 'an unknown work reads as no relation for a student');
SELECT is(pg_temp.tp('vesna', 'doc-b'), 'ZD403: forbidden', 'Vesna never reaches a work of fak-b');
SELECT is(pg_temp.sv('vesna', 'doc-b', 'Izmišljeni osvrt.', 'NULL'), 'ZD403: forbidden', 'Vesna saves nothing on a work of fak-b');
SELECT is(pg_temp.tp('anon', 'doc-a'), 'ZD401: not authenticated', 'no session, no teacher answer');
SELECT is(pg_temp.sv('anon', 'doc-a', 'Izmišljeni osvrt.', 'NULL'), 'ZD401: not authenticated', 'no session, no save');
SELECT is(pg_temp.pub('anon', 'doc-a', '1'), 'ZD401: not authenticated', 'no session, no publication');
SELECT is(pg_temp.stu('anon', 'doc-a'), 'ZD401: not authenticated', 'no session, no student read');
SELECT is(pg_temp.stu('ana', 'doc-d'), 'ZD403: forbidden', 'Ana does not read Dora''s work');
SELECT is(pg_temp.tp('ana', 'doc-d'), 'ZD403: forbidden', 'Ana has no teacher view of Dora''s work');
SELECT is(pg_temp.stu('dora', 'doc-d'), '0:-', 'Dora reads no package of her work that is not published');

-- 5. Append-only, and nothing of the submission or the evidence changed.
SELECT throws_ok($$ UPDATE collaboration.work_conclusion_publication SET body = 'Izmišljena izmjena.' $$,
  'ZD409', 'work conclusion publication is append-only', 'a stored publication is never changed');
SELECT is((SELECT count(*) FROM evidence.submission), (SELECT submissions FROM untouched), 'no submission was added');
SELECT is((SELECT count(*) FROM evidence.submission_request), (SELECT requests FROM untouched), 'no submission request was added');
SELECT is((SELECT count(*) FROM evidence.document_revision), (SELECT revisions FROM untouched), 'no revision was added');
SELECT is((SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a'), (SELECT doc_hash FROM untouched),
  'the work''s hash is unchanged');

SELECT * FROM finish();
ROLLBACK;
