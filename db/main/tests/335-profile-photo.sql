-- SRV-SLIKA: a person's own profile photo, for every role. Only the owner
-- reads, replaces and removes it, and the row policy is what guards it: the
-- owner role that runs the calls sees, changes and removes only the row of the
-- session's account. Personas of institution.inc; every person and every
-- image below is invented (a few bytes with a PNG or JPEG signature).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE TEMP TABLE img (name text PRIMARY KEY, hex text NOT NULL);
INSERT INTO img VALUES
  ('png', '89504e470d0a1a0a0000000d494844520000000100000001080600'),
  ('png2', '89504e470d0a1a0a0000000d494844520000000200000002080600'),
  ('jpeg', 'ffd8ffe000104a46494600010100000100010000ffd9');
GRANT SELECT ON img TO PUBLIC;
-- set_my_profile_photo with the named image, its type and size; one text answer.
CREATE FUNCTION pg_temp.put(p_actor text, p_img text, p_type text, p_w integer, p_h integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT media_type || '' '' || width || ''x'' || height || '' '' || bytes || '' '' || (sha256 = encode(sha256(decode(%L, ''hex'')), ''hex''))::text FROM identity.set_my_profile_photo(decode(%L, ''hex''), %L, %s, %s)',
    (SELECT hex FROM img WHERE name = p_img), (SELECT hex FROM img WHERE name = p_img), p_type, coalesce(p_w::text, 'NULL'), coalesce(p_h::text, 'NULL')))
$$;
CREATE FUNCTION pg_temp.hash(p_img text) RETURNS text
LANGUAGE sql AS $$ SELECT encode(sha256(decode((SELECT hex FROM img WHERE name = p_img), 'hex')), 'hex') $$;

-- 1. The table, the calls and the owner.
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END,
                     ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'identity.profile_photo'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'user_id uuid not null, institution_id uuid not null, photo bytea not null, media_type text not null, width integer not null, height integer not null, sha256 bytea not null, updated_at timestamp with time zone not null',
  'profile_photo holds the image, its type, size and hash and nothing else'
);
SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'identity.profile_photo'::regclass),
  'profile_photo has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','), ' | ')
   FROM pg_policy pol WHERE pol.polrelid = 'identity.profile_photo'::regclass),
  'profile_photo_session_owner * ductus_identity',
  'the only policy is the owner role''s, for every command'
);
SELECT is(
  (SELECT pg_get_expr(pol.polqual, pol.polrelid) || ' | ' || pg_get_expr(pol.polwithcheck, pol.polrelid)
   FROM pg_policy pol WHERE pol.polrelid = 'identity.profile_photo'::regclass),
  '((user_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))'
  || ' | '
  || '((user_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))',
  'the policy reads and writes only the session''s account and institution'
);
SELECT is(
  (SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') '
          || p.provolatile::text || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ',')
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('public', p.oid, 'EXECUTE') THEN ' public' ELSE '' END, ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'identity'::regnamespace AND p.proname ~ 'profile_photo'),
  'delete_my_profile_photo() v definer search_path="" app'
  || ' | my_profile_photo() s definer search_path="" app'
  || ' | my_profile_photo_bytes(p_sha256 text) s definer search_path="" app'
  || ' | set_my_profile_photo(p_photo bytea, p_media_type text, p_width integer, p_height integer) v definer search_path="" app',
  'four calls for ductus_app, none with an argument for a user or an institution, and PUBLIC calls none'
);
SELECT is(
  (SELECT string_agg(t.tgname, ',') FROM pg_trigger t WHERE t.tgrelid = 'identity.profile_photo'::regclass AND NOT t.tgisinternal),
  NULL,
  'no trigger on profile_photo'
);

