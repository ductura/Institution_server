-- GLASOVNI-KOMENTAR-SRV (Ductus#2074, N-04; D-240): a teacher's spoken comment
-- on a paragraph (20261226250000). The access matrix: a teacher of the
-- assignment records; the teachers of the assignment and the student who owns
-- the work read; another student, a stranger, an administrator, a teacher of
-- another course, a teacher no longer in the course and another institution
-- never do. Only the author deletes. Bad audio is refused, nothing touches
-- the document or the access log, and the recordings go with the document.
-- Every person, document and sound below is invented; the documents are those
-- of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.schema_print(p_schema text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  t text;
  part text;
  acc text := '';
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = p_schema::regnamespace AND relkind IN ('r', 'p') ORDER BY relname LOOP
    EXECUTE format('SELECT string_agg(row_to_json(x)::text, ''|'' ORDER BY row_to_json(x)::text) FROM %I.%I x', p_schema, t) INTO part;
    acc := acc || t || ':' || coalesce(part, '') || ';';
  END LOOP;
  RETURN md5(acc);
END
$$;
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

-- Invented sounds: a container signature and padding, never real speech.
CREATE FUNCTION pg_temp.rec(p_sig text, p_extra integer DEFAULT 0) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'decode(' || quote_literal(p_sig || repeat('ab', 16 + p_extra)) || ', ''hex'')' $$;
CREATE FUNCTION pg_temp.anchor() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT quote_literal('{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}') || '::jsonb' $$;
CREATE FUNCTION pg_temp.create_sql(p_doc text, p_audio text, p_type text, p_ms integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('SELECT voice_comment_id FROM collaboration.create_voice_comment(%L, %s, %s, %L, %s)', p_doc, pg_temp.anchor(), p_audio, p_type, p_ms) $$;

-- 1. Catalogue.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname = 'voice_comment' AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('voice_comment') $$, 'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT tablename::text, policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'voice_comment' $$,
  $$ VALUES ('voice_comment', 'voice_comment_owner', '{ductus_identity}', 'ALL') $$, 'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.voice_comment', p) $$,
  'no runtime role reads or writes a recording directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_voice_comment(text,jsonb,bytea,text,integer)'::regprocedure,
        'collaboration.list_voice_comments(text)'::regprocedure, 'collaboration.voice_comment_audio(text,uuid)'::regprocedure,
        'collaboration.delete_voice_comment(uuid)'::regprocedure, 'collaboration.delete_voice_comments(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the five functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_voice_comment(text,jsonb,bytea,text,integer)', 'collaboration.list_voice_comments(text)',
        'collaboration.voice_comment_audio(text,uuid)', 'collaboration.delete_voice_comment(uuid)',
        'collaboration.delete_voice_comments(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_voice_comment(text,jsonb,bytea,text,integer)'),
            ('ductus_app collaboration.list_voice_comments(text)'),
            ('ductus_app collaboration.voice_comment_audio(text,uuid)'),
            ('ductus_app collaboration.delete_voice_comment(uuid)'),
            ('ductus_retention collaboration.delete_voice_comments(text,uuid)') $$,
  'the web role records, reads and deletes its own, the retention role alone deletes a document''s recordings');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.create_voice_comment(text,jsonb,bytea,text,integer)'::regprocedure),
  'p_document_id text, p_anchor jsonb, p_audio bytea, p_media_type text, p_duration_ms integer',
  'a recording takes no author, role, owner, institution or time: they come from the session and the document');

-- 2. Recording: only a teacher of the assignment.
INSERT INTO ref SELECT 'v1', pg_temp.ask('vesna', pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 45000));
SELECT matches((SELECT val FROM ref WHERE name = 'v1'), '^[0-9a-f-]{36}$', 'Vesna, the teacher of K1, records on Ana''s work');
INSERT INTO ref SELECT 'v2', pg_temp.ask('marko', pg_temp.create_sql('doc-a', pg_temp.rec('4f676753'), 'audio/ogg', 120000));
SELECT matches((SELECT val FROM ref WHERE name = 'v2'), '^[0-9a-f-]{36}$', 'a second teacher records too, up to two minutes');
SELECT matches(pg_temp.ask('vesna', pg_temp.create_sql('doc-a', 'decode(''00000000' || repeat('66', 12) || ''', ''hex'')', 'audio/mp4', 1000)), '^ZD422',
  'audio/mp4 without the ftyp signature is refused');
SELECT matches(pg_temp.ask('vesna', pg_temp.create_sql('doc-a', 'decode(''00000018' || '66747970' || repeat('66', 12) || ''', ''hex'')', 'audio/mp4', 1000)), '^[0-9a-f-]{36}$',
  'audio/mp4 with the ftyp signature is kept');
SELECT is(pg_temp.ask(a.name, pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), 'ZD403: forbidden',
  a.name || ' cannot record on Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', pg_temp.create_sql('doc-nema', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), 'ZD403: forbidden',
  'a missing work reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), '^ZD401',
  'recording with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', b.sql), 'ZD422: invalid input', 'a recording ' || b.why || ' is refused')
