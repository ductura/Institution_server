-- IDE-R1 (20270102050000): the student's sealed notes at the holes of a work, on every device of the
-- student. Personas of institution.inc, evidence-acceptance.inc and mentorship.inc, all invented: Ana
-- writes doc-a in Vesna's course K1 and zm1 under her mentor Marko; Dora is another student of K1, Tomo
-- is of the other institution. The bytes are invented patterns, not real ciphertext.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege, three RPCs of the web role.
SELECT ok((SELECT relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity
             FROM pg_class WHERE oid = 'collaboration.work_sealed_hole_note'::regclass),
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text || ' ' || roles::text || ' ' || cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'work_sealed_hole_note' $$,
  $$ VALUES ('work_sealed_hole_note_owner {ductus_identity} ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.work_sealed_hole_note', p) $$,
  'no runtime role reads or writes the table directly');
SELECT bag_eq(
  $$ SELECT r || ' ' || p.proname FROM pg_proc p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE p.pronamespace = 'collaboration'::regnamespace AND p.proname LIKE '%sealed_hole_note%'
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  $$ VALUES ('ductus_app list_work_sealed_hole_notes'), ('ductus_app put_work_sealed_hole_note'),
            ('ductus_app delete_work_sealed_hole_note') $$,
  'the web role alone calls the three RPCs');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace AND p.proname LIKE '%sealed_hole_note%'
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT bag_eq(
  $$ SELECT column_name::text || ' ' || data_type::text FROM information_schema.columns
      WHERE table_schema = 'collaboration' AND table_name = 'work_sealed_hole_note' $$,
  $$ VALUES ('institution_id uuid'), ('document_id text'), ('note_id uuid'), ('owner_id uuid'), ('note_key_id uuid'),
            ('note_iv bytea'), ('note_ct bytea'), ('updated_at timestamp with time zone') $$,
  'the row keeps ids, an iv and a ciphertext; the work id is the only text');

CREATE FUNCTION pg_temp.bytes(p_seed integer, p_length integer) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
  SELECT decode(coalesce(string_agg(lpad(to_hex((i * 7 + p_seed) % 256), 2, '0'), '' ORDER BY i), ''), 'hex')
    FROM generate_series(1, p_length) AS i
$$;
CREATE FUNCTION pg_temp.put_key(p_actor text, p_key uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT version FROM collaboration.put_self_note_key(%L::uuid, NULL, 600000, %L, %L, %L, %L, %L, %L)', p_key,
    pg_temp.bytes(1, 16), pg_temp.bytes(2, 12), pg_temp.bytes(3, 48), pg_temp.bytes(4, 16), pg_temp.bytes(5, 12), pg_temp.bytes(6, 48)))
$$;
-- The n-th invented note id.
CREATE FUNCTION pg_temp.nid(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-9000-' || lpad(p_n::text, 12, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.seal(p_actor text, p_doc text, p_note uuid, p_key uuid, p_seed integer,
  p_iv integer DEFAULT 12, p_ct integer DEFAULT 4112) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT (note_id = %L::uuid) || '|' || (note_iv = %L::bytea) || '|' || (note_ct = %L::bytea) || '|' || (note_key_id = %L::uuid)
          FROM collaboration.put_work_sealed_hole_note(%L, %L::uuid, %L::uuid, %L, %L) $q$,
    p_note, pg_temp.bytes(p_seed, p_iv), pg_temp.bytes(p_seed + 1, p_ct), p_key,
    p_doc, p_note, p_key, pg_temp.bytes(p_seed, p_iv), pg_temp.bytes(p_seed + 1, p_ct)))
$$;
-- The notes a person reads: the last digits of each id and the seed its bytes match.
CREATE FUNCTION pg_temp.notes(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(right(n.note_id::text, 3) || ':' || coalesce(s.seed::text, '?'), ' ' ORDER BY n.ord), '-')
          FROM collaboration.list_work_sealed_hole_notes(%L) WITH ORDINALITY AS n (note_id, key_id, iv, ct, at, ord)
          LEFT JOIN pg_temp.seeds s ON s.iv = n.iv AND s.ct = n.ct $q$, p_doc))
$$;
CREATE TEMP TABLE seeds AS
  SELECT s AS seed, pg_temp.bytes(s, 12) AS iv, pg_temp.bytes(s + 1, 4112) AS ct FROM generate_series(10, 100, 10) AS s;
