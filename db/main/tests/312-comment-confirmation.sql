-- SRV-ED-KOM-POTVRDA (ED-CIJELI, D47; Ductus#2063): closing a must comment in
-- two steps (20261221500000). The teacher of the work confirms a resolved must
-- thread or sends it back to the student with an optional note; every change
-- of state clears a confirmation; list_comments says whether a thread is
-- confirmed. Personas of institution.inc and evidence-acceptance.inc, all
-- invented: Ana writes doc-a in Vesna's course K1, Dora is another student of
-- K1, Marko teaches K2, Tomo writes doc-b in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}');

-- A step as one line: empty on success, or the error.
CREATE FUNCTION pg_temp.confirm(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT collaboration.confirm_comment_thread(%L::uuid)::text', p_thread)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.send_back(p_actor text, p_thread text, p_note text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT collaboration.send_back_comment_thread(%L::uuid, %L)::text', p_thread, p_note)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.thread(p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', t.state, (t.confirmed_at IS NOT NULL)::text, coalesce((t.confirmed_by = pg_temp.id('vesna'))::text, '-'),
    (SELECT count(*) FROM collaboration.comment c WHERE c.thread_id = t.id))
  FROM collaboration.comment_thread t WHERE t.id = p_thread::uuid
$$;
CREATE FUNCTION pg_temp.listed(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(DISTINCT confirmed::text, ',') FROM collaboration.list_comments('doc-a') WHERE thread_id = %L::uuid $q$, p_thread))
$$;

-- 1. Catalogue: two definer RPCs for the web role, the internal helper for no one.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.confirm_comment_thread(uuid)'::regprocedure,
        'collaboration.send_back_comment_thread(uuid,text)'::regprocedure, 'collaboration.list_comments(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'confirm, send back and list are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r,
       unnest(ARRAY['collaboration.confirm_comment_thread(uuid)', 'collaboration.send_back_comment_thread(uuid,text)',
         'collaboration.confirmation_thread(uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.confirm_comment_thread(uuid)'), ('ductus_app:collaboration.send_back_comment_thread(uuid,text)') $$,
  'only the web role executes the two steps; the helper is executable by no runtime role');
SELECT ok(NOT has_function_privilege('public', 'collaboration.confirmation_thread(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'collaboration.confirm_comment_thread(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'collaboration.send_back_comment_thread(uuid,text)', 'EXECUTE'),
  'public executes none of them');
SELECT ok(NOT has_table_privilege('ductus_app', 'collaboration.comment_thread', 'SELECT,INSERT,UPDATE,DELETE'),
  'the web role still reaches no thread directly: a confirmation goes through the functions');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(coalesce((SELECT string_agg(row_to_json(d)::text, '|' ORDER BY d.id) FROM evidence.document d), '')
    || coalesce((SELECT string_agg(row_to_json(r)::text, '|' ORDER BY r.document_id, r.revision) FROM evidence.document_revision r), ''))
$$;
INSERT INTO ref SELECT 'ev-before', pg_temp.evidence_print();

-- 2. Vesna's published must thread, a sugg thread and a must draft.
INSERT INTO ref SELECT 'must', pg_temp.ask('vesna',
  format($$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Ovdje nedostaje izvor.', %L::jsonb, 'must') $$, (SELECT val FROM ref WHERE name = 'anchor')));
INSERT INTO ref SELECT 'sugg', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Možda kraći naslov.', NULL, 'sugg') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-a') $$), '2', 'Vesna publishes both');
INSERT INTO ref SELECT 'draft', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Još neobjavljeno.', NULL, 'must') $$);
INSERT INTO ref SELECT 'plain', pg_temp.ask('ana', $$ SELECT collaboration.create_general_comment('doc-a', 'Moje pitanje.') $$);

SELECT is(pg_temp.listed('ana', (SELECT val FROM ref WHERE name = 'must')), 'false', 'a new thread lists as not confirmed');
SELECT throws_ok(format($$ UPDATE collaboration.comment_thread SET confirmed_at = now(), confirmed_by = %L WHERE id = %L $$,
    pg_temp.id('vesna'), (SELECT val FROM ref WHERE name = 'must')),
  '23514', NULL, 'a confirmation on a thread that is not resolved breaks the check');
SELECT throws_ok(format($$ UPDATE collaboration.comment_thread SET state = 'resolved', confirmed_at = now() WHERE id = %L $$,
    (SELECT val FROM ref WHERE name = 'must')),
  '23514', NULL, 'a confirmation without its teacher breaks the check');

-- 3. Not resolved yet: nothing to confirm or send back.
SELECT is(pg_temp.confirm('vesna', (SELECT val FROM ref WHERE name = 'must')), 'ZD409: conflict', 'an open must thread cannot be confirmed');
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), NULL), 'ZD409: conflict', 'nor sent back');

-- 4. Resolved: the wrong people.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', val)), NULL, 'Vesna resolves the must thread')
  FROM ref WHERE name = 'must';
