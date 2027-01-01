-- OC-22 (20261231235300): a teacher of the work links a comment thread to a
-- criterion of the assignment's rubric by hand; the student reads the criterion
-- only while it is in the rubric they read. Personas of institution.inc and
-- evidence-acceptance.inc, all invented: Ana writes doc-a in Vesna's course K1.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.link(p_actor text, p_thread text, p_version integer, p_criterion text, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT collaboration.set_comment_thread_criterion(%L, %L::uuid, %L::integer, %L)::text',
    p_doc, p_thread, p_version, p_criterion)), '')
$$;
-- The title of the criterion on every row of the thread, '-' where there is none.
CREATE FUNCTION pg_temp.listed(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(coalesce(l.criterion->>'title', '-'), ',' ORDER BY l.comment_position)
    FROM collaboration.list_comments_v4('doc-a') l WHERE l.thread_id = %L::uuid $q$, p_thread))
$$;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(coalesce((SELECT string_agg(row_to_json(d)::text, '|' ORDER BY d.id) FROM evidence.document d), '')
    || coalesce((SELECT string_agg(row_to_json(r)::text, '|' ORDER BY r.document_id, r.revision) FROM evidence.document_revision r), ''))
$$;
CREATE FUNCTION pg_temp.rubric(p_from integer, p_title text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format($q$ SELECT version FROM app.publish_assignment_rubric({z1}, %s, %L::jsonb) $q$, p_from,
    jsonb_build_array(jsonb_build_object('id', 'sources', 'title', p_title, 'levels',
      '[{"label":"Nisko","descriptor":""},{"label":"Srednje","descriptor":""},{"label":"Visoko","descriptor":""}]'::jsonb))))
$$;

-- 1. Catalogue: definer RPCs of the identity role for the web role alone; the reader is nobody's.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.set_comment_thread_criterion(text,uuid,integer,text)'::regprocedure,
                      'collaboration.list_comments_v4(text)'::regprocedure, 'collaboration.list_comment_drafts_v2(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the write and both lists are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                                            'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.set_comment_thread_criterion(text,uuid,integer,text)', 'collaboration.list_comments_v4(text)',
                              'collaboration.list_comment_drafts_v2(text)', 'collaboration.comment_thread_criterion(uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.set_comment_thread_criterion(text,uuid,integer,text)'),
            ('ductus_app collaboration.list_comments_v4(text)'), ('ductus_app collaboration.list_comment_drafts_v2(text)') $$,
  'only the web role executes the three RPCs, and no runtime role the reader');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.list_comments_v4(text)'::regprocedure),
  replace(pg_get_function_result('collaboration.list_comments_v3(text)'::regprocedure), 'place jsonb)', 'place jsonb, criterion jsonb)'),
  'list_comments_v4 is list_comments_v3 with the criterion as its last column');
SELECT is(pg_get_function_result('collaboration.list_comment_drafts_v2(text)'::regprocedure),
  regexp_replace(pg_get_function_result('collaboration.list_comment_drafts(text)'::regprocedure), '\)$', ', criterion jsonb)'),
  'list_comment_drafts_v2 is list_comment_drafts with the criterion as its last column');
SELECT ok((SELECT convalidated FROM pg_constraint WHERE conname = 'comment_thread_criterion_check'), 'the check is validated');

INSERT INTO ref SELECT 'ev-revision-0', pg_temp.evidence_print();
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
INSERT INTO ref SELECT 'ev-before', pg_temp.evidence_print();
SELECT isnt(pg_temp.v('ev-before'), pg_temp.v('ev-revision-0'), 'fixture: the print of the evidence sees a new revision');
INSERT INTO ref SELECT 't1', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-a', 'Izmišljeni komentar.',
  '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'::jsonb) $$);
INSERT INTO ref SELECT 't-ana', pg_temp.ask('ana', $$ SELECT collaboration.create_comment('doc-a', 'Izmišljeno pitanje.',
  '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'::jsonb) $$);
