-- SRV-ME-PINS: a person's pinned places. Only the owner reads and writes them,
-- and the row policy is what guards it: the owner role that runs the calls
-- sees, changes and adds only the rows of the session's account. Personas of
-- institution.inc; every person, path and name is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The table, the calls and the owner.
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END,
                     ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'identity.user_pins'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'user_id uuid not null, institution_id uuid not null, pins jsonb not null, updated_at timestamp with time zone not null',
  'user_pins holds the list of places and nothing else'
);
SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'identity.user_pins'::regclass),
  'user_pins has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','), ' | ')
   FROM pg_policy pol WHERE pol.polrelid = 'identity.user_pins'::regclass),
  'user_pins_session_owner * ductus_identity',
  'the only policy is the owner role''s, for every command'
);
SELECT is(
  (SELECT pg_get_expr(pol.polqual, pol.polrelid) || ' | ' || pg_get_expr(pol.polwithcheck, pol.polrelid)
   FROM pg_policy pol WHERE pol.polrelid = 'identity.user_pins'::regclass),
  '((user_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))'
  || ' | '
  || '((user_id = ( SELECT app.current_user_id() AS current_user_id)) AND (institution_id = ( SELECT app.current_institution_id() AS current_institution_id)))',
  'the policy reads and writes only the session''s account and institution'
);
SELECT ok(
  has_function_privilege('ductus_identity', 'app.current_user_id()', 'EXECUTE')
  AND has_function_privilege('ductus_identity', 'app.current_institution_id()', 'EXECUTE'),
  'the owner role may run the two session helpers its policy calls'
);
SELECT is(
  (SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
          || ' ' || p.provolatile::text || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ',')
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('public', p.oid, 'EXECUTE') THEN ' public' ELSE '' END, ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'identity'::regnamespace AND p.proname ~ '(^|_)pins?(_|$)'),
  'is_pin_href(p_href text) boolean i search_path="" | is_pin_label(p_label text) boolean i search_path="" | is_pin_list(p_value jsonb) boolean i search_path="" | my_pins() jsonb s definer search_path="" app | set_my_pins(p_pins jsonb) jsonb v definer search_path="" app',
  'two calls for ductus_app, with no argument for a user or an institution, and PUBLIC calls none'
);
SELECT is(
  (SELECT string_agg(t.tgname, ',') FROM pg_trigger t WHERE t.tgrelid = 'identity.user_pins'::regclass AND NOT t.tgisinternal),
  NULL,
  'no trigger on user_pins'
);

-- 2. The access matrix of the new table: role by operation, without a session.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM identity.user_pins'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO identity.user_pins (user_id, institution_id, pins) VALUES ({ana}, {fak_a}, ''[{"href": "/a", "label": "A"}]'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE identity.user_pins SET pins = ''[{"href": "/x", "label": "X"}]'' RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM identity.user_pins RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'anon', o.op), r.expect[o.n], format('%s: %s on user_pins', r.role, o.op))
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
CROSS JOIN unnest(ARRAY['identity.my_pins()', 'identity.set_my_pins(jsonb)']) AS f (fn);
SELECT ok(NOT has_function_privilege('ductus_app', f.fn, 'EXECUTE'), format('ductus_app does not call %s', f.fn))
FROM unnest(ARRAY['identity.is_pin_href(text)', 'identity.is_pin_label(text)', 'identity.is_pin_list(jsonb)']) AS f (fn);

-- 3. Each person their own: Ana and Dora (fak-a), Tomo (fak-b).
SELECT is(pg_temp.ask('ana', 'SELECT identity.my_pins()::text'), '[]', 'nothing pinned yet: an empty list');
SELECT is(
  pg_temp.ask('ana', $$SELECT identity.set_my_pins('[{"href": "/kolegiji", "label": "Kolegiji"}, {"href": "/radovi/plan?tab=rokovi#poglavlje-2", "label": "Plan rada"}]')::text$$),
  '[{"href": "/kolegiji", "label": "Kolegiji"}, {"href": "/radovi/plan?tab=rokovi#poglavlje-2", "label": "Plan rada"}]',
  'Ana pins two places and reads them back in her order');
SELECT is(pg_temp.ask('tomo', $$SELECT identity.set_my_pins('[{"href": "/", "label": "Početna"}]')::text$$),
  '[{"href": "/", "label": "Početna"}]', 'Tomo pins the start page');
SELECT is(pg_temp.ask('ana', 'SELECT jsonb_array_length(identity.my_pins())::text'), '2', 'Ana reads her own two');
SELECT is(pg_temp.ask('dora', 'SELECT identity.my_pins()::text'), '[]', 'Dora, same institution, does not read Ana''s');
SELECT is(pg_temp.ask('tomo', 'SELECT identity.my_pins()::text'), '[{"href": "/", "label": "Početna"}]',
  'Tomo, another institution, reads only his');
