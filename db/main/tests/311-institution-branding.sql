-- SRV-USTANOVA-ZNAK (Ductus#2063): the display mark of an institution
-- (institution.branding, migration 20261221380000). Everyone with a live
-- session of the institution reads its row; only a confirmed administrator of
-- that institution writes it through app.put_institution_branding, and the
-- operator through institution.operator_put_institution_branding, which no
-- application role may call. The table refuses bytes that are not PNG or WebP,
-- a logo over 256 KiB and a hash that is not the one of the bytes. Every
-- institution, person and image is invented (fixtures/institution.inc); the
-- images are signatures and filler, not pictures.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SET LOCAL TimeZone TO 'UTC';
SELECT plan(81);

-- Invented bytes: a PNG and a WebP signature with filler, an SVG text, a PNG
-- one byte over the limit.
CREATE TEMP TABLE img (name text PRIMARY KEY, bytes bytea NOT NULL);
INSERT INTO img VALUES
  ('png', '\x89504e470d0a1a0a0000000d494844520000000100000001'::bytea),
  ('png2', '\x89504e470d0a1a0a0000000d494844520000000200000002'::bytea),
  ('webp', '\x52494646100000005745425056503820040000000000ffff'::bytea),
  ('svg', convert_to('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'UTF8')),
  ('big', '\x89504e470d0a1a0a'::bytea || decode(repeat('00', 262137), 'hex'));
GRANT SELECT ON img TO PUBLIC;

-- The administrator's write as p_actor: the hex hash of the stored logo ('-'
-- without one), or the refusal.
CREATE FUNCTION pg_temp.put(p_actor text, p_label text, p_image text, p_type text,
                            p_url text DEFAULT 'https://primjer.invalid/znak.png',
                            p_note text DEFAULT 'Izmišljena napomena o dopuštenju.',
                            p_width integer DEFAULT 1, p_height integer DEFAULT 1)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(logo_sha256, '-') FROM app.put_institution_branding(
          %L, 'Izmišljeno sveučilište', 'Invented University',
          (SELECT bytes FROM pg_temp.img WHERE name = %L), %L, %s, %s, %L, %L) $q$,
    p_label, p_image, p_type, coalesce(p_width::text, 'NULL'), coalesce(p_height::text, 'NULL'),
    p_url, p_note))
$$;
-- What p_actor reads: "<label>/<type or ->/<bytes or ->", '' without a row, or the refusal.
CREATE FUNCTION pg_temp.read(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor,
    $q$ SELECT short_label || '/' || coalesce(logo_media_type, '-') || '/' || coalesce(logo_bytes::text, '-')
          FROM app.my_institution_branding() $q$), '')
$$;
-- The logo p_actor gets under p_hash: "<type>/<bytes>", '' without a row, or the refusal.
CREATE FUNCTION pg_temp.logo(p_actor text, p_hash text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    $q$ SELECT media_type || '/' || octet_length(logo) FROM app.my_institution_logo(%L) $q$, p_hash)), '')
$$;
CREATE FUNCTION pg_temp.hash(p_image text) RETURNS text
LANGUAGE sql AS $$ SELECT encode(sha256(bytes), 'hex') FROM img WHERE name = p_image $$;

-- 1. The functions: definers of the owner with an empty path; the reads are
--    STABLE; only the web process calls the three RPCs, and no application
--    role calls the private write or the operator's function.
SELECT ok(p.prosecdef AND pg_get_userbyid(p.proowner) = 'ductus_identity'
          AND p.proconfig = ARRAY['search_path=""'], p.oid::regprocedure::text || ' is a definer of the owner with an empty path')
  FROM pg_proc p
 WHERE p.oid IN ('app.my_institution_branding()'::regprocedure, 'app.my_institution_logo(text)'::regprocedure,
                 'app.put_institution_branding(text,text,text,bytea,text,integer,integer,text,text)'::regprocedure);
