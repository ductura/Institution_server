-- R-152: the withheld items of a legal hold. An administrator of the
-- institution records the kind, the date and the basis of an item that is not
-- shown in the procedure; the item and its text have no place in the record.
-- Every person and case below is invented (fixtures/institution.inc: Iva and
-- Lea are the administrators of fak-a and fak-b; Boris becomes a second
-- administrator of fak-a here).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

DO $$
BEGIN
  PERFORM institution.appoint_institution_admin(pg_temp.id('boris'), 'Zahtjev boris/2026');
END
$$;

CREATE FUNCTION pg_temp.record(p_actor text, p_hold text, p_type text, p_basis text, p_date text, p_key text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.record_withheld_item(%L, %L, %L, %L::date, %L)::text',
    (SELECT val FROM ref WHERE name = p_hold), p_type, p_basis, p_date, p_key))
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                     || p.prosecdef || ' ' || ('search_path=""' = ANY (p.proconfig)), ', ' ORDER BY p.oid::regprocedure::text COLLATE "C")
     FROM pg_proc p
    WHERE p.oid IN ('app.withheld_item_append(uuid,text,text,date)'::regprocedure,
                    'app.withheld_items_of(uuid)'::regprocedure,
                    'app.record_withheld_item(uuid,text,text,date,uuid)'::regprocedure,
                    'app.withheld_items(uuid)'::regprocedure)),
  'app.record_withheld_item(uuid,text,text,date,uuid) ductus_identity true true, '
  || 'app.withheld_item_append(uuid,text,text,date) ductus_evidence true true, '
  || 'app.withheld_items(uuid) ductus_identity true true, '
  || 'app.withheld_items_of(uuid) ductus_evidence true true',
  'owners, SECURITY DEFINER and an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity', 'ductus_evidence',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['app.withheld_item_append(uuid,text,text,date)', 'app.withheld_items_of(uuid)',
                              'app.record_withheld_item(uuid,text,text,date,uuid)', 'app.withheld_items(uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE')
        AND r <> (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  ARRAY['ductus_app app.record_withheld_item(uuid,text,text,date,uuid)', 'ductus_app app.withheld_items(uuid)',
        'ductus_identity app.withheld_item_append(uuid,text,text,date)', 'ductus_identity app.withheld_items_of(uuid)'],
  'the app runs the two RPCs, identity the private steps, nobody else anything');
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' ORDER BY a.attnum)
     FROM pg_attribute a WHERE a.attrelid = 'evidence.withheld_item'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'id uuid, institution_id uuid, hold_id uuid, item_type text, basis text, item_date date, '
  || 'recorded_by uuid, recorded_at timestamp with time zone',
  'the record has the kind, the basis and the date, and no column for a text of the item');
SELECT bag_eq(
  $$ SELECT a.attname::text FROM pg_attribute a
      WHERE a.attrelid = 'evidence.withheld_item'::regclass AND a.atttypid = 'text'::regtype
        AND NOT EXISTS (SELECT 1 FROM pg_constraint c
                         WHERE c.conrelid = a.attrelid AND c.contype = 'c' AND c.conkey = ARRAY[a.attnum]
                           AND pg_get_constraintdef(c.oid) LIKE '%= ANY (ARRAY[%') $$,
  ARRAY[]::text[], 'every text column takes only the values of a closed list');

