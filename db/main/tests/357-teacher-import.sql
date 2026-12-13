-- NF-A-UVOZ-NASTAVNIKA-SRV (Ductus#2071): the administrator imports the institution's teachers in
-- two steps, institution.preview_teacher_import and institution.confirm_teacher_import, and reads
-- an import with institution.teacher_import. Only an administrator of the caller's own
-- institution; another institution's import is missing; the preview imports nobody; the
-- confirmation imports exactly the preview's new rows, once; a candidate binds to the account
-- that signs in with its identifier in the same institution; the confirmation is in the admin log.
-- Every person, identifier and name below is invented (fixtures/institution.inc: identifiers are
-- <name>@fak-<x>.example).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(49);

CREATE FUNCTION pg_temp.row(p_identifier text, p_given text, p_family text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('identifier', p_identifier, 'givenName', p_given, 'familyName', p_family)
$$;
CREATE FUNCTION pg_temp.preview(p_actor text, p_rows jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.preview_teacher_import(%L::jsonb)::text', p_rows::text))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_import text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.confirm_teacher_import(%L)::text', p_import))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_import text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.teacher_import(%L)::text', p_import))
$$;
CREATE FUNCTION pg_temp.imports() RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM institution.teacher_import $$;

-- Known names: Marko's matches his row, Vesna's does not.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Izmišljeni'),
       (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljena');

CREATE TEMP TABLE input AS
SELECT jsonb_build_array(
  pg_temp.row('novi.nastavnik@fak-a.example', 'Novi', 'Nastavnik'),
  pg_temp.row('marko@fak-a.example', ' marko ', 'IZMIŠLJENI'),
  pg_temp.row('vesna@fak-a.example', 'Vera', 'Izmišljena'),
  pg_temp.row('tomo@fak-b.example', 'Tomo', 'Izmišljeni')
) AS rows;
GRANT SELECT ON input TO PUBLIC;

-- 1. Only an administrator of the institution.
SELECT is(pg_temp.preview(v.actor, (SELECT rows FROM input)), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'expired', 'ZD401: not authenticated', 'with an expired session is refused'),
  (3, 'vesna', 'ZD403: forbidden', 'a teacher is refused'),
  (4, 'nina', 'ZD403: forbidden', 'an unconfirmed teacher is refused'),
  (5, 'ana', 'ZD403: forbidden', 'a student is refused'),
  (6, 'boris', 'ZD403: forbidden', 'a user without a role is refused')
) AS v (n, actor, answer, what)
ORDER BY v.n;
SELECT is(pg_temp.imports(), 0::bigint, 'the refused calls kept no import');

-- 2. Input.
SELECT is(pg_temp.preview('iva', v.rows::jsonb), 'ZD422: invalid input', 'Iva: ' || v.what)
FROM (VALUES
  (1, '{}', 'rows that are no array'),
  (2, '[{"identifier": "x@fak-a.example", "givenName": "X"}]', 'a row without a family name'),
  (3, '[{"identifier": "x@FAK-A.example", "givenName": "X", "familyName": "Y"}]', 'a domain not in lower case'),
  (4, '[{"identifier": "x@fak-a.example", "givenName": "X", "familyName": "Y"}, {"identifier": "X@fak-a.example", "givenName": "X", "familyName": "Y"}]', 'the same identifier twice'),
  (5, '[{"identifier": "12345678901", "givenName": "X", "familyName": "Y"}]', 'a number in place of the identifier (no OIB)')
) AS v (n, rows, what)
ORDER BY v.n;
SELECT is(
  pg_temp.ask('iva', format('SELECT institution.preview_teacher_import((SELECT jsonb_agg(jsonb_build_object(%L, %L || g || %L, %L, %L, %L, %L)) FROM generate_series(1, 1001) g))::text',
                            'identifier', 'n', '@fak-a.example', 'givenName', 'A', 'familyName', 'B')),
  'ZD422: invalid input', 'more than 1000 rows are refused');
SELECT is(pg_temp.imports(), 0::bigint, 'the refused input kept no import');

-- 3. The preview: one status per row, nobody imported.
CREATE TEMP TABLE first AS
SELECT (pg_temp.preview('iva', (SELECT rows FROM input))::jsonb ->> 'import_id') AS id;
SELECT is(pg_temp.read('iva', (SELECT id FROM first))::jsonb -> 'candidates', '[]'::jsonb, 'before the confirmation the import has no candidates');
SELECT is((SELECT count(*) FROM institution.teacher_candidate), 0::bigint, 'the preview imported nobody');
SELECT is((SELECT array_agg(e.identifier ORDER BY e.identifier) FROM institution.teacher_import_entry e),
          ARRAY['marko@fak-a.example', 'novi.nastavnik@fak-a.example', 'tomo@fak-b.example'],
          'the preview keeps only its new rows; the name mismatch is not kept');
SELECT is(pg_temp.preview('iva', (SELECT rows FROM input))::jsonb -> 'statuses',
          '["new", "new", "name_mismatch", "new"]'::jsonb,
          'statuses: no account, the same name in another case, another name, another institution''s account');
SELECT is((SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
            WHERE a.attrelid = 'institution.teacher_candidate'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
          ARRAY['family_name', 'given_name', 'identifier', 'import_id', 'imported_at', 'institution_id'],
          'a candidate is the AAI identifier and a name: no OIB, no e-mail column');

-- 4. The confirmation.
SELECT is(pg_temp.confirm(v.actor, (SELECT id FROM first)), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'vesna', 'ZD403: forbidden', 'a teacher is refused'),
  (3, 'lea', 'ZD404: not found', 'the administrator of fak-b does not find an import of fak-a')
) AS v (n, actor, answer, what)
ORDER BY v.n;
SELECT is(pg_temp.confirm('iva', '00000000-0000-4000-8000-00000000dead'), 'ZD404: not found', 'an unknown import');
SELECT is(pg_temp.confirm('iva', (SELECT id FROM first))::jsonb,
          '{"imported": 3, "already_imported": 0, "already_confirmed": false}'::jsonb,
          'Iva confirms: the three new rows become candidates');
SELECT is(pg_temp.confirm('iva', (SELECT id FROM first))::jsonb,
          '{"imported": 3, "already_imported": 0, "already_confirmed": true}'::jsonb,
          'confirmed again it answers its first result');
SELECT is((SELECT count(*) FROM institution.teacher_candidate WHERE institution_id = pg_temp.id('fak_a')),
          3::bigint, 'nobody imported twice');
SELECT is((SELECT confirmed_by FROM institution.teacher_import WHERE id = (SELECT id FROM first)::uuid),
          pg_temp.id('iva'), 'the confirmation keeps who confirmed');

-- 5. Duplicates against the candidates, and a race of two imports.
SELECT is(pg_temp.preview('iva', jsonb_build_array(pg_temp.row('Novi.Nastavnik@fak-a.example', 'Novi', 'Nastavnik')))::jsonb -> 'statuses',
          '["already_imported"]'::jsonb, 'a candidate already (identifier in another case) is recognised');
CREATE TEMP TABLE race AS
SELECT (pg_temp.preview('iva', jsonb_build_array(pg_temp.row('treci@fak-a.example', 'Treći', 'Nastavnik')))::jsonb ->> 'import_id') AS a,
       (pg_temp.preview('iva', jsonb_build_array(pg_temp.row('treci@fak-a.example', 'Treći', 'Nastavnik')))::jsonb ->> 'import_id') AS b;
SELECT is(pg_temp.confirm('iva', (SELECT a FROM race))::jsonb ->> 'imported', '1', 'the first of two imports of one person imports it');
SELECT is(pg_temp.confirm('iva', (SELECT b FROM race))::jsonb,
          '{"imported": 0, "already_imported": 1, "already_confirmed": false}'::jsonb,
          'the second counts it as already imported');
SELECT is(pg_temp.preview('lea', jsonb_build_array(pg_temp.row('novi.nastavnik@fak-a.example', 'Novi', 'Nastavnik')))::jsonb -> 'statuses',
          '["new"]'::jsonb, 'another institution''s candidate is no duplicate for fak-b');

-- 6. The read and the binding.
SELECT is(pg_temp.read(v.actor, (SELECT id FROM first)), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'marko', 'ZD403: forbidden', 'a teacher is refused'),
  (3, 'lea', 'ZD404: not found', 'the administrator of fak-b does not find an import of fak-a')
) AS v (n, actor, answer, what)
ORDER BY v.n;
SELECT is(pg_temp.read('iva', '00000000-0000-4000-8000-00000000dead'), 'ZD404: not found', 'an unknown import is not found');
SELECT is(pg_temp.read('iva', (SELECT id FROM first))::jsonb -> 'candidates',
          jsonb_build_array(
            jsonb_build_object('identifier', 'tomo@fak-b.example', 'given_name', 'Tomo', 'family_name', 'Izmišljeni', 'person_id', NULL),
            jsonb_build_object('identifier', 'marko@fak-a.example', 'given_name', ' marko ', 'family_name', 'IZMIŠLJENI', 'person_id', pg_temp.id('marko')),
            jsonb_build_object('identifier', 'novi.nastavnik@fak-a.example', 'given_name', 'Novi', 'family_name', 'Nastavnik', 'person_id', NULL)),
          'by family name (hr collation; lower case first): Marko is bound; Tomo''s account is fak-b''s and binds to nothing; the new teacher has not signed in');