SELECT is((SELECT string_agg(provolatile::text, '' ORDER BY proname) FROM pg_proc
            WHERE oid IN ('app.my_institution_branding()'::regprocedure, 'app.my_institution_logo(text)'::regprocedure)),
          'ss', 'the two reads are STABLE');
SELECT is(
  (SELECT array_agg(DISTINCT r.rolname::text ORDER BY r.rolname::text) FROM pg_roles r
    CROSS JOIN unnest(ARRAY['app.my_institution_branding()', 'app.my_institution_logo(text)',
                            'app.put_institution_branding(text,text,text,bytea,text,integer,integer,text,text)']) f
    WHERE r.rolname LIKE 'ductus\_%' AND r.rolname NOT LIKE '%\_local' AND r.rolname <> 'ductus_identity'
      AND has_function_privilege(r.oid, f::regprocedure, 'EXECUTE')),
  ARRAY['ductus_app'], 'the three RPCs are executable by ductus_app alone');
SELECT is(
  (SELECT count(*)::integer FROM pg_roles r
    CROSS JOIN unnest(ARRAY[
      'institution.write_branding(uuid,uuid,text,text,text,text,bytea,text,integer,integer,text,text)',
      'institution.operator_put_institution_branding(uuid,text,text,text,text,bytea,text,integer,integer,text,text)']) f
    WHERE (r.rolname LIKE 'ductus\_%' AND r.rolname NOT LIKE '%\_local' AND r.rolname <> 'ductus_identity'
           AND has_function_privilege(r.oid, f::regprocedure, 'EXECUTE'))),
  0, 'no application role executes the private write or the operator''s function');
SELECT ok(NOT has_function_privilege('public', 'institution.operator_put_institution_branding(uuid,text,text,text,text,bytea,text,integer,integer,text,text)', 'EXECUTE'),
          'PUBLIC does not execute the operator''s function');
SELECT is(pg_get_userbyid(c.relowner)::text, 'ductus_identity', 'branding belongs to ductus_identity')
  FROM pg_class c WHERE c.oid = 'institution.branding'::regclass;

