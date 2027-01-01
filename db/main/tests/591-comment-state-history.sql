-- PL-3R02 (20270102080000): when a comment thread was resolved and opened again,
-- recorded whoever did it, and who reads it in the replay. The team reads are in
-- 502 too (read_replay_comment_states). Every person, text and date is invented
-- (fixtures/evidence-acceptance.inc: Ana's work doc-a in Vesna's course K1;
-- Marko teaches K2, Dora studies in K1; Tomo and Petra are of another faculty).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.act(p_actor text, p_fn text, p_name text, p_rest text DEFAULT '') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT collaboration.%I(%L::uuid%s)::text', p_fn, pg_temp.v(p_name), p_rest)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.draft(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ref SELECT p_name, pg_temp.ask('vesna', format(
    'SELECT collaboration.create_comment_draft_v2(''doc-a'', %L, NULL, ''must'')', 'Izmišljeno ' || p_name))
$$;
-- The rows of one thread as they are kept, and all that an actor reads.
CREATE FUNCTION pg_temp.kept(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws(':', position, change, actor_role), ' ' ORDER BY position), '-')
    FROM collaboration.comment_thread_state_change WHERE thread_id = pg_temp.v(p_name)::uuid
$$;
CREATE FUNCTION pg_temp.shown(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN a.v LIKE '[%' THEN coalesce((
      SELECT string_agg(concat_ws(':', r.name, m.x ->> 'change', coalesce(m.x ->> 'actor_role', '?'),
               coalesce(to_char((m.x ->> 'changed_window')::timestamptz AT TIME ZONE 'UTC', 'HH24.MI.SS'), '?'),
               coalesce(m.x ->> 'revision', '?')), ' ' ORDER BY m.n)
        FROM jsonb_array_elements(a.v::jsonb) WITH ORDINALITY AS m (x, n)
        LEFT JOIN ref r ON r.val = m.x ->> 'thread_id'), '-') ELSE a.v END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$ SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]')::text FROM app.read_replay_comment_states(%L) s $q$, p_doc))) AS a (v)
$$;

-- 1. Catalogue.
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proowner = 'ductus_identity'::regrole,
  'the read is SECURITY DEFINER of the identity role with an empty search_path')
  FROM pg_proc p WHERE p.oid = 'app.read_replay_comment_states(text)'::regprocedure;
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') AS x (r), unnest(ARRAY['app.read_replay_comment_states(text)', 'collaboration.record_comment_thread_state()']) AS f
      WHERE r <> 'ductus_identity' AND has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:app.read_replay_comment_states(text)') $$,
  'only the web role executes the read; no one the trigger');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE') AND NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration the identity role keeps no CREATE');

-- 2. Every way to resolve and to open again leaves one row; nothing else does.
SELECT pg_temp.draft(n) FROM unnest(ARRAY['teacher', 'student', 'sent-back', 'deleted']) AS n;
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-a') $$), '4', 'fixture: Vesna publishes four');
SELECT is(pg_temp.kept('teacher') || pg_temp.shown('ana'), '--', 'a published comment alone is no change');
SELECT is(pg_temp.act('vesna', 'resolve_thread', 'teacher') || pg_temp.act('vesna', 'reopen_thread', 'teacher')
    || pg_temp.act('vesna', 'resolve_thread', 'teacher'), 'okokok', 'Vesna resolves, opens and resolves');
SELECT is(pg_temp.kept('teacher'), '1:resolved:teacher 2:reopened:teacher 3:resolved:teacher', 'all three stay, in order');
SELECT is(pg_temp.act('vesna', 'resolve_thread', 'teacher'), 'ZD409: conflict', 'a resolved thread is not resolved again');
SELECT is(pg_temp.kept('teacher'), '1:resolved:teacher 2:reopened:teacher 3:resolved:teacher', 'and the refused one leaves nothing');
SELECT matches(pg_temp.act('ana', 'reply_comment', 'student', $$, 'Ostavljam zbog citata.'$$), '^[0-9a-f-]{36}$', 'Ana replies');
SELECT is(pg_temp.kept('student'), '-', 'open and answered are one');
SELECT is(pg_temp.act('ana', 'resolve_own_thread', 'student', ', false'), 'ok', 'Ana resolves with her explanation');
SELECT is(pg_temp.act('vesna', 'confirm_comment_thread', 'student'), 'ok', 'Vesna confirms');
SELECT is(pg_temp.kept('student'), '1:resolved:student', 'the student''s is hers; a confirmation is no change');
SELECT is(pg_temp.act('ana', 'resolve_own_thread', 'sent-back', ', true'), 'ok', 'Ana resolves another with a changed text');
SELECT is(pg_temp.act('vesna', 'send_back_comment_thread', 'sent-back', $$, 'Još nedostaje izvor.'$$) ~ '^ZD', false, 'Vesna sends it back');
SELECT is(pg_temp.kept('sent-back'), '1:resolved:student 2:reopened:teacher', 'sending back opens it again');