SELECT is((SELECT concat_ws(' ', r ->> 'row_count', r ->> 'imported', r ->> 'already_imported', r ->> 'confirmed_at' IS NOT NULL)
             FROM (SELECT pg_temp.read('iva', (SELECT id FROM first))::jsonb AS r) x),
          '4 3 0 t', 'the read gives the counts and the confirmation');
-- The first sign-in creates the account with the candidate's identifier.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
VALUES ('00000000-0000-4000-8000-0000000001aa', pg_temp.id('fak_a'), 'https://issuer.test', 'sub-novi', 'Novi.Nastavnik@fak-a.example');
SELECT is((SELECT c ->> 'person_id' FROM jsonb_array_elements(pg_temp.read('iva', (SELECT id FROM first))::jsonb -> 'candidates') c
            WHERE c ->> 'identifier' = 'novi.nastavnik@fak-a.example'),
          '00000000-0000-4000-8000-0000000001aa', 'after the first sign-in the candidate is bound to the account');
-- A second account of the institution whose identifier differs only in case: no binding, one row.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
VALUES ('00000000-0000-4000-8000-0000000001ab', pg_temp.id('fak_a'), 'https://issuer.test', 'sub-novi-2', 'novi.nastavnik@fak-a.example');
SELECT is((SELECT jsonb_agg(c ->> 'person_id') FROM jsonb_array_elements(pg_temp.read('iva', (SELECT id FROM first))::jsonb -> 'candidates') c
            WHERE c ->> 'identifier' = 'novi.nastavnik@fak-a.example'),
          '[null]'::jsonb, 'two accounts that differ only in case bind none, and the candidate stays one row');
