-- SRV-PREDANO-4 (Ductus#2071): the mentor's closing review of a submitted work
-- (20261223570000). Only a teacher of the work keeps a draft, and only the teacher
-- who wrote it reads it; a teacher publishes it only after the work is submitted;
-- only the student owner reads the latest publication, never a draft, and nothing
-- before the first one. A publication is appended, never changed. Another teacher
-- of the same work, a co-mentor by work grant, an administrator, another student
-- and another institution are refused. No grade is stored. Nothing here touches the
-- submission or the evidence, and the rows go with the document. Every person,
-- document and text below is invented; the documents are those of the fixture.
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

-- One line per answer: draft | published, '-' for none.
CREATE FUNCTION pg_temp.teacher(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_body, '-') || ' | ' || coalesce(published_body, '-')
          FROM collaboration.teacher_work_conclusion(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.save(p_actor text, p_doc text, p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_body, '-') || ' | ' || coalesce(published_body, '-')
          FROM collaboration.save_work_conclusion_draft(%L, %L) $q$, p_doc, p_body));
$$;
CREATE FUNCTION pg_temp.publish(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_body, '-') || ' | ' || coalesce(published_body, '-')
               || ' | ' || (published_at IS NOT NULL)
          FROM collaboration.publish_work_conclusion(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.student(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(string_agg(body, ','), '-')
          FROM collaboration.student_work_conclusion(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.rows(p_table text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  EXECUTE format('SELECT count(*)::text FROM collaboration.%I', p_table) INTO v;
  RESET ROLE;
  RETURN v;
END
$$;

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.submission_request) AS requests,
       (SELECT count(*) FROM evidence.document_revision) AS revisions,
       (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') AS doc_hash;

-- 1. Catalogue: owner, forced RLS, one owner policy each, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname IN ('work_conclusion_draft', 'work_conclusion_publication')
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('work_conclusion_draft'), ('work_conclusion_publication') $$,
  'the identity role owns both tables and RLS is forced on them');
SELECT bag_eq(
  $$ SELECT tablename::text, policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename IN ('work_conclusion_draft', 'work_conclusion_publication') $$,
  $$ VALUES ('work_conclusion_draft', 'work_conclusion_draft_owner', '{ductus_identity}', 'ALL'),
            ('work_conclusion_publication', 'work_conclusion_publication_owner', '{ductus_identity}', 'ALL') $$,
  'each table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p
       FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.work_conclusion_draft', 'collaboration.work_conclusion_publication']) AS t
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role reads or writes a draft or a publication directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.teacher_work_conclusion(text)'::regprocedure,
        'collaboration.save_work_conclusion_draft(text,text)'::regprocedure,
        'collaboration.publish_work_conclusion(text)'::regprocedure,
        'collaboration.student_work_conclusion(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the four entry points are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.teacher_work_conclusion(text)',
        'collaboration.save_work_conclusion_draft(text,text)',
        'collaboration.publish_work_conclusion(text)',
        'collaboration.student_work_conclusion(text)',
        'collaboration.work_conclusion_teacher_scope(text)',
        'collaboration.latest_work_conclusion(text,uuid)',
        'collaboration.work_conclusion_publication_append_only()']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.teacher_work_conclusion(text)'),
            ('ductus_app collaboration.save_work_conclusion_draft(text,text)'),
            ('ductus_app collaboration.publish_work_conclusion(text)'),
            ('ductus_app collaboration.student_work_conclusion(text)') $$,
  'only the web role calls the four entry points; the helpers are callable by no runtime role');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.save_work_conclusion_draft(text,text)'::regprocedure),
  'p_document_id text, p_body text',
  'a save takes no author, owner, institution, time or grade: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.student_work_conclusion(text)'::regprocedure),
  'TABLE(body text, published_at timestamp with time zone)',
  'the student reads the text and the time only: no author, no draft, no grade');
SELECT is_empty(
  $$ SELECT attname::text FROM pg_attribute
      WHERE attrelid IN ('collaboration.work_conclusion_draft'::regclass, 'collaboration.work_conclusion_publication'::regclass)
        AND attnum > 0 AND (attname ~ 'grade|point|score|level|mark') $$,
  'neither table has a column for a grade, points, a level or a mark');

-- 2. Before anything: the teacher reads no draft and no publication; the student reads nothing.
SELECT is(pg_temp.teacher('vesna', 'doc-a'), '- | -', 'the teacher of K1 reads one empty row for Ana''s work');
SELECT is(pg_temp.student('ana', 'doc-a'), '0:-', 'Ana reads nothing before the first publication');

-- 3. The draft: only its author reads it, never the student.
SELECT is(pg_temp.save('vesna', 'doc-a', 'Izmišljeni osvrt: rad je jasan.'), 'Izmišljeni osvrt: rad je jasan. | -',
  'Vesna saves a draft and reads it back');
SELECT is(pg_temp.save('vesna', 'doc-a', 'Izmišljeni osvrt: rad je jasan i uredan.'),
  'Izmišljeni osvrt: rad je jasan i uredan. | -', 'a second save replaces the draft');
