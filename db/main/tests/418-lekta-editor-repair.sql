-- LM-POPRAVI-SRV (20261225550000_lekta_editor_repair.sql): the per-faculty
-- setting "Lekta's repair in the editor". Off by default. Only the
-- application administrator turns it on or off for a faculty and reads every
-- faculty; the institution administrator, a teacher and a student read only
-- the setting of their own faculty and never change it.
-- Every person and faculty is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(41);

CREATE FUNCTION pg_temp.set(p_actor text, p_institution text, p_enabled text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT institution.set_lekta_editor_repair(%s, %s)::text',
                                               p_institution, p_enabled)), ''), 'set')
$$;
CREATE FUNCTION pg_temp.mine(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT enabled::text || '|' || (changed_at IS NOT NULL)::text
                                   FROM institution.my_lekta_editor_repair() $q$)
$$;
CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(display_name || '|' || enabled::text || '|'
                                       || (changed_at IS NOT NULL)::text, ',' ORDER BY display_name), '-')
                                     FROM institution.lekta_editor_repairs()
                                    WHERE display_name LIKE 'Fakultet _ (test)' $q$)
$$;

-- 1. Off by default, for every account of the faculty.
SELECT is(pg_temp.mine(actor), 'false|false', actor || ' reads off, never changed')
FROM (VALUES ('ana'), ('vesna'), ('iva'), ('lea'), ('nina')) AS cases(actor);
SELECT is(pg_temp.mine('anon'), 'ZD401: not authenticated', 'anonymous cannot read');
SELECT is(pg_temp.mine('closed'), 'ZD401: not authenticated', 'a closed session cannot read');

-- 2. Nobody but the application administrator changes it or reads the list.
SELECT is(pg_temp.set(actor, quote_literal('fak-a'), 'true'), expected, description)
FROM (VALUES ('iva', 'ZD403: forbidden', 'the institution administrator of the faculty cannot turn it on'),
             ('lea', 'ZD403: forbidden', 'the administrator of another faculty cannot turn it on'),
             ('vesna', 'ZD403: forbidden', 'a teacher cannot turn it on'),
             ('ana', 'ZD403: forbidden', 'a student cannot turn it on'),
             ('nina', 'ZD403: forbidden', 'before the row, Nina cannot turn it on'),
             ('anon', 'ZD401: not authenticated', 'anonymous cannot turn it on')) AS cases(actor, expected, description);
SELECT is(pg_temp.list(actor), expected, description)
FROM (VALUES ('iva', 'ZD403: forbidden', 'the institution administrator cannot read the list'),
             ('vesna', 'ZD403: forbidden', 'a teacher cannot read the list'),
             ('ana', 'ZD403: forbidden', 'a student cannot read the list'),
             ('anon', 'ZD401: not authenticated', 'anonymous cannot read the list')) AS cases(actor, expected, description);
SELECT is((SELECT count(*)::int FROM institution.lekta_editor_repair), 0, 'nothing was written');

-- 3. The application administrator turns it on for one faculty only.
SELECT is(pg_temp.ask('nina', $$ SELECT (app.my_second_factor() ->> 'admin_required') $$), 'false',
  'before the row, Nina needs no second factor as an administrator');
INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
-- Private finding 137: the change is a route of the second-factor gate, and the gate asks the
-- factor of the application administrator.
SELECT is(pg_temp.ask('nina', $$ SELECT (app.my_second_factor() ->> 'admin_required') || '|'
                                         || (app.my_second_factor() ->> 'required') $$), 'true|true',
  'the application administrator must hold a second factor');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_second_factor() ->> 'admin_required' $$), 'false',
  'a student still needs none');
SELECT is(pg_temp.list('nina'), 'Fakultet A (test)|false|false,Fakultet B (test)|false|false',
  'the application administrator reads every faculty, off by default');
SELECT is(pg_temp.set('nina', quote_literal('fak-b'), 'true'), 'set',
  'the application administrator turns it on for another faculty');
SELECT is(pg_temp.mine('lea'), 'true|true', 'the institution administrator of that faculty sees it on');
SELECT is(pg_temp.mine('petra'), 'true|true', 'a teacher of that faculty sees it on');
SELECT is(pg_temp.mine('iva'), 'false|false', 'the other faculty stays off');
SELECT is(pg_temp.list('nina'), 'Fakultet A (test)|false|false,Fakultet B (test)|true|true',
  'the list shows the change');
SELECT is(pg_temp.list('iva'), 'ZD403: forbidden', 'with the row, the institution administrator is still refused');

-- 4. Same switch again changes nothing; off is kept as off with its time.
UPDATE institution.lekta_editor_repair SET changed_at = now() - interval '1 day'
 WHERE institution_id = pg_temp.id('fak_b');
SELECT is(pg_temp.set('nina', quote_literal('fak-b'), 'true'), 'set', 'on again is accepted');
SELECT ok((SELECT changed_at < now() - interval '1 hour' FROM institution.lekta_editor_repair
            WHERE institution_id = pg_temp.id('fak_b')), 'on again keeps the time of the last change');
SELECT is(pg_temp.set('nina', quote_literal('fak-b'), 'false'), 'set', 'off is accepted');
SELECT is(pg_temp.mine('lea'), 'false|true', 'off, with the time of the change');
SELECT ok((SELECT changed_at > now() - interval '1 hour' FROM institution.lekta_editor_repair
            WHERE institution_id = pg_temp.id('fak_b')), 'off records the time of the change');

-- 5. Invalid input.
SELECT is(pg_temp.set('nina', quote_literal('fak-a'), 'NULL'), 'ZD422: invalid input',
  'a missing switch is refused');
SELECT is(pg_temp.set('nina', 'NULL', 'true'), 'ZD422: invalid input', 'a missing faculty is refused');
SELECT is(pg_temp.set('nina', quote_literal('nema-fakulteta'), 'true'),
  'ZD422: invalid input', 'a slug of no faculty is refused');

-- 6. A revoked application administrator is refused.
UPDATE identity.app_admin SET revoked_at = now() WHERE user_id = pg_temp.id('nina');
SELECT is(pg_temp.ask('nina', $$ SELECT app.my_second_factor() ->> 'admin_required' $$), 'false',
  'a revoked application administrator needs no second factor as one');
SELECT is(pg_temp.set('nina', quote_literal('fak-b'), 'true'), 'ZD403: forbidden',
  'a revoked application administrator cannot change it');
SELECT is(pg_temp.list('nina'), 'ZD403: forbidden', 'a revoked application administrator cannot read the list');

-- 7. No direct table access for the application.
SELECT is(substr(pg_temp.ask('iva', $$ SELECT count(*)::text FROM institution.lekta_editor_repair $$), 1, 5),
  '42501', 'the application has no direct read of the setting');
SELECT is(substr(pg_temp.ask('iva', format($$ INSERT INTO institution.lekta_editor_repair (institution_id, enabled)
                                         VALUES (%L, true) RETURNING 'x' $$, pg_temp.id('fak_a'))), 1, 5),
  '42501', 'the application has no direct write of the setting');

SELECT * FROM finish();
ROLLBACK;