SELECT is(
  pg_temp.ask('ana', $$SELECT identity.set_my_pins('[{"href": "/a", "label": "1"}, {"href": "/b", "label": "2"}, {"href": "/c", "label": "3"}, {"href": "/d", "label": "4"}, {"href": "/e", "label": "5"}]')::text$$),
  '[{"href": "/a", "label": "1"}, {"href": "/b", "label": "2"}, {"href": "/c", "label": "3"}, {"href": "/d", "label": "4"}, {"href": "/e", "label": "5"}]',
  'five places: the most a list holds, the earlier list replaced');
SELECT is(
  (SELECT string_agg(p.name || ' ' || (u.institution_id = p.institution_id)::text || ' ' || jsonb_array_length(u.pins),
                     ' | ' ORDER BY p.name)
     FROM identity.user_pins u JOIN person p ON p.id = u.user_id),
  'ana true 5 | tomo true 1',
  'one row per person, with the session''s institution; a write replaces the row'
);

-- 4. The policy is the guard: Dora, under the owner role itself, on Ana's row.
SELECT is(pg_temp.ask_as('ductus_identity', 'dora', 'SELECT ''rows='' || count(*) FROM identity.user_pins'), 'rows=0',
  'the owner role with Dora''s session sees no row of another');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', 'SELECT ''rows='' || count(*) FROM identity.user_pins'), 'rows=1',
  'the owner role with Ana''s session sees only Ana''s row');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (UPDATE identity.user_pins SET pins = ''[{"href": "/x", "label": "X"}]'' WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora changes no row of Ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (DELETE FROM identity.user_pins WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora deletes no row of Ana');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_pins (user_id, institution_id, pins) VALUES ({nina}, {fak_a}, ''[{"href": "/x", "label": "X"}]'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row for another person');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_pins (user_id, institution_id, pins) VALUES ({dora}, {fak_b}, ''[{"href": "/x", "label": "X"}]'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row under another institution');
SELECT alike(pg_temp.ask_as('ductus_identity', 'tomo',
  'WITH x AS (UPDATE identity.user_pins SET user_id = {ana}, institution_id = {fak_a} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Tomo moves no row of his to another person');
SELECT is(
  (SELECT string_agg(p.name || ' ' || jsonb_array_length(u.pins), ' | ' ORDER BY p.name)
     FROM identity.user_pins u JOIN person p ON p.id = u.user_id),
  'ana 5 | tomo 1',
  'nothing of another was read, changed, moved or added'
);

-- 5. Outside the shape: ZD422, nothing written or changed.
SELECT is(pg_temp.ask('dora', format('SELECT identity.set_my_pins(%L::jsonb)', v.pins)), 'ZD422: invalid input',
  format('ZD422: %s', v.what))
FROM (VALUES
  ('six places', '[{"href":"/a","label":"1"},{"href":"/b","label":"2"},{"href":"/c","label":"3"},{"href":"/d","label":"4"},{"href":"/e","label":"5"},{"href":"/f","label":"6"}]'),
  ('not a list', '{"href":"/a","label":"A"}'),
  ('a place that is not an object', '["/a"]'),
  ('a key more', '[{"href":"/a","label":"A","icon":"x"}]'),
  ('a key less', '[{"href":"/a"}]'),
  ('href not a string', '[{"href":1,"label":"A"}]'),
  ('label not a string', '[{"href":"/a","label":null}]'),
  ('empty href', '[{"href":"","label":"A"}]'),
  ('relative without slash', '[{"href":"kolegiji","label":"A"}]'),
  ('another host', '[{"href":"//primjer.hr/x","label":"A"}]'),
  ('a scheme', '[{"href":"https://primjer.hr/","label":"A"}]'),
  ('javascript', '[{"href":"javascript:alert(1)","label":"A"}]'),
  ('backslash host', '[{"href":"/\\primjer.hr","label":"A"}]'),
  ('double slash inside', '[{"href":"/a//b","label":"A"}]'),
  ('a tab', '[{"href":"/\t/primjer.hr","label":"A"}]'),
  ('a space', '[{"href":"/a b","label":"A"}]'),
  ('a lone percent', '[{"href":"/a%zz","label":"A"}]'),
  ('a quote', '[{"href":"/a\"b","label":"A"}]'),
  ('an angle bracket', '[{"href":"/<b>","label":"A"}]'),
  ('href too long', '[{"href":"/' || repeat('a', 256) || '","label":"A"}]'),
  ('empty label', '[{"href":"/a","label":""}]'),
  ('blank label', '[{"href":"/a","label":"   "}]'),
  ('label with a newline', '[{"href":"/a","label":"A\nB"}]'),
  ('label with a control', '[{"href":"/a","label":"A\u0007"}]'),
  ('label with a bidi control', '[{"href":"/a","label":"A' || chr(8238) || 'B"}]'),
  ('label too long', '[{"href":"/a","label":"' || repeat('ž', 61) || '"}]'),
  ('label of 61 supplementary characters', '[{"href":"/a","label":"' || repeat(chr(119964), 61) || '"}]'),
  ('label of 31 letter and accent pairs', '[{"href":"/a","label":"' || repeat('e' || chr(769), 31) || '"}]'),
  ('JSON null', 'null')
) AS v (what, pins);
SELECT is(pg_temp.ask('dora', 'SELECT identity.set_my_pins(NULL)'), 'ZD422: invalid input', 'ZD422: SQL NULL');
SELECT is(pg_temp.ask('dora', format('SELECT identity.set_my_pins(%L::jsonb)::text', '[{"href":"/' || repeat('a', 255) || '","label":"' || repeat('ž', 60) || '"}]')),
  '[{"href": "/' || repeat('a', 255) || '", "label": "' || repeat('ž', 60) || '"}]', 'the longest href and label pass');
-- U-05: the label is counted in code points; right-to-left letters pass, every
-- Bidi_Control character (D-01) is refused.
SELECT is(pg_temp.ask('dora', format('SELECT identity.set_my_pins(%L::jsonb)::text', '[{"href":"/a","label":"' || repeat(chr(119964), 60) || '"}]')),
  '[{"href": "/a", "label": "' || repeat(chr(119964), 60) || '"}]', 'a label of 60 supplementary characters passes');
SELECT ok(identity.is_pin_label(repeat('e' || chr(769), 30)), '30 letter and accent pairs are 60 code points');
SELECT ok(identity.is_pin_label(repeat('a', 59) || chr(119964)), '59 BMP and one supplementary character pass');
SELECT ok(NOT identity.is_pin_label(repeat('a', 60) || chr(119964)), '60 BMP and one supplementary character are too long');
SELECT ok(identity.is_pin_label(chr(1605) || chr(1603) || chr(1575) || chr(1606)), 'Arabic letters pass');
SELECT ok(identity.is_pin_label(chr(1502) || chr(1511) || chr(1493) || chr(1501)), 'Hebrew letters pass');
SELECT is(pg_temp.ask('dora', format('SELECT identity.set_my_pins(%L::jsonb)', '[{"href":"/a","label":"A' || chr(c) || 'B"}]')),
  'ZD422: invalid input', format('ZD422: the bidirectional control U+%s', upper(lpad(to_hex(c), 4, '0'))))
FROM unnest(ARRAY[1564, 8206, 8207, 8234, 8235, 8236, 8237, 8238, 8294, 8295, 8296, 8297]) AS c;
SELECT is(pg_temp.ask('dora', 'SELECT identity.set_my_pins(''[]'')::text'), '[]', 'Dora empties her list');
SELECT is(pg_temp.ask('ana', $$SELECT identity.set_my_pins('[{"href": "//x", "label": "X"}]')$$), 'ZD422: invalid input',
  'a refused list on an existing row');
SELECT is(
  (SELECT string_agg(p.name || ' ' || jsonb_array_length(u.pins), ' | ' ORDER BY p.name)
     FROM identity.user_pins u JOIN person p ON p.id = u.user_id),
  'ana 5 | tomo 1',
  'no refused call wrote or changed a row, and an empty list keeps no row'
);
SELECT is(pg_temp.ask('ana', 'SELECT identity.set_my_pins(''[]'')::text'), '[]', 'an empty list deletes Ana''s row');
SELECT is(pg_temp.ask('ana', 'SELECT identity.my_pins()::text'), '[]', 'and Ana reads an empty list');

-- 6. No live session: ZD401 on both calls, nothing written.
SELECT is(pg_temp.ask(t.name, f.sql), 'ZD401: not authenticated', format('ZD401 for %s: %s', t.name, f.sql))
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) AS t (name)
CROSS JOIN unnest(ARRAY[$$SELECT identity.set_my_pins('[{"href": "/a", "label": "A"}]')::text$$, 'SELECT identity.my_pins()::text']) AS f (sql);
SELECT is((SELECT count(*)::text FROM identity.user_pins), '1', 'no call without a session wrote a row');

-- 7. The application role has no privilege on the table; it reaches it only
-- through the two functions.
SELECT ok(NOT has_table_privilege('ductus_app', 'identity.user_pins', 'SELECT, INSERT, UPDATE, DELETE'),
  'ductus_app has no privilege on identity.user_pins');

SELECT * FROM finish();
ROLLBACK;