-- 3. A thread of drafts alone: nothing is recorded, so its draft can still be deleted.
SELECT pg_temp.draft('draft');
SELECT is(pg_temp.act('vesna', 'resolve_thread', 'draft'), 'ok', 'Vesna resolves a thread no one has seen');
SELECT is(pg_temp.kept('draft'), '-', 'which is not recorded');
SAVEPOINT unpublished;
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.discard_comment_draft(%L::uuid)::text',
  (SELECT id FROM collaboration.comment WHERE thread_id = pg_temp.v('draft')::uuid))), '', 'the draft is deleted');
SELECT is_empty($$ SELECT 1 FROM collaboration.comment_thread WHERE id = pg_temp.v('draft')::uuid $$, 'with its thread');
ROLLBACK TO SAVEPOINT unpublished;

-- 4. Places. Revision r was saved at 10:00 plus r times ten minutes. Times are given to the rows directly.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h(chr(100 + r)), timestamptz '2026-12-01 10:00+00' + r * interval '10 minutes'
  FROM generate_series(1, 6) r;
UPDATE evidence.document SET current_revision = 6, current_content_hash = pg_temp.h(chr(106)) WHERE id = 'doc-a';
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.act('vesna', 'resolve_thread', 'deleted'), 'ok', 'fixture: Vesna resolves the fourth');
SET LOCAL session_replication_role = replica;
UPDATE collaboration.comment_thread t SET revision = n.revision, created_at = timestamptz '2026-12-01 09:00+00' + n.k * interval '1 second'
  FROM (VALUES (1, 'teacher', 2), (2, 'student', NULL), (3, 'sent-back', 5), (4, 'deleted', NULL)) AS n (k, name, revision)
 WHERE t.id = pg_temp.v(n.name)::uuid;
UPDATE collaboration.comment_thread_state_change s SET changed_at = ('2026-12-01 ' || n.at || '+00')::timestamptz
  FROM (VALUES ('teacher', 1, '09:50:01'), ('teacher', 2, '10:31:12'), ('teacher', 3, '10:34:59'),
               ('student', 1, '10:40:00'), ('sent-back', 1, '10:41:07'), ('sent-back', 2, '23:00:00'), ('deleted', 1, '10:20:00')) AS n (name, position, at)
 WHERE s.thread_id = pg_temp.v(n.name)::uuid AND s.position = n.position;
UPDATE collaboration.comment SET deleted_at = now(), body = NULL WHERE thread_id = pg_temp.v('deleted')::uuid;
-- Threads from before the migration: one still resolved, one opened again since.
INSERT INTO ref VALUES ('old', '00000000-0000-4000-8000-000000059101'), ('old-opened', '00000000-0000-4000-8000-000000059102');
INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, created_by, created_at, state)
SELECT pg_temp.v(n.name)::uuid, t.institution_id, t.document_id, t.assignment_id, t.owner_id, t.created_by,
       timestamptz '2026-12-01 09:01+00' + n.k * interval '1 second', 'resolved'
  FROM collaboration.comment_thread t, (VALUES (1, 'old'), (2, 'old-opened')) AS n (k, name) WHERE t.id = pg_temp.v('teacher')::uuid;
INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body, created_at, published_at)
SELECT t.id, t.institution_id, 1, t.created_by, 'teacher', 'Stariji izmišljeni komentar.', t.created_at, t.created_at
  FROM collaboration.comment_thread t WHERE t.id IN (pg_temp.v('old')::uuid, pg_temp.v('old-opened')::uuid);
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.act('vesna', 'reopen_thread', 'old-opened'), 'ok', 'an old thread is opened again');
SET LOCAL session_replication_role = replica;
UPDATE collaboration.comment_thread_state_change SET changed_at = timestamptz '2026-12-01 10:52+00' WHERE thread_id = pg_temp.v('old-opened')::uuid;
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE answer AS SELECT concat_ws(' ',
  'teacher:resolved:teacher:09.50.00:2', 'teacher:reopened:teacher:10.30.00:3', 'teacher:resolved:teacher:10.30.00:3',
  'student:resolved:student:10.40.00:4', 'sent-back:resolved:student:10.40.00:5', 'sent-back:reopened:teacher:23.00.00:6',
  'old:resolved:?:?:?', 'old-opened:resolved:?:?:?', 'old-opened:reopened:teacher:10.50.00:5') AS v;
SELECT is(pg_temp.shown(who), v, format('%s: each change by its window at its revision; an old one without a time; no draft and no deleted comment', who))
  FROM answer, unnest(ARRAY['ana', 'vesna']) AS who;
SELECT is(pg_temp.ask('ana', $$ SELECT count(DISTINCT kind) || ' ' || count(*) FROM app.read_replay_moments('doc-a') $$),
  (SELECT '1 ' || count(*) FROM collaboration.comment c JOIN collaboration.comment_thread t ON t.id = c.thread_id
    WHERE t.document_id = 'doc-a' AND c.published_at IS NOT NULL AND c.deleted_at IS NULL), 'the answer of read_replay_moments is as before');

-- 5. Who reads. Everyone else gets one answer, that of an unknown work.
SELECT is(pg_temp.shown(who), 'ZD403: forbidden', format('%s reads nothing', who)) FROM unnest(ARRAY['marko', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS who;
SELECT is(pg_temp.shown('ana', d), 'ZD403: forbidden', format('%s: another institution or unknown', d)) FROM unnest(ARRAY['doc-b', 'unknown', '']) AS d;
SELECT matches(pg_temp.shown('anon'), '^ZD401:', 'without a session it asks for one');
SELECT is((SELECT string_agg(DISTINCT e.surface || ' ' || (e.reader_id = pg_temp.id('vesna')), ',') FROM audit.access_log e WHERE e.document_id = 'doc-a'),
  'replay true', 'only the teacher''s read is logged, as the replay');
SAVEPOINT former;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.shown('vesna'), 'ZD403: forbidden', 'a former teacher of the course reads nothing');
ROLLBACK TO SAVEPOINT former;
SAVEPOINT hidden;
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.set_anonymous_grading({z1}, true)::text $$), 'true', 'fixture: the names on Z1 are hidden');
SELECT ok(a.v LIKE '[{%' AND a.v !~ 'doc-a' AND a.v !~ pg_temp.id('ana')::text AND a.v !~ pg_temp.id('vesna')::text,
  'the answer names no work and no person') FROM (SELECT pg_temp.ask('vesna',
    $$ SELECT jsonb_agg(to_jsonb(s))::text FROM app.read_replay_comment_states('doc-a') s $$)) AS a (v);
ROLLBACK TO SAVEPOINT hidden;

-- 6. The rows stay as they were written and no one else writes them.
SELECT throws_ok(q, '42501', NULL, q || ' as the web role') FROM unnest(ARRAY[
  'SET LOCAL ROLE ductus_app; SELECT 1 FROM collaboration.comment_thread_state_change',
  'SET LOCAL ROLE ductus_app; DELETE FROM collaboration.comment_thread_state_change']) AS q;
SELECT throws_ok(q, NULL, NULL, q || ' is refused even to the owner') FROM unnest(ARRAY[
  'SET LOCAL ROLE ductus_identity; UPDATE collaboration.comment_thread_state_change SET change = ''resolved''',
  'SET LOCAL ROLE ductus_identity; DELETE FROM collaboration.comment_thread_state_change',
  'SET LOCAL ROLE ductus_identity; TRUNCATE collaboration.comment_thread_state_change']) AS q;
SELECT is((SELECT count(*) FROM collaboration.comment_thread_state_change), 8::bigint, 'and they are all there');

SELECT * FROM finish();
ROLLBACK;
