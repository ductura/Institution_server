-- ARH-D3 (D-301, migration 20261226530000): the names of the institutions
-- beside the open proposals of the legal addendum, for whoever decides them.
-- Every person is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The function: its owner, its callers, no write.
SELECT ok(p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""'],
  'a definer function of the identity owner with an empty search path')
FROM pg_proc p WHERE p.oid = 'app.addendum_institution_labels(uuid[])'::regprocedure;
SELECT is_empty($$ SELECT r.rolname FROM pg_roles r
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, 'app.addendum_institution_labels(uuid[])', 'EXECUTE')
                      AND NOT pg_has_role(r.oid, 'ductus_app', 'USAGE') $$,
  'only the application calls it');
SELECT ok(NOT has_function_privilege('public', 'app.addendum_institution_labels(uuid[])', 'EXECUTE'),
  'public cannot execute it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'the owner keeps no CREATE privilege after migration');

CREATE FUNCTION pg_temp.labels(p_actor text, p_ids uuid[]) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(l.slug || ''='' || coalesce(l.display_name, ''NULL''), '','' ORDER BY l.slug), ''none'')
       FROM app.addendum_institution_labels(%L::uuid[]) l', p_ids))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_credential bytea, p_count bigint) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon', format(
    'SELECT identity.confirm_webauthn_session(%L::bytea, %L::bytea, %s)::text',
    sha256(convert_to(t.token, 'UTF8')), p_credential, p_count)) FROM tok t WHERE t.name = p_actor
$$;
CREATE TEMP TABLE both_ids AS SELECT ARRAY[pg_temp.id('fak_a'), pg_temp.id('fak_b')] AS ids;
CREATE TEMP TABLE expected AS
  SELECT string_agg(i.slug || '=' || coalesce(s.display_name, 'NULL'), ',' ORDER BY i.slug) AS labels
  FROM identity.institution i LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
  WHERE i.slug IN ('fak-a', 'fak-b');

-- 2. Every account without the right, and every dead session.
SELECT is(pg_temp.labels(a.name, b.ids), 'ZD401: not authenticated', a.name || ' has no live session')
FROM both_ids b, (VALUES ('anon'), ('unknown'), ('closed'), ('expired')) a (name);
SELECT is(pg_temp.labels(p.name, b.ids), 'ZD403: forbidden', p.name || ' gets no name of an institution')
FROM both_ids b, person p;
INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), '\x01', '\x0102');
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'));
SELECT is(pg_temp.labels('ana', b.ids), 'ZD403: forbidden', 'nor does an operator before the confirmation') FROM both_ids b;

-- 3. The operator with a confirmed session, and the application administrator.
SELECT is(pg_temp.confirm('ana', '\x01', 1), 'true', 'the operator confirms the session');
INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT is(pg_temp.labels(a.name, b.ids), e.labels, a.name || ' gets the names of both institutions, not only the own')
FROM both_ids b, expected e, (VALUES ('ana'), ('nina')) a (name);
SELECT is(pg_temp.labels('nina', ARRAY[pg_temp.id('fak_b')]) LIKE 'fak-b=%,%', false, 'only of those asked for');
SELECT is(pg_temp.labels('nina', ARRAY['00000000-0000-4000-8000-0000000000ff'::uuid]), 'none',
  'an unknown id has no row');
SELECT is(pg_temp.labels('nina', '{}'), 'none', 'no ids, no rows');
INSERT INTO identity.institution (id, slug) VALUES ('00000000-0000-4000-8000-0000000000fe', 'fak-bez-naziva');
SELECT is(pg_temp.labels('nina', ARRAY['00000000-0000-4000-8000-0000000000fe'::uuid]), 'fak-bez-naziva=NULL',
  'an institution with no settings has its short name and no display name');

-- 4. Input.
SELECT is(pg_temp.labels('nina', NULL), 'ZD422: invalid input', 'no list is refused');
SELECT is(pg_temp.labels('nina', array_fill(pg_temp.id('fak_a'), ARRAY[101])), 'ZD422: invalid input',
  'more than one page of ids is refused');
SELECT is(pg_temp.labels('nina', array_fill(pg_temp.id('fak_a'), ARRAY[100])) LIKE 'fak-a=%', true, 'one page is not');

SELECT * FROM finish();
ROLLBACK;
