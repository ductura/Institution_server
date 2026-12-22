-- IDE-F1-SRV-USTANOVE-TABLICA (Ductus#2074 c.7807481355): the faculty
-- context (institution.faculty_context, migration 20261225480000). The scope
-- of a home institution maps to a university, a faculty and a Lekta profile,
-- with the version of the Lekta package, whether the profile is confirmed and
-- the version of the row. Everyone with a live session of the institution
-- reads its rows; only a confirmed administrator of that institution writes
-- them through app.put_faculty_context, and the operator through
-- institution.operator_put_faculty_context, which no application role may
-- call. Every institution, person, scope and name is invented
-- (fixtures/institution.inc); the scopes are under .invalid.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SET LOCAL TimeZone TO 'UTC';
SELECT plan(93);

-- The administrator's write as p_actor: the version of the row after it, or the refusal.
CREATE FUNCTION pg_temp.put(p_actor text, p_expected integer, p_scope text,
                            p_university text DEFAULT 'Izmišljeno sveučilište',
                            p_faculty text DEFAULT 'Izmišljeni fakultet',
                            p_profile text DEFAULT 'izmisljeni-zavrsni',
                            p_profile_version text DEFAULT '1.0.0',
                            p_confirmed boolean DEFAULT false)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.put_faculty_context(%s, %L, %L, %L, %L, %L, %s)::text $q$,
    coalesce(p_expected::text, 'NULL'), p_scope, p_university, p_faculty, p_profile, p_profile_version,
    coalesce(p_confirmed::text, 'NULL')))
$$;
-- What p_actor reads through RLS: "<scope>/<faculty>/<profile>@<package>/<confirmed>/v<version>"
-- of every row, ordered by scope and joined by ';', '' without a row, or the refusal.
CREATE FUNCTION pg_temp.read(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor,
    $q$ SELECT string_agg(home_scope || '/' || faculty_name || '/' || lekta_profile_id || '@'
                          || lekta_profile_version || '/' || profile_confirmed::text || '/v' || version,
                          ';' ORDER BY home_scope)
          FROM institution.faculty_context $q$), '')