-- 2. Without a live session every RPC is ZD401, and the table shows nothing.
SELECT is(pg_temp.read(v.actor), 'ZD401: not authenticated', v.actor || ': no branding without a live session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) v (actor);
SELECT is(pg_temp.logo(v.actor, repeat('0', 64)), 'ZD401: not authenticated', v.actor || ': no logo without a live session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) v (actor);
SELECT is(pg_temp.put(v.actor, 'ERF', 'png', 'image/png'), 'ZD401: not authenticated', v.actor || ': no write without a live session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) v (actor);

-- 3. Before any write: no row, which WEB shows as the neutral mark.
SELECT is(pg_temp.read('ana'), '', 'ana: no branding before it is written');

-- 4. Only a confirmed administrator of the own institution writes.
SELECT is(pg_temp.put(v.actor, 'ERF', 'png', 'image/png'), 'ZD403: not allowed', v.actor || ': ' || v.what)
  FROM (VALUES ('vesna', 'a teacher may not write'), ('ana', 'a student may not write'),
               ('boris', 'a student in no course may not write'),
               ('nina', 'an unconfirmed teacher may not write'),
               ('petra', 'a teacher of the other institution may not write'),
               ('tomo', 'a student of the other institution may not write')) v (actor, what);
SELECT is(pg_temp.put('iva', 'ERF', 'png', 'image/png'), pg_temp.hash('png'),
          'iva: the administrator writes and gets the hash of the bytes');
SELECT is(pg_temp.put('lea', 'FPZ', 'webp', 'image/webp'), pg_temp.hash('webp'),
          'lea: the administrator of fak-b writes her own institution, as WebP');
SELECT is((SELECT updated_by FROM institution.branding WHERE institution_id = pg_temp.id('fak_a')),
          pg_temp.id('iva'), 'the row names the administrator who wrote it');

-- 5. Everyone of the institution reads its own row; never the other one.
SELECT is(pg_temp.read(v.actor), v.expected, v.actor || ': ' || v.what)
  FROM (VALUES ('iva', 'ERF/image/png/24', 'the administrator reads fak-a'),
               ('vesna', 'ERF/image/png/24', 'a teacher reads fak-a'),
               ('ana', 'ERF/image/png/24', 'a student reads fak-a'),
               ('boris', 'ERF/image/png/24', 'a student in no course reads fak-a'),
               ('nina', 'ERF/image/png/24', 'an unconfirmed teacher reads fak-a'),
               ('lea', 'FPZ/image/webp/24', 'the administrator of fak-b reads fak-b'),
               ('tomo', 'FPZ/image/webp/24', 'a student of fak-b reads fak-b, not fak-a')) v (actor, expected, what);
SELECT is(pg_temp.ask(v.actor, 'SELECT string_agg(short_label, '','') FROM institution.branding'), v.expected,
          v.actor || ': RLS shows only the own row of the table')
  FROM (VALUES ('ana', 'ERF'), ('tomo', 'FPZ'), ('petra', 'FPZ')) v (actor, expected);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.branding'), '0',
          'anon: RLS shows no row without a session');

-- 6. The bytes only under the current hash of the own institution.
SELECT is(pg_temp.logo('ana', pg_temp.hash('png')), 'image/png/24', 'ana: the logo of fak-a under its hash');
SELECT is(pg_temp.logo('tomo', pg_temp.hash('webp')), 'image/webp/24', 'tomo: the logo of fak-b under its hash');
SELECT is(pg_temp.logo('tomo', pg_temp.hash('png')), '', 'tomo: the hash of fak-a gives nothing in fak-b');
SELECT is(pg_temp.logo('ana', pg_temp.hash('png2')), '', 'ana: an unknown hash gives nothing');
SELECT is(pg_temp.logo('ana', upper(pg_temp.hash('png'))), '', 'ana: an uppercase hash is no hash');
SELECT is(pg_temp.logo('ana', 'x'), '', 'ana: a malformed hash gives nothing');

-- 7. The table refuses what is not a short label, a PNG or a WebP within the limits.
SELECT is(pg_temp.put('iva', v.label, v.image, v.type, v.url, v.note, v.width, v.height),
          'ZD422: invalid input', 'iva: ' || v.what)
  FROM (VALUES
    ('SEDAMZN', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'a label of seven characters'),
    ('', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'an empty label'),
    (' ERF', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'a label with a leading space'),
    (E'E​F', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'a label with a zero-width space'),
    ('ERF', 'svg', 'image/svg+xml', 'https://primjer.invalid/a', 'n', 1, 1, 'an SVG'),
    ('ERF', 'svg', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'SVG bytes named PNG'),
    ('ERF', 'webp', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'WebP bytes named PNG'),
    ('ERF', 'png', 'image/webp', 'https://primjer.invalid/a', 'n', 1, 1, 'PNG bytes named WebP'),
    ('ERF', 'png', 'image/jpeg', 'https://primjer.invalid/a', 'n', 1, 1, 'a JPEG type'),
    ('ERF', 'big', 'image/png', 'https://primjer.invalid/a', 'n', 1, 1, 'a logo one byte over 256 KiB'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 0, 1, 'a width of zero'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a', 'n', 1, 4097, 'a height over 4096'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a', 'n', NULL, 1, 'a logo without a width'),
    ('ERF', 'png', NULL, 'https://primjer.invalid/a', 'n', 1, 1, 'a logo without a type'),
    ('ERF', 'png', 'image/png', 'http://primjer.invalid/a', 'n', 1, 1, 'a source that is not https'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a b', 'n', 1, 1, 'a source with a space'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a', E'n\u0007', 1, 1, 'a note with a control character'),
    ('ERF', 'png', 'image/png', 'https://primjer.invalid/a', repeat('n', 501), 1, 1, 'a note over 500 characters')
  ) v (label, image, type, url, note, width, height, what);
SELECT is(pg_temp.read('ana'), 'ERF/image/png/24', 'ana: a refused write left the row as it was');

-- The largest logo the table takes, and removing the logo keeps the label.
UPDATE img SET bytes = substring(bytes FROM 1 FOR 262144) WHERE name = 'big';
SELECT is(pg_temp.put('iva', 'ERF', 'big', 'image/png'), pg_temp.hash('big'), 'iva: a logo of exactly 256 KiB is taken');
SELECT is(pg_temp.put('iva', 'ERF', 'none', NULL, NULL, NULL, NULL, NULL), '-', 'iva: a write without a logo removes it');
SELECT is(pg_temp.read('ana'), 'ERF/-/-', 'ana: the label stays, the logo is gone');
SELECT is(pg_temp.logo('ana', pg_temp.hash('big')), '', 'ana: the removed logo is no longer served');

-- 8. No application role writes the table directly.
SELECT is(pg_temp.ask(v.actor, v.sql), '42501: permission denied for table branding', v.actor || ': ' || v.what)
  FROM (VALUES
    ('iva', $q$ UPDATE institution.branding SET short_label = 'X' RETURNING 1 $q$, 'the administrator may not update directly'),
    ('iva', $q$ DELETE FROM institution.branding RETURNING 1 $q$, 'the administrator may not delete directly'),
    ('iva', $q$ INSERT INTO institution.branding (institution_id, short_label, updated_by)
                VALUES ({fak_a}, 'X', {iva}) RETURNING 1 $q$, 'the administrator may not insert directly'),
    ('ana', $q$ UPDATE institution.branding SET short_label = 'X' RETURNING 1 $q$, 'a student may not update directly')
  ) v (actor, sql, what);

-- 9. The operator's function, in the operator's own session (this test's role).
SELECT is((SELECT logo_sha256 FROM institution.operator_put_institution_branding(
             pg_temp.id('fak_b'), 'NALOG-IZMISLJEN-1', 'FPZ', 'Izmišljeno sveučilište', NULL,
             (SELECT bytes FROM img WHERE name = 'png2'), 'image/png', 2, 2, NULL, NULL)),
          pg_temp.hash('png2'), 'the operator writes the branding of fak-b');
SELECT ok((SELECT updated_by IS NULL AND operator_request_ref = 'NALOG-IZMISLJEN-1' FROM institution.branding
            WHERE institution_id = pg_temp.id('fak_b')), 'the operator''s row keeps the request, not an administrator');
SELECT is(pg_temp.read('tomo'), 'FPZ/image/png/24', 'tomo: reads what the operator wrote');
SELECT throws_ok($$ SELECT institution.operator_put_institution_branding(
                      '00000000-0000-4000-8000-00000000dead', 'NALOG-IZMISLJEN-2', 'X', NULL, NULL,
                      NULL, NULL, NULL, NULL, NULL, NULL) $$,
                 'ZD404', 'not found', 'the operator: an unknown institution is ZD404');
SELECT throws_ok($$ SELECT institution.operator_put_institution_branding(
                      '00000000-0000-4000-8000-00000000000b', NULL, 'X', NULL, NULL,
                      NULL, NULL, NULL, NULL, NULL, NULL) $$,
                 'ZD422', 'invalid input', 'the operator: a write without a request reference is ZD422');
SELECT throws_ok($$ SELECT institution.operator_put_institution_branding(
                      '00000000-0000-4000-8000-00000000000b', ' ', 'X', NULL, NULL,
                      NULL, NULL, NULL, NULL, NULL, NULL) $$,
                 'ZD422', 'invalid input', 'the operator: a blank request reference is ZD422');

-- 10. A direct write by the owner cannot store a hash that is not the one of the bytes.
SELECT throws_ok($$ UPDATE institution.branding SET logo_sha256 = sha256('\x00'::bytea)
                     WHERE institution_id = '00000000-0000-4000-8000-00000000000b' $$,
                 '23514', NULL, 'the table refuses a hash that is not the one of the logo');

SELECT * FROM finish();
ROLLBACK;