GRANT SELECT ON seeds TO PUBLIC;
CREATE FUNCTION pg_temp.remove(p_actor text, p_doc text, p_note uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.delete_work_sealed_hole_note(%L, %L::uuid)::text', p_doc, p_note))
$$;
INSERT INTO ref VALUES ('key_a', '00000000-0000-4000-8000-0000000006a1'), ('key_d', '00000000-0000-4000-8000-0000000006d1'),
                       ('key_t', '00000000-0000-4000-8000-0000000006b1');

-- 2. The owner writes and reads; another device of the owner asks with the same account.
SELECT is(pg_temp.notes('ana', 'doc-a'), '-', 'Ana keeps no note at a hole yet');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 10), 'ZD409: conflict', 'without a key no note is kept');
SELECT is(pg_temp.put_key('ana', pg_temp.id('key_a')), '1', 'Ana sets her note key');
SELECT is(pg_temp.put_key('dora', pg_temp.id('key_d')), '1', 'Dora sets hers');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(2), pg_temp.id('key_a'), 10), 'true|true|true|true', 'Ana seals a note; it comes back unchanged');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 20), 'true|true|true|true', 'and a second one');
SELECT is(pg_temp.notes('ana', 'doc-a'), '001:20 002:10', 'both are read back byte for byte, by id');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(2), pg_temp.id('key_a'), 30), 'true|true|true|true', 'the same id replaces the note');
SELECT is(pg_temp.notes('ana', 'doc-a'), '001:20 002:30', 'the last write is kept and no row is added');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(2), pg_temp.id('key_d'), 40), 'ZD409: conflict', 'a note under another person''s key is refused');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(2), pg_temp.id('key_a'), 40, b.iv, b.ct), 'ZD422: invalid input', 'a note ' || b.why || ' is refused')
  FROM (VALUES (11, 4112, 'with a short iv'), (13, 4112, 'with a long iv'), (12, 4111, 'with a short ciphertext'),
               (12, 4113, 'with a long ciphertext'), (12, 0, 'with no ciphertext')) AS b (iv, ct, why);
SELECT is(pg_temp.ask('ana', format($$ SELECT count(*) FROM collaboration.put_work_sealed_hole_note('doc-a', %s, %s, %s, %s) $$, b.note, b.key, b.iv, b.ct)),
  'ZD422: invalid input', 'a note without its ' || b.why || ' is refused')
  FROM (SELECT quote_literal(pg_temp.nid(2)) || '::uuid' AS n, quote_literal(pg_temp.id('key_a')) || '::uuid' AS k,
               quote_literal(pg_temp.bytes(1, 12)) || '::bytea' AS i, quote_literal(pg_temp.bytes(1, 4112)) || '::bytea' AS c) AS g
  CROSS JOIN LATERAL (VALUES ('NULL', g.k, g.i, g.c, 'id'), (g.n, 'NULL', g.i, g.c, 'key'), (g.n, g.k, 'NULL', g.c, 'iv'),
                             (g.n, g.k, g.i, 'NULL', 'ciphertext')) AS b (note, key, iv, ct, why);
SELECT is(pg_temp.notes('ana', 'doc-a'), '001:20 002:30', 'no refused write changed a note');

-- 3. Nobody else: another student, the teacher, the mentor, the administrator, another institution, no session.
SELECT unnest(ARRAY[
       is(pg_temp.notes(a, 'doc-a'), 'ZD403: forbidden', a || ' reads nothing of Ana''s notes'),
       is(pg_temp.seal(a, 'doc-a', pg_temp.nid(1), pg_temp.id('key_d'), 50), 'ZD403: forbidden', a || ' writes none'),
       is(pg_temp.remove(a, 'doc-a', pg_temp.nid(1)), 'ZD403: forbidden', a || ' deletes none')])
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('petra'), ('iva'), ('tomo')) AS t (a);
SELECT matches(pg_temp.notes('anon', 'doc-a'), '^ZD401', 'reading needs a session');
SELECT matches(pg_temp.seal('anon', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 50), '^ZD401', 'writing needs a session');
SELECT matches(pg_temp.remove('anon', 'doc-a', pg_temp.nid(1)), '^ZD401', 'deleting needs a session');
SELECT is(pg_temp.notes('ana', 'doc-nema'), 'ZD403: forbidden', 'an unknown work reads as another''s');
SELECT is(pg_temp.seal('ana', 'doc-nema', pg_temp.nid(1), pg_temp.id('key_a'), 50), 'ZD403: forbidden', 'and takes no note');