SELECT is(pg_temp.confirm('ana', (SELECT val FROM ref WHERE name = 'must')), 'ZD403: forbidden', 'the student who owns the work cannot confirm');
SELECT is(pg_temp.send_back('ana', (SELECT val FROM ref WHERE name = 'must'), 'Ne.'), 'ZD403: forbidden', 'nor send back');
SELECT is(pg_temp.confirm(a.name, (SELECT val FROM ref WHERE name = 'must')), 'ZD404: not found',
  a.name || ' reads Ana''s thread as missing')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.send_back(a.name, (SELECT val FROM ref WHERE name = 'must'), NULL), 'ZD404: not found',
  a.name || ' cannot send Ana''s thread back')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT is(pg_temp.confirm('vesna', gen_random_uuid()::text), 'ZD404: not found', 'a thread that is not there is missing');
SELECT is(pg_temp.confirm('ana', (SELECT val FROM ref WHERE name = 'draft')), 'ZD404: not found',
  'a draft thread is missing for the student, not forbidden');
SELECT matches(pg_temp.confirm('anon', (SELECT val FROM ref WHERE name = 'must')), '^ZD401', 'a step needs a session');
SELECT is(pg_temp.thread((SELECT val FROM ref WHERE name = 'must')), 'resolved|false|-|1', 'and none of it changed the thread');

-- 5. Not a must thread of a teacher, or not published: nothing to confirm.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', val)), NULL, 'Vesna resolves the ' || name || ' thread')
  FROM ref WHERE name IN ('sugg', 'draft', 'plain');
SELECT is(pg_temp.confirm('vesna', (SELECT val FROM ref WHERE name = n)), 'ZD409: conflict', 'a resolved ' || n || ' thread needs no confirmation')
  FROM unnest(ARRAY['sugg', 'draft', 'plain']) AS n;
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'sugg'), 'Ipak ne.'), 'ZD409: conflict', 'nor is it sent back');

-- 6. The note rule, before the state.
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), '   '), 'ZD422: invalid input', 'a blank note is refused');
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), repeat('x', 2001)), 'ZD422: invalid input', 'a note over 2000 is refused');
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'sugg'), '   '), 'ZD422: invalid input', 'the note is checked before the state');

-- 7. Confirm: once; the student reads it.
SELECT is(pg_temp.confirm('vesna', (SELECT val FROM ref WHERE name = 'must')), 'ok', 'Vesna confirms the resolution');
SELECT is(pg_temp.thread((SELECT val FROM ref WHERE name = 'must')), 'resolved|true|true|1', 'the thread is confirmed by her');
SELECT is(pg_temp.listed('ana', (SELECT val FROM ref WHERE name = 'must')), 'true', 'Ana reads it as confirmed');
SELECT is(pg_temp.listed('vesna', (SELECT val FROM ref WHERE name = 'must')), 'true', 'and so does Vesna');
SELECT is(pg_temp.confirm('vesna', (SELECT val FROM ref WHERE name = 'must')), 'ZD409: conflict', 'a second confirmation is a conflict');
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), NULL), 'ZD409: conflict', 'a confirmed thread is not sent back; reopen is the way');

-- 8. Reopen clears the confirmation; resolving again waits for a new one.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reopen_thread(%L::uuid)::text', val)), NULL, 'Vesna reopens it')
  FROM ref WHERE name = 'must';
SELECT is(pg_temp.thread((SELECT val FROM ref WHERE name = 'must')), 'open|false|-|1', 'reopening clears the confirmation');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', val)), NULL, 'and resolves it again')
  FROM ref WHERE name = 'must';
SELECT is(pg_temp.listed('ana', (SELECT val FROM ref WHERE name = 'must')), 'false', 'a new resolution is not confirmed');

-- 9. Send back with a note: open again, the note is Vesna's published reply.
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), 'Izvor još nije naveden.'), 'ok', 'Vesna sends it back with a note');
SELECT is(pg_temp.thread((SELECT val FROM ref WHERE name = 'must')), 'open|false|-|2', 'the thread is open with one more comment');
SELECT is(pg_temp.ask('ana', format($q$ SELECT concat_ws('|', author_role, body, state, is_own::text) FROM collaboration.list_comments('doc-a')
    WHERE thread_id = %L::uuid AND comment_position = 2 $q$, val)), 'teacher|Izvor još nije naveden.|open|false',
  'Ana reads the note as Vesna''s reply, and it is her turn')
  FROM ref WHERE name = 'must';
SELECT is(pg_temp.ask('ana', format('SELECT collaboration.reply_comment(%L::uuid, %L) IS NOT NULL', val, 'Dodala sam izvor.')), 'true',
  'Ana can answer again')
  FROM ref WHERE name = 'must';

-- 10. Send back without a note: open, no new comment.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', val)), NULL, 'Vesna resolves it again')
  FROM ref WHERE name = 'must';
SELECT is(pg_temp.send_back('vesna', (SELECT val FROM ref WHERE name = 'must'), NULL), 'ok', 'and sends it back without a note');
SELECT is(pg_temp.thread((SELECT val FROM ref WHERE name = 'must')), 'open|false|-|3', 'open, and no comment was added');

-- 11. Nothing of it enters the evidence of the work (a comment is its own record, D-266).
SELECT is(pg_temp.evidence_print(), (SELECT val FROM ref WHERE name = 'ev-before'),
  'confirming and sending back write no document, revision or hash');

SELECT * FROM finish();
ROLLBACK;