SELECT matches(pg_temp.v(t), '^[0-9a-f-]{36}$', 'fixture: thread ' || t) FROM unnest(ARRAY['t1', 't-ana']) t;
SELECT throws_ok(format($$ UPDATE collaboration.comment_thread SET %s WHERE id = %L $$, w.half, pg_temp.v('t1')), '23514', NULL, w.what)
FROM (VALUES ('criterion_id = ''sources''', 'a criterion without a version cannot be stored'),
             ('rubric_version = 0', 'nor a version without a criterion'),
             ('rubric_version = -1, criterion_id = ''sources''', 'nor a negative version'),
             ('rubric_version = 0, criterion_id = ''Izvori rada''', 'nor an id that is not one')) AS w (half, what);

-- 2. The wrong people; nothing is written.
SELECT is(pg_temp.link(a.name, pg_temp.v('t1'), 0, 'sources'), a.answer, a.name || ' links no comment on Ana''s work')
FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD404: not found'), ('marko', 'ZD404: not found'), ('iva', 'ZD404: not found'),
             ('boris', 'ZD404: not found'), ('nina', 'ZD404: not found'), ('tomo', 'ZD404: not found'),
             ('petra', 'ZD404: not found'), ('lea', 'ZD404: not found')) AS a (name, answer);
SELECT matches(pg_temp.link(t, pg_temp.v('t1'), 0, 'sources'), '^ZD401', 'a link with session ' || t || ' is not signed in')
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) t;
SELECT is(pg_temp.link('vesna', w.thread, 0, 'sources', w.doc), 'ZD404: not found', w.what)
FROM (VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'doc-a', 'an unknown thread'),
             (pg_temp.v('t1'), 'doc-b', 'a thread named with another work'),
             (pg_temp.v('t1'), 'doc-nema', 'a thread named with a missing work')) AS w (thread, doc, what);
SELECT is(pg_temp.link('ana', pg_temp.v('t1'), 0, 'nema'), 'ZD403: forbidden', 'the relation is decided before the criterion');

-- 3. Only a criterion of the version in force, only on an open thread a teacher opened.
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), w.version, w.criterion), 'ZD422: invalid input', w.what || ' is refused')
FROM (VALUES (0, 'nema', 'an unknown criterion'), (1, 'sources', 'a version that is not there'),
             (NULL, 'sources', 'a criterion without a version'), (0, NULL, 'a version without a criterion')) AS w (version, criterion, what);
SELECT is(pg_temp.link('vesna', pg_temp.v('t-ana'), 0, 'sources'), 'ZD409: conflict', 'a thread the student opened takes no criterion');
SELECT is((SELECT count(*)::integer FROM collaboration.comment_thread WHERE criterion_id IS NOT NULL), 0, 'no refused link left a trace');

-- 4. The link, read by the teacher and the student; the thread keeps its place.
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), 0, 'sources'), '', 'Vesna links her comment to a default criterion');
SELECT is(pg_temp.ask(a, format($$ SELECT concat_ws('|', criterion, anchor->>'quote') FROM collaboration.list_comments_v4('doc-a') WHERE thread_id = %L $$, pg_temp.v('t1'))),
  concat_ws('|', '{"rubricVersion": 0, "criterionId": "sources", "title": "workingCriteria.sources"}'::jsonb, 'primjer'),
  a || ' reads the criterion and the place in the text')
FROM unnest(ARRAY['vesna', 'ana']) a;
SELECT is(pg_temp.listed('ana', pg_temp.v('t-ana')), '-', 'the other thread carries none');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM collaboration.list_comments_v4('doc-a') $$),
  pg_temp.ask('dora', $$ SELECT count(*)::text FROM collaboration.list_comments_v3('doc-a') $$), 'another student reads what she read before');