$$;
-- The operator's write in the operator's own session (this test's role).
CREATE FUNCTION pg_temp.op(p_slug text, p_ref text, p_scope text, p_faculty text, p_confirmed boolean)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  RETURN institution.operator_put_faculty_context(
    p_slug, p_ref, p_scope, 'Izmišljeno sveučilište', p_faculty, 'izmisljeni-opci', '2.1.0', p_confirmed)::text;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ': ' || SQLERRM;
END
$$;

-- 1. The objects: the RPC is a definer of the owner with an empty path that
--    only the web process calls; the operator's function and the shared
--    write are invokers no application role and not PUBLIC may call; the
--    table belongs to the owner, under forced RLS.
SELECT ok(p.prosecdef AND pg_get_userbyid(p.proowner) = 'ductus_identity'
          AND p.proconfig = ARRAY['search_path=""'], 'app.put_faculty_context is a definer of the owner with an empty path')
  FROM pg_proc p WHERE p.oid = 'app.put_faculty_context(integer,text,text,text,text,text,boolean)'::regprocedure;
SELECT ok(NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'ductus_identity'
          AND p.proconfig = ARRAY['search_path=""'], p.oid::regprocedure::text || ' is an invoker of the owner with an empty path')
  FROM pg_proc p
 WHERE p.oid IN ('institution.operator_put_faculty_context(text,text,text,text,text,text,text,boolean)'::regprocedure,
                 'institution.write_faculty_context(uuid,integer,text,text,text,text,text,boolean,uuid,text)'::regprocedure);
SELECT is(
  (SELECT array_agg(r.rolname::text ORDER BY r.rolname::text) FROM pg_roles r
    WHERE r.rolname LIKE 'ductus\_%' AND r.rolname NOT LIKE '%\_local' AND r.rolname <> 'ductus_identity'
      AND has_function_privilege(r.oid, 'app.put_faculty_context(integer,text,text,text,text,text,boolean)', 'EXECUTE')),
  ARRAY['ductus_app'], 'the RPC is executable by ductus_app alone');
SELECT is(
  (SELECT count(*)::integer FROM pg_roles r
    CROSS JOIN unnest(ARRAY['institution.operator_put_faculty_context(text,text,text,text,text,text,text,boolean)',
                            'institution.write_faculty_context(uuid,integer,text,text,text,text,text,boolean,uuid,text)']) f
    WHERE r.rolname LIKE 'ductus\_%' AND r.rolname NOT LIKE '%\_local' AND r.rolname <> 'ductus_identity'
      AND has_function_privilege(r.oid, f::regprocedure, 'EXECUTE')),
  0, 'no application role executes the operator''s function or the shared write');
SELECT ok(NOT has_function_privilege('public', f::regprocedure, 'EXECUTE'), 'PUBLIC does not execute ' || f)
  FROM unnest(ARRAY['institution.operator_put_faculty_context(text,text,text,text,text,text,text,boolean)',
                    'institution.write_faculty_context(uuid,integer,text,text,text,text,text,boolean,uuid,text)',
                    'app.put_faculty_context(integer,text,text,text,text,text,boolean)']) f;
SELECT ok(pg_get_userbyid(c.relowner) = 'ductus_identity' AND c.relrowsecurity AND c.relforcerowsecurity,
          'faculty_context belongs to ductus_identity, under forced RLS')
  FROM pg_class c WHERE c.oid = 'institution.faculty_context'::regclass;

-- 2. Without a live session the RPC is ZD401, and the table shows nothing.
SELECT is(pg_temp.put(v.actor, 0, 'fsb.primjer.invalid'), 'ZD401: not authenticated', v.actor || ': no write without a live session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) v (actor);

-- 3. Before any write: no row, so an unknown scope stays unknown.
SELECT is(pg_temp.read('ana'), '', 'ana: no faculty context before it is written');

-- 4. Only a confirmed administrator of the own institution writes.
SELECT is(pg_temp.put(v.actor, 0, 'fsb.primjer.invalid'), 'ZD403: not allowed', v.actor || ': ' || v.what)
  FROM (VALUES ('vesna', 'a teacher may not write'), ('ana', 'a student may not write'),
               ('boris', 'a student in no course may not write'),
               ('nina', 'an unconfirmed teacher may not write'),
               ('petra', 'a teacher of the other institution may not write'),
               ('tomo', 'a student of the other institution may not write')) v (actor, what);
SELECT is(pg_temp.put('iva', 0, 'fsb.primjer.invalid'), '1', 'iva: the administrator adds a scope at version 1');
SELECT is((SELECT updated_by FROM institution.faculty_context
            WHERE institution_id = pg_temp.id('fak_a') AND home_scope = 'fsb.primjer.invalid'),
          pg_temp.id('iva'), 'the row names the administrator who wrote it');

-- 5. The version of the row: the same values keep it, a change raises it,
--    and a write at another version than the stored one is ZD409.
SELECT is(pg_temp.put('iva', 1, 'fsb.primjer.invalid'), '1', 'iva: the same values change nothing and keep version 1');
SELECT is(pg_temp.put('iva', 1, 'fsb.primjer.invalid', p_profile => 'izmisljeni-diplomski', p_confirmed => true),
          '2', 'iva: another profile, now confirmed, is version 2');
SELECT is(pg_temp.put('iva', 1, 'fsb.primjer.invalid', p_faculty => 'Drugi fakultet'),
          'ZD409: conflict', 'iva: a write at an older version is ZD409');
SELECT is(pg_temp.put('iva', 0, 'fsb.primjer.invalid', p_faculty => 'Drugi fakultet'),
          'ZD409: conflict', 'iva: a new scope that already has a row is ZD409');
SELECT is(pg_temp.put('iva', 3, 'fsb.primjer.invalid', p_faculty => 'Drugi fakultet'),
          'ZD409: conflict', 'iva: a version past the stored one is ZD409');
SELECT is(pg_temp.put('iva', 1, 'drugi.primjer.invalid'), 'ZD409: conflict',
          'iva: a scope without a row at version 1 is ZD409');
SELECT is(pg_temp.put('iva', 1, 'fsb.primjer.invalid', p_profile => 'izmisljeni-diplomski', p_confirmed => true),
          'ZD409: conflict', 'iva: the values of version 2 sent at version 1 are still ZD409');
SELECT is(pg_temp.put('iva', 0, 'drugi.primjer.invalid', p_faculty => 'Drugi fakultet',
                      p_profile => 'izmisljeni-opci', p_profile_version => '1.2.3'),
          '1', 'iva: a second scope of fak-a');

-- 6. A scope is per institution: fak-b maps the same scope on its own, and
--    the row of fak-a neither refuses it nor shows through.
SELECT is(pg_temp.put('lea', 0, 'fsb.primjer.invalid', p_faculty => 'Fakultet B'), '1',
          'lea: the administrator of fak-b adds the same scope at version 1');

-- 7. Everyone of the institution reads its own rows; never the other one's.
SELECT is(pg_temp.read(v.actor), v.expected, v.actor || ': ' || v.what)
  FROM (VALUES
    ('iva', 'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
     'the administrator reads fak-a'),
    ('vesna', 'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
     'a teacher reads fak-a'),
    ('ana', 'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
     'a student reads fak-a'),
    ('boris', 'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
     'a student in no course reads fak-a'),
    ('nina', 'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
     'an unconfirmed teacher reads fak-a'),
    ('lea', 'fsb.primjer.invalid/Fakultet B/izmisljeni-zavrsni@1.0.0/false/v1', 'the administrator of fak-b reads fak-b'),
    ('petra', 'fsb.primjer.invalid/Fakultet B/izmisljeni-zavrsni@1.0.0/false/v1', 'a teacher of fak-b reads fak-b, not fak-a'),
    ('tomo', 'fsb.primjer.invalid/Fakultet B/izmisljeni-zavrsni@1.0.0/false/v1', 'a student of fak-b reads fak-b, not fak-a')
  ) v (actor, expected, what);
SELECT is(pg_temp.ask(v.actor, 'SELECT count(*)::text FROM institution.faculty_context'), '0',
          v.actor || ': RLS shows no row without a live session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) v (actor);

-- 8. The table refuses every value that is not a scope, a plain name, a
--    profile id or a package version; the row stays as it was.
SELECT is(pg_temp.put('iva', 0, v.scope, v.university, v.faculty, v.profile, v.package, v.confirmed),
          'ZD422: invalid input', 'iva: ' || v.what)
  FROM (VALUES
    ('FSB.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', false, 'a scope in capitals'),
    ('primjer', 'U', 'F', 'p-a', '1.0.0', false, 'a scope without a dot'),
    ('student@fsb.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', false, 'a scope with an affiliation'),
    (' fsb.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', false, 'a scope with a leading space'),
    ('-fsb.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', false, 'a scope that starts with a hyphen'),
    (repeat('a', 250) || '.invalid', 'U', 'F', 'p-a', '1.0.0', false, 'a scope over 253 characters'),
    ('x.primjer.invalid', '', 'F', 'p-a', '1.0.0', false, 'an empty university'),
    ('x.primjer.invalid', ' U', 'F', 'p-a', '1.0.0', false, 'a university with a leading space'),
    ('x.primjer.invalid', NULL, 'F', 'p-a', '1.0.0', false, 'no university'),
    ('x.primjer.invalid', 'U', E'F\u0007', 'p-a', '1.0.0', false, 'a faculty with a control character'),
    ('x.primjer.invalid', 'U', E'F​x', 'p-a', '1.0.0', false, 'a faculty with a zero-width space'),
    ('x.primjer.invalid', 'U', repeat('F', 201), 'p-a', '1.0.0', false, 'a faculty over 200 characters'),
    ('x.primjer.invalid', 'U', NULL, 'p-a', '1.0.0', false, 'no faculty'),
    ('x.primjer.invalid', 'U', 'F', 'P-A', '1.0.0', false, 'a profile id in capitals'),
    ('x.primjer.invalid', 'U', 'F', 'p_a', '1.0.0', false, 'a profile id with an underscore'),
    ('x.primjer.invalid', 'U', 'F', 'p-', '1.0.0', false, 'a profile id that ends with a hyphen'),
    ('x.primjer.invalid', 'U', 'F', repeat('p', 121), '1.0.0', false, 'a profile id over 120 characters'),
    ('x.primjer.invalid', 'U', 'F', NULL, '1.0.0', false, 'no profile id'),
    ('x.primjer.invalid', 'U', 'F', 'p-a', '1.0', false, 'a package version of two numbers'),
    ('x.primjer.invalid', 'U', 'F', 'p-a', 'v1.0.0', false, 'a package version with a prefix'),
    ('x.primjer.invalid', 'U', 'F', 'p-a', NULL, false, 'no package version'),
    ('x.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', NULL, 'no confirmation flag'),
    (NULL, 'U', 'F', 'p-a', '1.0.0', false, 'no scope')
  ) v (scope, university, faculty, profile, package, confirmed, what);
SELECT is(pg_temp.put('iva', NULL, 'x.primjer.invalid'), 'ZD422: invalid input', 'iva: no expected version');
SELECT is(pg_temp.put('iva', -1, 'x.primjer.invalid'), 'ZD422: invalid input', 'iva: a negative expected version');
SELECT is(pg_temp.put('iva', 2, 'fsb.primjer.invalid', p_profile => 'P'), 'ZD422: invalid input',
          'iva: an invalid change of a stored row');
SELECT is(pg_temp.read('ana'),
          'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
          'ana: the refused writes left the rows as they were');

-- 9. No application role writes the table directly.
SELECT is(pg_temp.ask(v.actor, v.sql), '42501: permission denied for table faculty_context', v.actor || ': ' || v.what)
  FROM (VALUES
    ('iva', $q$ UPDATE institution.faculty_context SET profile_confirmed = true RETURNING 1 $q$,
     'the administrator may not update directly'),
    ('iva', $q$ DELETE FROM institution.faculty_context RETURNING 1 $q$, 'the administrator may not delete directly'),
    ('iva', $q$ INSERT INTO institution.faculty_context (institution_id, home_scope, university_name, faculty_name,
                  lekta_profile_id, lekta_profile_version, profile_confirmed, version, updated_by)
                VALUES ({fak_a}, 'y.primjer.invalid', 'U', 'F', 'p-a', '1.0.0', true, 1, {iva}) RETURNING 1 $q$,
     'the administrator may not insert directly'),
    ('ana', $q$ UPDATE institution.faculty_context SET profile_confirmed = true RETURNING 1 $q$,
     'a student may not update directly')
  ) v (actor, sql, what);
SELECT is(pg_temp.ask('iva', $q$ SELECT institution.write_faculty_context({fak_b}, NULL, 'z.primjer.invalid', 'U', 'F',
                                   'p-a', '1.0.0', true, NULL, 'X')::text $q$),
          '42501: permission denied for function write_faculty_context',
          'iva: the web process may not call the shared write, which takes an institution');
SELECT is(pg_temp.ask('iva', $q$ SELECT institution.operator_put_faculty_context('fak-b', 'X', 'z.primjer.invalid', 'U',
                                   'F', 'p-a', '1.0.0', true)::text $q$),
          '42501: permission denied for function operator_put_faculty_context',
          'iva: the web process may not call the operator''s function');

-- 10. The operator's function, in the operator's own session (this test's role).
SELECT is(pg_temp.op('fak-b', 'NALOG-IZMISLJEN-1', 'op.primjer.invalid', 'Fakultet operatera', false), '1',
          'the operator adds a scope of fak-b at version 1');
SELECT is(pg_temp.op('fak-b', 'NALOG-IZMISLJEN-2', 'op.primjer.invalid', 'Fakultet operatera', false), '1',
          'the operator: the same values again keep version 1, as a seed run twice');
SELECT is(pg_temp.op('fak-b', 'NALOG-IZMISLJEN-3', 'op.primjer.invalid', 'Fakultet operatera', true), '2',
          'the operator confirms the profile: version 2');
SELECT is(pg_temp.op('fak-b', 'NALOG-IZMISLJEN-4', 'fsb.primjer.invalid', 'Fakultet B', false), '2',
          'the operator changes a row an administrator wrote, without a version to compare');
SELECT ok((SELECT updated_by IS NULL AND operator_request_ref = 'NALOG-IZMISLJEN-3' FROM institution.faculty_context
            WHERE institution_id = pg_temp.id('fak_b') AND home_scope = 'op.primjer.invalid'),
          'the operator''s row keeps the request of the last change, not an administrator');
SELECT is(pg_temp.read('tomo'),
          'fsb.primjer.invalid/Fakultet B/izmisljeni-opci@2.1.0/false/v2;op.primjer.invalid/Fakultet operatera/izmisljeni-opci@2.1.0/true/v2',
          'tomo: reads what the operator wrote');
SELECT is(pg_temp.put('lea', 1, 'fsb.primjer.invalid'), 'ZD409: conflict',
          'lea: the administrator''s version 1 is stale after the operator''s change');
SELECT is(pg_temp.put('lea', 2, 'fsb.primjer.invalid', p_faculty => 'Fakultet B'), '3',
          'lea: at version 2 the administrator writes again');
SELECT ok((SELECT updated_by = pg_temp.id('lea') AND operator_request_ref IS NULL FROM institution.faculty_context
            WHERE institution_id = pg_temp.id('fak_b') AND home_scope = 'fsb.primjer.invalid'),
          'the administrator''s write replaces the request with the administrator');
SELECT is(pg_temp.op('nema-je', 'NALOG-IZMISLJEN-5', 'op.primjer.invalid', 'F', false), 'ZD404: not found',
          'the operator: an unknown slug is ZD404');
SELECT is(pg_temp.op('fak-b', NULL, 'op.primjer.invalid', 'F', false), 'ZD422: invalid input',
          'the operator: a write without a request reference is ZD422');
SELECT is(pg_temp.op('fak-b', ' ', 'op.primjer.invalid', 'F', false), 'ZD422: invalid input',
          'the operator: a blank request reference is ZD422');
SELECT is(pg_temp.op('fak-b', 'NALOG-IZMISLJEN-6', 'Op.primjer.invalid', 'F', false), 'ZD422: invalid input',
          'the operator: an invalid scope is ZD422');
SELECT is(pg_temp.read('iva'),
          'drugi.primjer.invalid/Drugi fakultet/izmisljeni-opci@1.2.3/false/v1;fsb.primjer.invalid/Izmišljeni fakultet/izmisljeni-diplomski@1.0.0/true/v2',
          'iva: nothing the operator did to fak-b shows in fak-a');

-- 11. A direct write by the owner cannot store a row with both or neither of
--     an administrator and a request reference.
SELECT throws_ok($$ UPDATE institution.faculty_context SET operator_request_ref = 'X'
                     WHERE institution_id = '00000000-0000-4000-8000-00000000000a' AND home_scope = 'fsb.primjer.invalid' $$,
                 '23514', NULL, 'the table refuses an administrator and a request reference together');
SELECT throws_ok($$ UPDATE institution.faculty_context SET updated_by = NULL
                     WHERE institution_id = '00000000-0000-4000-8000-00000000000a' AND home_scope = 'fsb.primjer.invalid' $$,
                 '23514', NULL, 'the table refuses a row with neither');
SELECT throws_ok($$ UPDATE institution.faculty_context SET version = 0
                     WHERE institution_id = '00000000-0000-4000-8000-00000000000a' AND home_scope = 'fsb.primjer.invalid' $$,
                 '23514', NULL, 'the table refuses version 0');

SELECT * FROM finish();
ROLLBACK;