FROM (VALUES
  (pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 120001), 'over two minutes'),
  (pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 0), 'of no length'),
  (pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/wav', 1000), 'of a type that is not allowed'),
  (pg_temp.create_sql('doc-a', pg_temp.rec('ffffffff'), 'audio/webm', 1000), 'with the wrong signature'),
  (pg_temp.create_sql('doc-a', 'decode(''1a45dfa3'', ''hex'')', 'audio/webm', 1000), 'of only a few bytes'),
  (pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3', 2100000), 'audio/webm', 1000), 'over 2 MiB'),
  (pg_temp.create_sql('doc-a', 'NULL::bytea', 'audio/webm', 1000), 'without audio'),
  (format('SELECT voice_comment_id FROM collaboration.create_voice_comment(%L, %L::jsonb, %s, %L, 1000)', 'doc-a', '{"nodeId":"x"}', pg_temp.rec('1a45dfa3'), 'audio/webm'), 'with a bad anchor')
) AS b (sql, why);
SELECT is((SELECT count(*) FROM collaboration.voice_comment WHERE document_id = 'doc-a'), 3::bigint,
  'the refused recordings wrote no row: the three above are all there is');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, media_type, duration_ms, sha256
      FROM collaboration.voice_comment WHERE id = pg_temp.id('v1') $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'audio/webm'::text, 45000,
      sha256(decode('1a45dfa3' || repeat('ab', 16), 'hex'))),
  'the recording takes its scope from the document, its author from the session and its hash from the bytes');

-- 3. Reading: the student who owns the work and the teachers of its assignment.
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(media_type || ':' || duration_ms || ':' || bytes || ':' || is_own, ' / ' ORDER BY created_window, media_type) FROM collaboration.list_voice_comments('doc-a') $$),
  CASE a.name WHEN 'vesna' THEN 'audio/mp4:1000:20:true / audio/ogg:120000:20:false / audio/webm:45000:20:true'
              WHEN 'marko' THEN 'audio/mp4:1000:20:false / audio/ogg:120000:20:true / audio/webm:45000:20:false'
              ELSE 'audio/mp4:1000:20:false / audio/ogg:120000:20:false / audio/webm:45000:20:false' END,
  a.name || ' lists the same three recordings, without the audio, marking its own')
FROM (VALUES ('ana'), ('vesna'), ('marko')) AS a (name);
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_voice_comments('doc-a') $$), 'ZD403: forbidden',
  a.name || ' lists nothing on Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_voice_comments('doc-a') $$), '^ZD401', 'listing needs a session');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_voice_comments('doc-nema') $$), 'ZD403: forbidden', 'a missing work reads as a forbidden one');
SELECT is(pg_temp.ask(a.name, $$ SELECT encode(audio, 'hex') FROM collaboration.voice_comment_audio('doc-a', {v1}::uuid) $$),
  '1a45dfa3' || repeat('ab', 16), a.name || ' hears the recording')
FROM (VALUES ('ana'), ('vesna'), ('marko')) AS a (name);
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.voice_comment_audio('doc-a', {v1}::uuid) $$), 'ZD403: forbidden',
  a.name || ' hears nothing of Ana''s work')
FROM (VALUES ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.voice_comment_audio('doc-b', {v1}::uuid) $$), 'ZD403: forbidden',
  'a recording named under a work that is not Ana''s is the one refusal');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*) FROM collaboration.voice_comment_audio('doc-b', {v1}::uuid) $$), '0',
  'a recording of another work is no row under Tomo''s own work');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.voice_comment_audio('doc-a', gen_random_uuid()) $$), '0',
  'a guessed id is no row');