SELECT matches(pg_temp.ask('ana', format($$ SELECT collaboration.reply_comment(%L, 'Izmišljeni odgovor.') $$, pg_temp.v('t1'))),
  '^[0-9a-f-]{36}$', 'fixture: Ana replies');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), 'workingCriteria.sources,-', 'only the opening comment carries the criterion');
UPDATE collaboration.comment_thread SET updated_at = '2026-12-01T10:00:00Z' WHERE id = pg_temp.v('t1')::uuid;
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), 0, 'sources'), '', 'the same link again is accepted');
SELECT is((SELECT updated_at FROM collaboration.comment_thread WHERE id = pg_temp.v('t1')::uuid), '2026-12-01T10:00:00Z'::timestamptz,
  'and writes nothing');

-- 5. A rubric of the teacher's own: a criterion the student no longer reads is not in their answer.
SELECT is(pg_temp.rubric(0, 'Izvori rada'), '1', 'Vesna sets her own rubric');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t1')), 'workingCriteria.sources,-', 'the teacher still reads the link of the earlier version');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), '-,-', 'the student does not: that criterion is not in the rubric she reads');
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), 0, 'sources'), 'ZD422: invalid input', 'an earlier version is no longer linked to');
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), 1, 'sources'), '', 'the comment moves to the criterion of the version in force');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), 'Izvori rada,-', 'the student reads it again');
SELECT is(pg_temp.rubric(1, 'Izvori rada'), '2', 'a version with the same criterion');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), 'Izvori rada,-', 'the student still reads the same criterion');
SELECT is(pg_temp.rubric(2, 'Literatura'), '3', 'a version with the criterion reworded');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), '-,-', 'the earlier wording is not in what the student reads');

-- 6. A draft: its author links and reads it, nobody else learns of it; publishing keeps the link.
INSERT INTO ref SELECT 'draft', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment_draft('doc-a', 'Izmišljeni nacrt.',
  '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'::jsonb) $$);
SELECT is(pg_temp.link('vesna', pg_temp.v('draft'), 3, 'sources'), '', 'Vesna links her draft');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(criterion->>'title', ',') FROM collaboration.list_comment_drafts_v2('doc-a') $$),
  'Literatura', 'and reads the criterion in the list of drafts');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');
SELECT is(pg_temp.link('marko', pg_temp.v('draft'), 3, 'sources'), 'ZD404: not found', 'a second teacher of the course does not see the draft');
SELECT is(pg_temp.link('ana', pg_temp.v('draft'), 3, 'sources'), 'ZD404: not found', 'nor does the student');
SELECT is(coalesce(pg_temp.listed('ana', pg_temp.v('draft')), ''), '', 'the draft is not in her list');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-a')::text $$), '1', 'Vesna publishes the draft');
SELECT is(pg_temp.listed('ana', pg_temp.v('draft')), 'Literatura', 'the student reads the published comment with its criterion');
SELECT is(pg_temp.link('marko', pg_temp.v('draft'), NULL, NULL), '', 'a second teacher of the course removes the link of a published comment');
SELECT is(pg_temp.listed('vesna', pg_temp.v('draft')), '-', 'and it is gone');

-- 7. A resolved thread keeps its criterion and takes no other.
SELECT is(coalesce(pg_temp.ask('vesna', format($$ SELECT collaboration.resolve_thread(%L)::text $$, pg_temp.v('t1'))), ''), '', 'Vesna resolves the thread');
SELECT is(pg_temp.link('vesna', pg_temp.v('t1'), NULL, NULL), 'ZD409: conflict', 'its link does not change');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t1')), 'Izvori rada,-', 'and is still read');

-- 8. The link is no mark and no change of the work.
SELECT is((SELECT count(*)::integer FROM collaboration.work_rubric_level), 0, 'a link writes no level');
SELECT is(pg_temp.evidence_print(), pg_temp.v('ev-before'), 'no document or revision changed');

SELECT * FROM finish();
ROLLBACK;
