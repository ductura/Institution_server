-- SRV-MOJI-ZADACI-NAPREDAK (migration 20261221630000): per assignment of the
-- caller's open student courses, the head of the caller's own work and whether
-- a teacher's feedback on it exists and is unread
-- (institution.student_assignment_progress over app.student_own_work_heads).
-- Without the migration every call below fails (no such function).
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana
-- has doc-a on Z1 of K1 (Vesna teaches K1); Dora, also of K1, has no work;
-- Tomo has doc-b on Z3 of K3 at fak-b; Boris is in no course.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Each row the actor reads, as one line, by assignment; '-' for none.
CREATE FUNCTION pg_temp.progress(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws('|', a.title, p.document_kind, coalesce(p.document_id, '-'),
             coalesce(p.current_revision::text, '-'), coalesce(left(p.content_hash, 8), '-'),
             (p.last_edited_at IS NOT NULL)::text, p.has_feedback::text, p.feedback_unread::text),
             ' ; ' ORDER BY a.title), '-')
      FROM institution.student_assignment_progress() p
      JOIN institution.student_assignments() a ON a.assignment_id = p.assignment_id $q$)
$$;
-- Ana's feedback flags on Z1 only.
CREATE FUNCTION pg_temp.flags() RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$
    SELECT p.has_feedback::text || '|' || p.feedback_unread::text
      FROM institution.student_assignment_progress() p WHERE p.assignment_id = %L $q$, pg_temp.id('z1')))
$$;

-- 1. Rows: exactly those of student_assignments(), the work only the caller's own.
SELECT is(pg_temp.progress('ana'), format('Z1|text|doc-a|0|%s|true|false|false', left(pg_temp.h('a'), 8)),
          'Ana reads Z1 with her own work doc-a at revision 0, no feedback yet');
SELECT is(pg_temp.progress('dora'), 'Z1|text|-|-|-|false|false|false',
          'Dora of the same course reads Z1 without any work: never Ana''s doc-a');
SELECT is(pg_temp.progress('tomo'), format('Z3|text|doc-b|0|%s|true|false|false', left(pg_temp.h('c'), 8)),
          'Tomo of fak-b reads only Z3 with his own doc-b');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_assignment_progress() $$),
          pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_assignments() $$),
          'Ana reads as many rows as student_assignments() gives her');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.student_assignment_progress() $$), '0',
          'Vesna teaches K1 and is no student: reads no row, so no field of Ana''s work');
SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM institution.student_assignment_progress() $$), '0',
          'Boris in no course reads nothing');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.student_assignment_progress() $$),
          'ZD401: not authenticated', 'without a session the read is refused');

-- 2. The heads helper is for the progress function only, never the web role.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.student_own_work_heads() $$),
          '42501: permission denied for function student_own_work_heads',
          'the web role cannot call app.student_own_work_heads');

-- 3. Feedback: a draft is none; a published teacher comment is unread until Ana opens it.
INSERT INTO ref SELECT 'thread', pg_temp.ask('vesna', $$ SELECT collaboration.create_comment_draft('doc-a', 'Izmišljeni komentar.', '{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "quote": "a", "prefix": "", "suffix": "", "startHint": 0, "endHint": 1}') $$);
SELECT matches(pg_temp.id('thread')::text, '^[0-9a-f-]{36}$', 'Vesna writes a draft comment on doc-a');
SELECT is(pg_temp.flags(), 'false|false', 'a draft is no feedback');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM collaboration.publish_comments('doc-a') $$), '1',
          'Vesna publishes it');
SELECT is(pg_temp.flags(), 'true|true', 'Ana has feedback and has not opened it');
SELECT is(pg_temp.progress('dora'), 'Z1|text|-|-|-|false|false|false',
          'Dora still has no feedback: the comment is on Ana''s work');
INSERT INTO ref SELECT 'comment', c.id::text FROM collaboration.comment c WHERE c.thread_id = pg_temp.id('thread');
SELECT is(pg_temp.ask('ana', format($$ SELECT item_kind FROM collaboration.mark_work_items_seen('doc-a', ARRAY['comment'], ARRAY[%L]::uuid[]) $$,
          pg_temp.id('comment'))), 'comment', 'Ana opens the comment');
SELECT is(pg_temp.flags(), 'true|false', 'the feedback stays, it is no longer unread');

-- 4. A revision request is feedback too; withdrawn, it is none.
SELECT is(pg_temp.ask('vesna', $$ SELECT state FROM collaboration.create_revision_request('doc-a',
          '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"a","prefix":"","suffix":"","startHint":0,"endHint":1}',
          'Izmišljena uputa.', 0) $$), 'open', 'Vesna asks Ana for a revision');
SELECT is(pg_temp.flags(), 'true|true', 'the new revision request is unread');
UPDATE collaboration.revision_request SET state = 'withdrawn' WHERE document_id = 'doc-a';
SELECT is(pg_temp.flags(), 'true|false', 'withdrawn, it counts no more; the opened comment remains');

-- 5. The functions: SECURITY DEFINER, empty search_path, STABLE, one grant each.
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
   WHERE p.oid IN ('institution.student_assignment_progress()'::regprocedure, 'app.student_own_work_heads()'::regprocedure)
     AND (NOT p.prosecdef OR p.provolatile <> 's' OR p.proconfig::text <> '{"search_path=\"\""}') $$,
  'both are STABLE SECURITY DEFINER with an empty search_path');
SELECT bag_eq($$
  SELECT f || ' ' || r FROM unnest(ARRAY['institution.student_assignment_progress()', 'app.student_own_work_heads()']) AS f
   CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
   WHERE has_function_privilege(r, f, 'EXECUTE')
     AND r <> (SELECT pg_get_userbyid(p.proowner)::text FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  $$ VALUES ('institution.student_assignment_progress() ductus_app'), ('app.student_own_work_heads() ductus_identity') $$,
  'the web role calls the progress function, only its owner role the helper');

SELECT * FROM finish();
ROLLBACK;