SELECT is(pg_temp.rows('work_conclusion_draft'), '1', 'one draft row per work and teacher');
SELECT is(pg_temp.student('ana', 'doc-a'), '0:-', 'Ana never reads a draft');
SELECT is(pg_temp.teacher('marko', 'doc-a'), '- | -', 'another teacher of K1 never reads Vesna''s draft');
SELECT is(pg_temp.publish('marko', 'doc-a'), 'ZD409: conflict', 'a teacher without a draft has nothing to publish');

-- 4. Publication only after submission.
SELECT is(pg_temp.save('vesna', 'doc-d', 'Izmišljeni osvrt za nepredan rad.'), 'Izmišljeni osvrt za nepredan rad. | -',
  'a draft may wait for a work that is not submitted yet');
SELECT is(pg_temp.publish('vesna', 'doc-d'), 'ZD409: conflict', 'a work that is not submitted is not published');
SELECT is(pg_temp.rows('work_conclusion_publication'), '0', 'the refused publication adds nothing');

-- 5. Publish, read as the owner, retry, correct.
SELECT is(pg_temp.publish('vesna', 'doc-a'),
  'Izmišljeni osvrt: rad je jasan i uredan. | Izmišljeni osvrt: rad je jasan i uredan. | true',
  'Vesna publishes her draft; the draft stays');
SELECT is(pg_temp.student('ana', 'doc-a'), '1:Izmišljeni osvrt: rad je jasan i uredan.', 'Ana reads the publication');
SELECT is(pg_temp.teacher('marko', 'doc-a'), '- | Izmišljeni osvrt: rad je jasan i uredan.',
  'another teacher of the work reads the publication, not the draft');
SELECT is(pg_temp.publish('vesna', 'doc-a'),
  'Izmišljeni osvrt: rad je jasan i uredan. | Izmišljeni osvrt: rad je jasan i uredan. | true',
  'publishing the same text again is a retry');
SELECT is(pg_temp.rows('work_conclusion_publication'), '1', 'the retry adds no row');
SELECT is(pg_temp.save('vesna', 'doc-a', 'Izmišljeni ispravljeni osvrt.'),
  'Izmišljeni ispravljeni osvrt. | Izmišljeni osvrt: rad je jasan i uredan.', 'a new draft does not change the publication');
SELECT is(pg_temp.student('ana', 'doc-a'), '1:Izmišljeni osvrt: rad je jasan i uredan.', 'Ana still reads the earlier publication');
SELECT is(pg_temp.publish('vesna', 'doc-a'), 'Izmišljeni ispravljeni osvrt. | Izmišljeni ispravljeni osvrt. | true',
  'the correction is published');
SELECT is(pg_temp.student('ana', 'doc-a'), '1:Izmišljeni ispravljeni osvrt.', 'Ana reads only the latest publication');
SELECT is(pg_temp.rows('work_conclusion_publication'), '2', 'the correction is a new row');
SELECT is(pg_temp.save('vesna', 'doc-a', NULL), '- | Izmišljeni ispravljeni osvrt.', 'a null clears the draft only');
SELECT is(pg_temp.rows('work_conclusion_draft'), '1', 'only the draft on doc-d is left');
SELECT is(pg_temp.student('ana', 'doc-a'), '1:Izmišljeni ispravljeni osvrt.', 'clearing the draft keeps the publication');

-- 5a. The teacher's private note, reading progress (of the work and of its submitted version) and
-- newer draft on the same work are stored, and the student's whole answer is still the publication.
SELECT is(pg_temp.ask('vesna', $q$ SELECT body FROM collaboration.save_private_note('doc-a',
    '00000000-0000-4000-8000-000000356a01', 'Izmišljena privatna bilješka.') $q$),
  'Izmišljena privatna bilješka.', 'Vesna keeps a private note on Ana''s work');
SELECT is(pg_temp.ask('vesna', $q$ SELECT count(*) FROM collaboration.save_reading_progress('doc-a',
    ARRAY['00000000-0000-4000-8000-000000356a02']::uuid[]) $q$), '1', 'Vesna marks a chapter as read');
SELECT is(pg_temp.ask('vesna', $q$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 1,
    ARRAY['00000000-0000-4000-8000-000000356a03']::uuid[]) $q$), '1',
  'Vesna marks a chapter of the submitted version as read');
SELECT is(pg_temp.save('vesna', 'doc-a', 'Izmišljeni noviji nacrt.'),
  'Izmišljeni noviji nacrt. | Izmišljeni ispravljeni osvrt.', 'Vesna keeps a draft newer than the publication');
SELECT is(pg_temp.ask('ana', $q$ SELECT jsonb_agg(to_jsonb(c) - 'published_at')::text
    FROM collaboration.student_work_conclusion('doc-a') c $q$),
  '[{"body": "Izmišljeni ispravljeni osvrt."}]',
  'beside its time, Ana''s whole answer is the published text: no note, reading progress or draft');
SELECT is(pg_temp.save('vesna', 'doc-a', NULL), '- | Izmišljeni ispravljeni osvrt.', 'the newer draft is cleared');