-- 2. The access matrix of the new table: role by operation, without a session.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM identity.profile_photo'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO identity.profile_photo (user_id, institution_id, photo, media_type, width, height, sha256) VALUES ({ana}, {fak_a}, ''\x89504e470d0a1a0a00000000000000'', ''image/png'', 1, 1, sha256(''\x89504e470d0a1a0a00000000000000'')) RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE identity.profile_photo SET width = 2 RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM identity.profile_photo RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'anon', o.op), r.expect[o.n], format('%s: %s on profile_photo', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  -- The owner role itself, without a session: the policy leaves it nothing.
  ('ductus_identity', ARRAY['rows=0', 'policy refuses', 'rows=0', 'rows=0'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT ok(NOT has_function_privilege(r.role, f.fn, 'EXECUTE'), format('%s does not call %s', r.role, f.fn))
FROM unnest(ARRAY['ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger']) AS r (role)
CROSS JOIN unnest(ARRAY['identity.my_profile_photo()', 'identity.my_profile_photo_bytes(text)',
                        'identity.set_my_profile_photo(bytea, text, integer, integer)',
                        'identity.delete_my_profile_photo()']) AS f (fn);

-- 3. Every role, each person their own: Ana (student), Vesna (teacher),
-- Iva (administrator), Nina (unconfirmed role) in fak-a; Tomo in fak-b.
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.my_profile_photo()'), '0', 'no photo yet: no row');
SELECT is(pg_temp.put('ana', 'png', 'image/png', 1, 1), 'image/png 1x1 27 true', 'Ana, a student, sets a PNG; the hash is of the bytes');
SELECT is(pg_temp.put('vesna', 'jpeg', 'image/jpeg', 1, 1), 'image/jpeg 1x1 22 true', 'Vesna, a teacher, sets a JPEG');
SELECT is(pg_temp.put('iva', 'png2', 'image/png', 2, 2), 'image/png 2x2 27 true', 'Iva, an administrator, sets hers');
SELECT is(pg_temp.put('nina', 'png', 'image/png', 1, 1), 'image/png 1x1 27 true', 'Nina, without a confirmed role, sets hers');
SELECT is(pg_temp.put('tomo', 'jpeg', 'image/jpeg', 1, 1), 'image/jpeg 1x1 22 true', 'Tomo, another institution, sets his');
SELECT is(pg_temp.ask('ana', 'SELECT media_type || '' '' || sha256 FROM identity.my_profile_photo()'),
  'image/png ' || pg_temp.hash('png'), 'Ana reads her own, without the bytes');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM identity.my_profile_photo()'), '0',
  'Dora, same institution and course, reads no photo of Ana');
SELECT is(pg_temp.ask('ana', format('SELECT encode(photo, ''hex'') FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('png'))),
  (SELECT hex FROM img WHERE name = 'png'), 'Ana reads her bytes under the current hash');
SELECT is(pg_temp.ask('dora', format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('png'))),
  '0', 'Dora gets no bytes under Ana''s hash');
SELECT is(pg_temp.ask('petra', format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('jpeg'))),
  '0', 'Petra gets no bytes under the hash of Tomo, of her own course');
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('jpeg'))),
  '0', 'Ana gets nothing under another hash');
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', upper(pg_temp.hash('png')))),
  '0', 'an upper-case hash is no hash');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.my_profile_photo_bytes(NULL)'), '0', 'nor is NULL');
SELECT is(pg_temp.put('ana', 'jpeg', 'image/jpeg', 1, 1), 'image/jpeg 1x1 22 true', 'Ana replaces her PNG with a JPEG');
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('png'))),
  '0', 'the old hash gives nothing any more');
SELECT is(
  (SELECT string_agg(p.name || ' ' || (u.institution_id = p.institution_id)::text || ' ' || u.media_type,
                     ' | ' ORDER BY p.name)
     FROM identity.profile_photo u JOIN person p ON p.id = u.user_id),
  'ana true image/jpeg | iva true image/png | nina true image/png | tomo true image/jpeg | vesna true image/jpeg',
  'one row per person, with the session''s institution; a write replaces the row'
);