-- 2. Who may record.
INSERT INTO ref SELECT 'h1', pg_temp.ask('iva', $$ SELECT app.place_legal_hold('work', 'doc-a', 'Predmet 1/2026') $$);
INSERT INTO ref SELECT 'h2', pg_temp.ask('iva', $$ SELECT app.place_legal_hold('work', 'doc-a', 'Predmet 2/2026') $$);
SELECT is(pg_temp.record(c.actor, 'h1', 'private_note', 'student_privacy', '2026-11-20'), c.result,
  format('%s records a withheld item: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('lea', 'ZD404: not found'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
INSERT INTO ref SELECT 'w1', pg_temp.record('iva', 'h1', 'private_note', 'student_privacy', '2026-11-20');
INSERT INTO ref SELECT 'w2', pg_temp.record('boris', 'h1', 'other_student_material', 'other_person_rights', '2026-11-02');
SELECT ok((SELECT bool_and(val ~ '^[0-9a-f-]{36}$') FROM ref WHERE name IN ('w1', 'w2')),
  'both administrators of the institution record an item, the one who placed the hold too');
SELECT is(pg_temp.record('iva', 'nobody', 'private_note', 'student_privacy', '2026-11-20'), 'ZD404: not found',
  'an unknown hold is not found');

-- 3. What is refused: anything outside the closed lists, so a text of the work too.
SELECT is(pg_temp.record('iva', 'h1', c.t, c.b, c.d), 'ZD422: invalid input', format('%s is refused', c.what))
FROM (VALUES
  ('a sentence of the work as the kind', 'Izmišljena rečenica rada.', 'student_privacy', '2026-11-20'),
  ('a sentence of the work as the basis', 'private_note', 'Izmišljena rečenica rada.', '2026-11-20'),
  ('an empty kind', '', 'student_privacy', '2026-11-20'),
  ('no kind', NULL, 'student_privacy', '2026-11-20'),
  ('no basis', 'private_note', NULL, '2026-11-20'),
  ('no date', 'private_note', 'student_privacy', NULL),
  ('a date before 2000', 'private_note', 'student_privacy', '1999-12-31'),
  ('an infinite date', 'private_note', 'student_privacy', 'infinity'),
  ('a date after today', 'private_note', 'student_privacy', ((now() AT TIME ZONE 'Europe/Zagreb')::date + 1)::text)
) AS c (what, t, b, d);
SELECT is(pg_temp.ask('iva', $$ SELECT app.record_withheld_item(NULL, 'private_note', 'student_privacy', '2026-11-20', NULL)::text $$),
  'ZD422: invalid input', 'no hold is refused');
SELECT matches(pg_temp.record('iva', 'h2', 'other', 'institution_rule', (now() AT TIME ZONE 'Europe/Zagreb')::date::text),
  '^[0-9a-f-]{36}$', 'today in Zagreb is accepted');
SELECT is((SELECT count(*)::int FROM evidence.withheld_item), 3, 'a refused record leaves nothing behind');

-- 4. Who sees the items.
SELECT is(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM app.withheld_items(%L)', (SELECT val FROM ref WHERE name = 'h1'))),
  c.result, format('%s lists the withheld items: %s', c.actor, c.result))
FROM (VALUES ('iva', '2'), ('boris', '2'), ('lea', 'ZD404: not found'), ('vesna', 'ZD403: forbidden'),
             ('ana', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated'))
  AS c (actor, result);
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.withheld_items(NULL)'), 'ZD404: not found', 'no hold is not found');
SELECT is(pg_temp.ask('boris', format($$ SELECT string_agg(item_type || ':' || basis || ':' || item_date || ':' || (recorded_by = {iva}::uuid),
                                                           ' ' ORDER BY item_date) FROM app.withheld_items(%L) $$,
  (SELECT val FROM ref WHERE name = 'h1'))),
  'other_student_material:other_person_rights:2026-11-02:false private_note:student_privacy:2026-11-20:true',
  'an item is listed with its kind, basis, date and who recorded it, only under its own hold');

-- 5. The same press of the button is one record; the key with other content is refused.
INSERT INTO ref SELECT 'withheld-key', gen_random_uuid()::text;
INSERT INTO ref SELECT 'w3', pg_temp.record('iva', 'h1', 'adjustment_reason', 'professional_secrecy', '2026-10-05',
  (SELECT val FROM ref WHERE name = 'withheld-key'));
SELECT is(pg_temp.record('iva', 'h1', 'adjustment_reason', 'professional_secrecy', '2026-10-05', (SELECT val FROM ref WHERE name = 'withheld-key')),
  (SELECT val FROM ref WHERE name = 'w3'), 'the repeat returns the first record');
SELECT is((SELECT count(*)::int FROM evidence.withheld_item WHERE item_type = 'adjustment_reason'), 1, 'and adds none');
SELECT matches(pg_temp.record('iva', c.h, 'adjustment_reason', 'professional_secrecy', c.d, (SELECT val FROM ref WHERE name = 'withheld-key')),
  '^ZD409: ', format('the key with %s is a conflict', c.what))
FROM (VALUES ('another date', 'h1', '2026-10-06'), ('another hold', 'h2', '2026-10-05')) AS c (what, h, d);

-- 6. A released hold takes no new item, and what was recorded stays visible.
SELECT is(pg_temp.ask('boris', format($$ SELECT app.release_legal_hold(%L, 'Predmet zatvoren.') IS NOT NULL $$,
  (SELECT val FROM ref WHERE name = 'h1'))), 'true', 'Boris releases the hold');
SELECT is(pg_temp.record('iva', 'h1', 'private_note', 'student_privacy', '2026-11-20'), 'ZD409: already released',
  'nothing is recorded under a released hold');
SELECT is(pg_temp.record('iva', 'h1', 'adjustment_reason', 'professional_secrecy', '2026-10-05', (SELECT val FROM ref WHERE name = 'withheld-key')),
  (SELECT val FROM ref WHERE name = 'w3'), 'a late repeat still returns the first record');
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.withheld_items(%L)', (SELECT val FROM ref WHERE name = 'h1'))),
  '3', 'the items of a released hold are still listed');

-- 7. The record is never changed or removed.
SELECT throws_ok(c.sql, c.code, NULL, format('%s is refused', c.what))
FROM (VALUES
  ('an update', $$ UPDATE evidence.withheld_item SET basis = 'legal_provision' $$, 'ZD403'),
  ('a delete', $$ DELETE FROM evidence.withheld_item $$, 'ZD403'),
  ('a truncate', $$ TRUNCATE evidence.withheld_item $$, 'ZD403')
) AS c (what, sql, code);
SELECT throws_ok($$ INSERT INTO evidence.withheld_item (institution_id, hold_id, item_type, basis, item_date, recorded_by, recorded_at)
  SELECT institution_id, hold_id, 'Izmišljena rečenica rada.', basis, item_date, recorded_by, recorded_at
    FROM evidence.withheld_item LIMIT 1 $$, '23514', NULL, 'the table itself refuses a text as the kind');

SELECT * FROM finish();
ROLLBACK;