-- 4. Deleting: only the teacher who recorded it.
SELECT is(pg_temp.ask(a.name, $$ SELECT collaboration.delete_voice_comment({v1}::uuid) $$), 'ZD403: forbidden',
  a.name || ' cannot delete Vesna''s recording')
FROM (VALUES ('ana'), ('marko'), ('dora'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.delete_voice_comment({v1}::uuid) $$), 'true', 'Vesna deletes her recording');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.delete_voice_comment({v1}::uuid) $$), 'ZD403: forbidden', 'a second delete is the one refusal');
SELECT is((SELECT count(*) FROM collaboration.voice_comment WHERE id = pg_temp.id('v1')), 0::bigint, 'the recording is gone');

-- 5. Bound: 200 recordings of one work.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.voice_comment (institution_id, document_id, assignment_id, owner_id, author_id, anchor, audio, media_type, duration_ms, sha256)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
       '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}',
       decode('1a45dfa3' || repeat('ab', 16), 'hex'), 'audio/webm', 1000, sha256(decode('1a45dfa3' || repeat('ab', 16), 'hex'))
FROM generate_series(1, 199 - (SELECT count(*) FROM collaboration.voice_comment WHERE document_id = 'doc-a')) g;
RESET ROLE;
SELECT matches(pg_temp.ask('vesna', pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), '^[0-9a-f-]{36}$', 'the 200th recording of a work is kept');
SELECT is(pg_temp.ask('vesna', pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), 'ZD422: invalid input', 'the 201st is refused');

-- 6. Nothing written in the evidence schema or the access log.
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before), 'no recording wrote anything in the evidence schema');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before), 'recording and hearing leave no row in the access log');

-- 7. A teacher who leaves the course loses it at once; it stays for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_voice_comments('doc-a') $$), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, lists nothing');
SELECT is(pg_temp.ask('vesna', pg_temp.create_sql('doc-a', pg_temp.rec('1a45dfa3'), 'audio/webm', 1000)), 'ZD403: forbidden', 'nor records');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) > 0 FROM collaboration.list_voice_comments('doc-a') $$), 'true', 'a teacher who stays still lists them');

-- 8. The recordings go with the document, only through the retention role.
SELECT matches(pg_temp.ask('ana', $$ SELECT collaboration.delete_voice_comments('doc-a', {fak_a}::uuid) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_voice_comments('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT ok((SELECT count(*) FROM collaboration.voice_comment WHERE document_id = 'doc-a') > 0, 'a delete with another institution leaves the recordings alone');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_voice_comments('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.voice_comment WHERE document_id = 'doc-a'), 0::bigint, 'after the retention delete no recording of the document is left');

-- 9. The retention sweep: recordings of a work that is gone are found, counted and removed,
-- unless a legal hold lies on the student or the assignment of the recording.
CREATE FUNCTION pg_temp.put_gone(p_document text, p_assignment text, p_owner text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO collaboration.voice_comment (institution_id, document_id, assignment_id, owner_id, author_id, anchor, audio, media_type, duration_ms, sha256)
  VALUES (pg_temp.id('fak_a'), p_document, pg_temp.id(p_assignment), pg_temp.id(p_owner), pg_temp.id('vesna'),
          '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}',
          decode('1a45dfa3' || repeat('ab', 16), 'hex'), 'audio/webm', 1000, sha256(decode('1a45dfa3' || repeat('ab', 16), 'hex')));
  RESET ROLE;
END
$f$;
SELECT pg_temp.put_gone('doc-gone', 'z1', 'ana');
SELECT pg_temp.put_gone('doc-held-student', 'z1', 'dora');
SELECT pg_temp.put_gone('doc-held-assignment', 'z2', 'nina');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 2/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'assignment', pg_temp.id('z2')::text, 'Predmet 3/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '1',
  'the sweep counts and removes the recording of the free gone work only');
SELECT is((SELECT string_agg(document_id, ',' ORDER BY document_id) FROM collaboration.voice_comment),
  'doc-held-assignment,doc-held-student',
  'recordings under a hold on their student or their assignment stay');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '2',
  'with the holds released the two recordings go and are counted');
SELECT is((SELECT count(*) FROM collaboration.voice_comment), 0::bigint, 'and nothing of them is left');

SELECT * FROM finish();
ROLLBACK;