-- 4. The policy is the guard: Dora, under the owner role itself, on Ana's row.
SELECT is(pg_temp.ask_as('ductus_identity', 'dora', 'SELECT ''rows='' || count(*) FROM identity.profile_photo'), 'rows=0',
  'the owner role with Dora''s session sees no row of another');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', 'SELECT ''rows='' || count(*) FROM identity.profile_photo'), 'rows=1',
  'the owner role with Ana''s session sees only Ana''s row');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (UPDATE identity.profile_photo SET width = 7 WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora changes no row of Ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (DELETE FROM identity.profile_photo WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora deletes no row of Ana');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.profile_photo (user_id, institution_id, photo, media_type, width, height, sha256) VALUES ({boris}, {fak_a}, ''\x89504e470d0a1a0a00000000000000'', ''image/png'', 1, 1, sha256(''\x89504e470d0a1a0a00000000000000'')) RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row for another person');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.profile_photo (user_id, institution_id, photo, media_type, width, height, sha256) VALUES ({dora}, {fak_b}, ''\x89504e470d0a1a0a00000000000000'', ''image/png'', 1, 1, sha256(''\x89504e470d0a1a0a00000000000000'')) RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row under another institution');
SELECT alike(pg_temp.ask_as('ductus_identity', 'tomo',
  'WITH x AS (UPDATE identity.profile_photo SET user_id = {ana}, institution_id = {fak_a} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Tomo moves no row of his to another person');

-- 5. Outside the shape: ZD422, nothing written or changed.
SELECT is(pg_temp.ask('ana', format('SELECT 1 FROM identity.set_my_profile_photo(%s, %L, %s, %s)', v.photo, v.type, v.w, v.h)),
  'ZD422: invalid input', format('ZD422: %s', v.what))
FROM (VALUES
  ('no bytes', 'NULL', 'image/png', '1', '1'),
  ('no type', $$decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')$$, NULL, '1', '1'),
  ('SVG', $$convert_to('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'UTF8')$$, 'image/svg+xml', '1', '1'),
  ('WebP', $$decode('524946461a000000574542505650384c0d0000002f0000000000000000', 'hex')$$, 'image/webp', '1', '1'),
  ('GIF', $$decode('474946383961010001000000002c00000000', 'hex')$$, 'image/gif', '1', '1'),
  ('PNG type, JPEG bytes', $$decode('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')$$, 'image/png', '1', '1'),
  ('JPEG type, PNG bytes', $$decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')$$, 'image/jpeg', '1', '1'),
  ('HTML as PNG', $$convert_to('<html><script>alert(1)</script></html>', 'UTF8')$$, 'image/png', '1', '1'),
  ('fewer than 16 bytes', $$decode('89504e470d0a1a0a00', 'hex')$$, 'image/png', '1', '1'),
  ('more than 2 MiB', $$decode('89504e470d0a1a0a', 'hex') || decode(repeat('00', 2097145), 'hex')$$, 'image/png', '1', '1'),
  ('width 0', $$decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')$$, 'image/png', '0', '1'),
  ('height 4097', $$decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')$$, 'image/png', '1', '4097'),
  ('no width', $$decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')$$, 'image/png', 'NULL', '1')
) AS v (what, photo, type, w, h);
SELECT is(pg_temp.ask('dora', format('SELECT bytes::text FROM identity.set_my_profile_photo(%s, %L, 4096, 4096)',
  $$decode('89504e470d0a1a0a', 'hex') || decode(repeat('00', 2097144), 'hex')$$, 'image/png')),
  '2097152', 'exactly 2 MiB and 4096 pixels a side pass');
SELECT is(pg_temp.ask('ana', 'SELECT media_type FROM identity.my_profile_photo()'), 'image/jpeg',
  'no refused call changed Ana''s photo');
SELECT alike(pg_temp.ask_as('ductus_identity', 'ana',
  format('WITH x AS (UPDATE identity.profile_photo SET sha256 = decode(%L, ''hex'') RETURNING 1) SELECT ''rows='' || count(*) FROM x', pg_temp.hash('png'))),
  '23514: new row for relation "profile_photo" violates check constraint%', 'a stored hash is always the one of the bytes');

-- 6. Removing: the owner only, twice is no error.
SELECT is(pg_temp.ask('dora', 'SELECT identity.delete_my_profile_photo()::text'), 'true', 'Dora removes her photo');
SELECT is(pg_temp.ask('dora', 'SELECT identity.delete_my_profile_photo()::text'), 'false', 'removing again is false, not an error');
SELECT is(pg_temp.ask('boris', 'SELECT identity.delete_my_profile_photo()::text'), 'false', 'Boris, who has none, removes nothing');
SELECT is(pg_temp.ask('ana', 'SELECT identity.delete_my_profile_photo()::text'), 'true', 'Ana removes hers');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.my_profile_photo()'), '0', 'and Ana has none');
SELECT is(
  (SELECT string_agg(p.name, ' | ' ORDER BY p.name) FROM identity.profile_photo u JOIN person p ON p.id = u.user_id),
  'iva | nina | tomo | vesna',
  'removing took only the caller''s own photo'
);

-- 7. No live session: ZD401 on every call, nothing written or removed.
SELECT is(pg_temp.ask(t.name, f.sql), 'ZD401: not authenticated', format('ZD401 for %s: %s', t.name, f.sql))
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) AS t (name)
CROSS JOIN unnest(ARRAY[
  'SELECT count(*)::text FROM identity.my_profile_photo()',
  format('SELECT count(*)::text FROM identity.my_profile_photo_bytes(%L)', pg_temp.hash('jpeg')),
  $$SELECT bytes::text FROM identity.set_my_profile_photo(decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex'), 'image/png', 1, 1)$$,
  'SELECT identity.delete_my_profile_photo()::text']) AS f (sql);
SELECT is((SELECT count(*)::text FROM identity.profile_photo), '4', 'no call without a session wrote or removed a row');

-- 8. The application role has no privilege on the table; it reaches it only
-- through the four functions.
SELECT ok(NOT has_table_privilege('ductus_app', 'identity.profile_photo', 'SELECT, INSERT, UPDATE, DELETE'),
  'ductus_app has no privilege on identity.profile_photo');

SELECT * FROM finish();
ROLLBACK;