-- 6. Refused: one answer for no relation and no document.
SELECT is(pg_temp.teacher(a, 'doc-a'), 'ZD403: forbidden', format('%s does not read the teacher''s view of Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.save(a, 'doc-a', 'Izmišljeni tuđi osvrt.'), 'ZD403: forbidden', format('%s saves no draft on Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.publish(a, 'doc-a'), 'ZD403: forbidden', format('%s publishes nothing on Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.student(a, 'doc-a'), 'ZD403: forbidden', format('%s does not read Ana''s publication', a))
  FROM unnest(ARRAY['vesna', 'marko', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.teacher('vesna', 'doc-nepostojeci'), 'ZD403: forbidden', 'an unknown work reads as no relation');
SELECT is(pg_temp.student('ana', 'doc-nepostojeci'), 'ZD403: forbidden', 'an unknown work reads as no relation for a student');
SELECT is(pg_temp.teacher('petra', 'doc-b'), '- | -', 'Petra reads her own institution''s work (control)');
SELECT is(pg_temp.teacher('vesna', 'doc-b'), 'ZD403: forbidden', 'Vesna never reaches a work of fak-b');
SELECT is(pg_temp.teacher('anon', 'doc-a'), 'ZD401: not authenticated', 'no session, no answer');
SELECT is(pg_temp.student('expired', 'doc-a'), 'ZD401: not authenticated', 'an expired session reads nothing');

-- 7. Invalid text, refused before the table.
SELECT is(pg_temp.save('vesna', 'doc-a', t), 'ZD422: invalid input', format('the draft %s is refused', d))
  FROM (VALUES ('', 'empty'), ('   ', 'of spaces only'), (E'Izmi\u0001šljeno', 'with a control character'),
               (E'Izmi‮šljeno', 'with a bidirectional override'), (repeat('a', 8001), 'of 8001 characters'),
               (E'é', 'not in NFC')) AS x(t, d);
SELECT is(pg_temp.save('vesna', 'doc-a', repeat('a', 8000)), repeat('a', 8000) || ' | Izmišljeni ispravljeni osvrt.',
  '8000 characters, with newlines and tabs allowed, are kept');
SELECT is(pg_temp.save('vesna', 'doc-a', E'Prvi redak.\n\tDrugi redak.'), E'Prvi redak.\n\tDrugi redak. | Izmišljeni ispravljeni osvrt.',
  'a newline and a tab are kept');

-- 8. Append-only, and nothing of the submission or the evidence changed.
SELECT throws_ok($$ UPDATE collaboration.work_conclusion_publication SET body = 'Izmišljena izmjena.' $$,
  'ZD409', 'work conclusion publication is append-only', 'a stored publication is never changed');
SELECT is((SELECT count(*) FROM evidence.submission), (SELECT submissions FROM untouched), 'no submission was added');
SELECT is((SELECT count(*) FROM evidence.submission_request), (SELECT requests FROM untouched), 'no submission request was added');
SELECT is((SELECT count(*) FROM evidence.document_revision), (SELECT revisions FROM untouched), 'no revision was added');
SELECT is((SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a'), (SELECT doc_hash FROM untouched),
  'the work''s hash is unchanged');

-- 9. The rows go with the document: the retention sweep removes those of a work that is gone.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_conclusion_draft (institution_id, document_id, assignment_id, owner_id, author_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-osvrt', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Izmišljeni nacrt.');
INSERT INTO collaboration.work_conclusion_publication (id, institution_id, document_id, assignment_id, owner_id, author_id, body)
VALUES ('00000000-0000-4000-8000-000000356f01', pg_temp.id('fak_a'), 'doc-gone-osvrt', pg_temp.id('z1'),
        pg_temp.id('ana'), pg_temp.id('vesna'), 'Izmišljena objava.');
INSERT INTO collaboration.work_conclusion_publication (institution_id, document_id, assignment_id, owner_id, author_id, body, replaces_id)
VALUES (pg_temp.id('fak_a'), 'doc-gone-osvrt', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
        'Izmišljena ispravka.', '00000000-0000-4000-8000-000000356f01');
RESET ROLE;
CREATE FUNCTION pg_temp.purge() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v bigint;
BEGIN
  SET LOCAL ROLE ductus_retention;
  v := collaboration.purge_orphan_work_data();
  RESET ROLE;
  RETURN v;
END
$$;
SELECT is(pg_temp.purge(), 3::bigint, 'the sweep counts the draft and both publications of the gone work');
SELECT is((SELECT count(*) FROM collaboration.work_conclusion_draft WHERE document_id = 'doc-gone-osvrt'), 0::bigint,
  'the draft of the gone work is removed');
SELECT is((SELECT count(*) FROM collaboration.work_conclusion_publication WHERE document_id = 'doc-gone-osvrt'), 0::bigint,
  'the publications of the gone work are removed');
SELECT is((SELECT count(*) FROM collaboration.work_conclusion_publication WHERE document_id = 'doc-a'), 2::bigint,
  'the publications of a work that exists stay');

SELECT * FROM finish();
ROLLBACK;