CREATE FUNCTION pg_temp.doc(p_owner text, p_assignment text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id(p_owner) AND p.assignment_id = pg_temp.id(p_assignment)
$$;
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 6),
  'opened', 'Ana opens her mentored work');
SELECT is(pg_temp.seal('ana', pg_temp.doc('ana', 'zm1'), pg_temp.nid(1), pg_temp.id('key_a'), 60), 'true|true|true|true',
  'the same id on another work is another note');
SELECT is(pg_temp.notes('ana', 'doc-a') || ' / ' || pg_temp.notes('ana', pg_temp.doc('ana', 'zm1')), '001:20 002:30 / 001:60', 'and the works keep their own');
SELECT is(pg_temp.notes('marko', pg_temp.doc('ana', 'zm1')), 'ZD403: forbidden', 'the mentor of the work reads nothing of it');
SELECT is(pg_temp.seal('marko', pg_temp.doc('ana', 'zm1'), pg_temp.nid(1), pg_temp.id('key_a'), 70), 'ZD403: forbidden', 'nor writes it');
SELECT is(pg_temp.remove('marko', pg_temp.doc('ana', 'zm1'), pg_temp.nid(1)), 'ZD403: forbidden', 'nor deletes it');

-- The database itself keeps a note only under its owner's key.
CREATE FUNCTION pg_temp.as_identity(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_state text := 'done';
BEGIN
  SET LOCAL ROLE ductus_identity;
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    v_state := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_state;
END
$$;
SELECT is(pg_temp.as_identity(format($$ UPDATE collaboration.work_sealed_hole_note SET note_key_id = %L WHERE document_id = 'doc-a' $$, pg_temp.id('key_d'))),
  '23503', 'a note under the key of another person breaks the foreign key');
SELECT is(pg_temp.as_identity($$ UPDATE collaboration.work_sealed_hole_note SET note_ct = '\x00' WHERE document_id = 'doc-a' $$),
  '23514', 'a ciphertext of another length is never kept');

-- 4. Deleting one.
SELECT is(pg_temp.remove('ana', 'doc-a', pg_temp.nid(2)), 'true', 'Ana deletes a note');
SELECT is(pg_temp.remove('ana', 'doc-a', pg_temp.nid(2)), 'false', 'a second delete finds none');
SELECT is(pg_temp.notes('ana', 'doc-a') || ' / ' || pg_temp.notes('ana', pg_temp.doc('ana', 'zm1')), '001:20 / 001:60', 'the others stay');

-- 5. At most a hundred notes of one work; replacing one of them still works.
SELECT is((SELECT count(*) FROM generate_series(2, 100) AS n
            WHERE pg_temp.seal('ana', 'doc-a', pg_temp.nid(n), pg_temp.id('key_a'), 70) = 'true|true|true|true'), 99::bigint,
  'the work takes a hundred notes');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(101), pg_temp.id('key_a'), 80), 'ZD422: invalid input', 'the hundred and first is refused');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(100), pg_temp.id('key_a'), 80), 'true|true|true|true', 'one of the hundred is still replaced');
SELECT is(pg_temp.seal('ana', pg_temp.doc('ana', 'zm1'), pg_temp.nid(2), pg_temp.id('key_a'), 80), 'true|true|true|true', 'the count is of one work');
SELECT is(pg_temp.remove('ana', 'doc-a', pg_temp.nid(50)), 'true', 'after one is deleted');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(101), pg_temp.id('key_a'), 80), 'true|true|true|true', 'a new one fits again');

-- 6. Starting over removes every note of the caller with the key, and nobody else's.
-- Dora acknowledged only version 1 of z1; the current version is 2.
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SELECT is(substr(pg_temp.ask('dora', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('z1'))), 1, 6),
  'opened', 'Dora opens her work in K1');