SELECT is(jsonb_array_length(pg_temp.read('iva', (SELECT id FROM first))::jsonb -> 'candidates'), 3,
          'the read still has exactly the imported candidates');
DELETE FROM identity.user_account WHERE id = '00000000-0000-4000-8000-0000000001ab';
SELECT is((SELECT count(*) FROM institution.institution_role r WHERE r.user_id = '00000000-0000-4000-8000-0000000001aa'),
          0::bigint, 'a bound candidate holds no role: the administrator still confirms it');

-- 7. Expiry.
INSERT INTO institution.teacher_import (id, institution_id, created_by, created_at, expires_at, row_count, new_count)
VALUES ('00000000-0000-4000-8000-0000000002aa', pg_temp.id('fak_a'), pg_temp.id('iva'),
        now() - interval '2 hours', now() - interval '1 hour', 0, 0);
SELECT is(pg_temp.confirm('iva', '00000000-0000-4000-8000-0000000002aa'), 'ZD410: expired', 'a preview past its expiry is refused');

-- 8. The admin log.
SELECT is(pg_temp.ask('iva', format('SELECT string_agg(concat_ws(%L, actor_role, subject_role, enrolled_count, already_enrolled_count, skipped_count, course_id IS NULL, actor_name IS NULL), %L ORDER BY enrolled_count DESC) FROM app.admin_action_log() WHERE action = %L', ' ', ';', 'teacher_import_confirmed')),
          'institution_admin teacher 3 0 0 t t;institution_admin teacher 1 0 0 t t;institution_admin teacher 0 1 0 t t',
          'every confirmation is one entry of fak-a''s log; a preview and a repeated confirmation are none');
SELECT is(pg_temp.ask('lea', format('SELECT count(*) FROM app.admin_action_log() WHERE action = %L', 'teacher_import_confirmed')),
          '0', 'fak-b''s log has none of fak-a''s imports');

-- 9. Only through the functions; nothing changes afterwards.
SELECT is(pg_temp.ask('iva', v.sql), v.answer, 'ductus_app: ' || v.what)
FROM (VALUES
  (1, 'SELECT count(*) FROM institution.teacher_candidate', '42501: permission denied for table teacher_candidate', 'reads no candidate'),
  (2, 'SELECT count(*) FROM institution.teacher_import', '42501: permission denied for table teacher_import', 'reads no import'),
  (3, 'SELECT count(*) FROM institution.teacher_import_entry', '42501: permission denied for table teacher_import_entry', 'reads no entry')
) AS v (n, sql, answer, what)
ORDER BY v.n;
SELECT throws_ok($$ UPDATE institution.teacher_candidate SET given_name = 'Drugi' $$, 'ZD409', 'teacher import is fixed',
                 'a candidate never changes');
SELECT throws_ok($$ DELETE FROM institution.teacher_import WHERE id = (SELECT id FROM first)::uuid $$, 'ZD409',
                 'teacher import is fixed', 'an import is never deleted');

SELECT * FROM finish();
ROLLBACK;