SELECT is(pg_temp.seal('dora', pg_temp.doc('dora', 'z1'), pg_temp.nid(1), pg_temp.id('key_d'), 90), 'true|true|true|true', 'Dora keeps a note of her own');
SELECT is(pg_temp.ask('ana', 'SELECT collaboration.delete_self_note_key()::text'), 'true', 'Ana starts over');
SELECT is(pg_temp.notes('ana', 'doc-a') || ' / ' || pg_temp.notes('ana', pg_temp.doc('ana', 'zm1')), '- / -', 'her notes went with the key');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 20), 'ZD409: conflict', 'the old key keeps nothing any more');
SELECT is(pg_temp.notes('dora', pg_temp.doc('dora', 'z1')), '001:90', 'Dora''s note stays');
SELECT is(pg_temp.put_key('ana', pg_temp.id('key_t')), '1', 'Ana sets a new key');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_t'), 20), 'true|true|true|true', 'and writes again');
SELECT is(pg_temp.ask('ana', format('SELECT collaboration.delete_self_note_key_checked(%L::uuid, 1)::text', pg_temp.id('key_t'))), 'true',
  'starting over under the named key');
SELECT is(pg_temp.notes('ana', 'doc-a'), '-', 'removes the notes too');
SELECT is(pg_temp.put_key('ana', pg_temp.id('key_a')), '1', 'Ana sets a key again');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 20), 'true|true|true|true', 'and a note on doc-a');
SELECT is(pg_temp.seal('ana', pg_temp.doc('ana', 'zm1'), pg_temp.nid(1), pg_temp.id('key_a'), 60), 'true|true|true|true', 'and on the mentored work');

-- 7. The notes go with the work: its deletion, and the purge of works that are gone.
SELECT is(pg_temp.as_identity(format('SELECT collaboration.delete_work_self_notes(%L, %L)', pg_temp.doc('ana', 'zm1'), pg_temp.id('fak_a'))), 'done',
  'the deletion of the mentored work');
SELECT is(pg_temp.notes('ana', 'doc-a') || ' / ' || pg_temp.notes('ana', pg_temp.doc('ana', 'zm1')), '001:20 / -', 'removes its notes and no other');
-- Written directly: no RPC writes on a work that does not exist.
INSERT INTO collaboration.work_sealed_hole_note (institution_id, document_id, note_id, owner_id, note_key_id, note_iv, note_ct)
SELECT pg_temp.id('fak_a'), 'doc-nestao', pg_temp.nid(n), pg_temp.id('ana'), pg_temp.id('key_a'), pg_temp.bytes(100, 12), pg_temp.bytes(101, 4112)
  FROM generate_series(1, 2) AS n;
SELECT is(pg_temp.notes('ana', 'doc-nestao'), '001:100 002:100', 'Ana still reads her notes of a work that is gone');
SELECT is(pg_temp.notes(a, 'doc-nestao'), 'ZD403: forbidden', a || ' reads nothing of it')
  FROM (VALUES ('vesna'), ('dora'), ('marko'), ('tomo')) AS t (a);
SELECT is(pg_temp.seal('ana', 'doc-nestao', pg_temp.nid(3), pg_temp.id('key_a'), 20), 'ZD403: forbidden', 'but writes none there');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', 'SELECT collaboration.purge_orphan_work_data()::text'), '2', 'the purge counts and removes both');
SELECT is((SELECT count(*) FROM collaboration.work_sealed_hole_note WHERE document_id = 'doc-nestao'), 0::bigint, 'nothing of the gone work is left');
SELECT is(pg_temp.notes('ana', 'doc-a') || ' / ' || pg_temp.notes('dora', pg_temp.doc('dora', 'z1')), '001:20 / 001:90', 'the notes of works that exist stay');

-- 8. A student who left the course reads and deletes the own notes, and no longer writes.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.notes('ana', 'doc-a'), '001:20', 'Ana, no longer a student of K1, reads her note');
SELECT is(pg_temp.seal('ana', 'doc-a', pg_temp.nid(1), pg_temp.id('key_a'), 30), 'ZD403: forbidden', 'she cannot write it any more');
SELECT is(pg_temp.remove('ana', 'doc-a', pg_temp.nid(1)), 'true', 'she deletes it');
SELECT is((SELECT count(*) FROM collaboration.work_sealed_hole_note WHERE document_id = 'doc-a'), 0::bigint, 'and no row is kept');

SELECT * FROM finish();
ROLLBACK;
