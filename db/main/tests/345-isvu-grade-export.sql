-- NF-N-ISVU-OCJ-SRV: the export of a course's grades to the TRIAL ISVU source in two steps
-- (app.isvu_grade_export_preview and app.isvu_grade_export_confirm). No grade value is ever
-- stored: the table keeps who, which course, how many rows and how many were sent. Only a
-- teacher of the course previews and confirms; an administrator, a student and a teacher of
-- another course are refused (C-23), another institution is not found. All people are the
-- invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.prev(p_actor text, p_course text, p_assignment text, p_ids text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.isvu_grade_export_preview(%s, %s, %s)::text $q$, p_course, p_assignment, p_ids));
$$;

CREATE FUNCTION pg_temp.conf(p_actor text, p_course text, p_export text, p_key text, p_sent text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT app.isvu_grade_export_confirm(%s, %s, %s, %s)::text $q$, p_course, p_export, p_key, p_sent));
$$;

CREATE FUNCTION pg_temp.rows() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM institution.isvu_grade_export $$;

INSERT INTO ref VALUES
  ('key1', '00000000-0000-4000-8000-000000345c01'), ('key2', '00000000-0000-4000-8000-000000345c02'),
  ('key3', '00000000-0000-4000-8000-000000345c03'), ('gone', '00000000-0000-4000-8000-000000345e99'),
  ('old', '00000000-0000-4000-8000-000000345e01'), ('p1', '00000000-0000-4000-8000-000000345b01');

-- Storage: forced RLS under the identity role, no runtime grant, only the two entry points callable.
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          'the export has forced RLS under the identity role')
  FROM pg_class WHERE oid = 'institution.isvu_grade_export'::regclass;
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          'the audit event has forced RLS under the identity role')
  FROM pg_class WHERE oid = 'audit.isvu_grade_export_event'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || t || ':' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                         'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['institution.isvu_grade_export', 'audit.isvu_grade_export_event']) t
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, t, p) $$,
  'runtime roles cannot read or modify either table directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                         'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['app.isvu_grade_export_preview(uuid,uuid,uuid[])',
         'app.isvu_grade_export_confirm(uuid,uuid,uuid,integer)',
         'institution.isvu_grade_export_teacher(uuid)', 'institution.isvu_grade_export_max_rows()',
         'institution.isvu_grade_export_valid_for()', 'institution.refuse_isvu_grade_export_change()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:app.isvu_grade_export_preview(uuid,uuid,uuid[])'),
            ('ductus_app:app.isvu_grade_export_confirm(uuid,uuid,uuid,integer)') $$,
  'only the application role calls the two entry points; the helpers are closed');
SELECT is(
  (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'institution.isvu_grade_export'::regclass AND attnum > 0 AND NOT attisdropped),
  ARRAY['id', 'institution_id', 'course_id', 'assignment_id', 'created_by', 'created_at',
        'expires_at', 'row_count', 'confirmed_by', 'confirmed_at', 'request_key', 'sent_count'],
  'the export table has exactly the expected columns');
SELECT is_empty(
  $$ SELECT table_schema || '.' || table_name || '.' || column_name FROM information_schema.columns
      WHERE (table_schema, table_name) IN (('institution', 'isvu_grade_export'), ('audit', 'isvu_grade_export_event'))
        AND (column_name ILIKE '%grade%' AND column_name NOT IN ('id') AND table_name <> 'isvu_grade_export'
             OR column_name ILIKE '%value%' OR column_name ILIKE '%digest%' OR column_name ILIKE '%hash%') $$,
  'no column holds a grade value or a digest');
SELECT is(
  (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'audit.isvu_grade_export_event'::regclass AND attnum > 0 AND NOT attisdropped),
  ARRAY['id', 'institution_id', 'export_id', 'course_id', 'actor_id', 'sent_count', 'occurred_at'],
  'the audit event has exactly the expected columns');

-- Preview: Vesna, teacher of K1.
SELECT is(pg_temp.rows(), 0::bigint, 'no export before the first preview');
SELECT is(pg_temp.prev('vesna', '{k1}', 'NULL',
    'ARRAY[{ana}, {dora}, {boris}, {marko}, {nobody}]::uuid[]')::jsonb ->> 'outcome', 'previewed',
  'a teacher of the course opens a preview');
SELECT is(pg_temp.rows(), 1::bigint, 'the preview writes one export row');
CREATE TEMP TABLE pv AS
SELECT pg_temp.prev('vesna', '{k1}', 'NULL', 'ARRAY[{ana}, {dora}, {boris}, {marko}, {nobody}]::uuid[]')::jsonb AS r;
GRANT SELECT ON pv TO PUBLIC;
SELECT matches((SELECT r ->> 'export_id' FROM pv), '^[0-9a-f-]{36}$', 'the answer names the export');
SELECT is((SELECT r ->> 'expires_at' FROM pv) > to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), true,
  'the preview expires later than now');
SELECT bag_eq(
  $$ SELECT s ->> 'student_id' || '/' || (s ->> 'identifier') FROM pv, jsonb_array_elements(r -> 'students') s $$,
  $$ SELECT id::text || '/' || lower(name || '@' || faculty || '.example') FROM person WHERE name IN ('ana', 'dora') $$,
  'only the open students of the course come back, with their lower-case identifier');
SELECT is((SELECT count(*) FROM institution.isvu_grade_export WHERE id = (SELECT (r ->> 'export_id')::uuid FROM pv)
            AND course_id = pg_temp.id('k1') AND created_by = pg_temp.id('vesna') AND assignment_id IS NULL
            AND row_count = 5 AND confirmed_at IS NULL), 1::bigint,
  'the row keeps the course, the teacher and the count of the named students, nothing confirmed');
SELECT is(pg_temp.prev('vesna', '{k1}', '{z1}', 'ARRAY[{ana}]::uuid[]')::jsonb ->> 'outcome', 'previewed',
  'a regular assignment of the course is previewed');

-- Refusals write nothing.
CREATE TEMP TABLE before AS SELECT pg_temp.rows() AS n;
GRANT SELECT ON before TO PUBLIC;
SELECT is(pg_temp.prev(actor, '{k1}', 'NULL', 'ARRAY[{ana}]::uuid[]'), code || ': ' || msg,
  actor || ' may not preview K1')
  FROM (VALUES ('marko', 'ZD403', 'forbidden'), ('iva', 'ZD403', 'forbidden'), ('ana', 'ZD403', 'forbidden'),
               ('tomo', 'ZD404', 'not found'), ('petra', 'ZD404', 'not found')) AS a(actor, code, msg);
SELECT matches(pg_temp.prev(actor, '{k1}', 'NULL', 'ARRAY[{ana}]::uuid[]'), '^ZD401', actor || ' has no session')
  FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) AS a(actor);
SELECT is(pg_temp.prev('vesna', '{nobody}', 'NULL', 'ARRAY[{ana}]::uuid[]'), 'ZD404: not found',
  'an unknown course is not found');
SELECT is(pg_temp.rows(), (SELECT n FROM before), 'the refusals write no row');

-- Invalid input.
SELECT is(pg_temp.prev('vesna', '{k1}', 'NULL', bad), 'ZD422: invalid input', 'refused: ' || what)
  FROM (VALUES ('an empty array', 'ARRAY[]::uuid[]'),
               ('duplicate ids', 'ARRAY[{ana}, {ana}]::uuid[]'),
               ('a NULL element', 'ARRAY[{ana}, NULL]::uuid[]'),
               ('a NULL array', 'NULL::uuid[]'),
               ('more than 1000 ids', 'ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 1001))')) AS b(what, bad);
SELECT is(pg_temp.prev('vesna', '{k1}', 'NULL',
    'ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 1000))')::jsonb ->> 'outcome', 'previewed',
  '1000 ids are still accepted');
SELECT is(pg_temp.rows(), (SELECT n FROM before) + 1, 'only the valid 1000-id preview wrote a row');

-- Assignments.
SELECT is(pg_temp.prev('vesna', '{k1}', '{z2}', 'ARRAY[{ana}]::uuid[]'), 'ZD404: not found',
  'an assignment of another course is not found');
SELECT is(pg_temp.prev('vesna', '{k1}', '{nobody}', 'ARRAY[{ana}]::uuid[]'), 'ZD404: not found',
  'an unknown assignment is not found');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
VALUES (pg_temp.id('p1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
VALUES (pg_temp.id('p1'), 1, 'P1', 'Upute za izmišljenu vježbu.', 'essay', now(), now() + interval '30 days',
        'prohibited', '{}', 'basic', true, pg_temp.id('vesna'));
CREATE TEMP TABLE before2 AS SELECT pg_temp.rows() AS n;
SELECT is(pg_temp.prev('vesna', '{k1}', '{p1}', 'ARRAY[{ana}]::uuid[]')::jsonb::text, '{"outcome": "practice_assignment"}',
  'a practice assignment is never exported');
SELECT is(pg_temp.rows(), (SELECT n FROM before2), 'a practice assignment writes no row');

-- Confirm.
SELECT is(pg_temp.conf(actor, '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'),
  'ZD403: forbidden', actor || ' may not confirm the export')
  FROM (VALUES ('marko'), ('iva'), ('ana')) AS a(actor);
SELECT is(pg_temp.conf('marko', '{k2}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'),
  'ZD404: not found', 'the teacher of K2 finds no export of K1 under his course');
SELECT is(pg_temp.conf('vesna', '{k2}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'),
  'ZD403: forbidden', 'a course of another teacher is refused');
SELECT is(pg_temp.conf('vesna', '{k1}', quote_literal('00000000-0000-4000-8000-000000345e99'), '{key1}', '2'),
  'ZD404: not found', 'an unknown export is not found');
SELECT is(pg_temp.conf('tomo', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'),
  'ZD404: not found', 'another institution finds nothing');
SELECT matches(pg_temp.conf('anon', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'), '^ZD401',
  'confirming needs a session');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '6'),
  'ZD422: invalid input', 'more sent than the preview held is refused');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '-1'),
  'ZD422: invalid input', 'a negative count is refused');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), 'NULL', '2'),
  'ZD422: invalid input', 'a missing request key is refused');
SELECT is((SELECT count(*) FROM institution.isvu_grade_export WHERE confirmed_at IS NOT NULL), 0::bigint,
  'the refusals confirmed nothing');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event), 0::bigint, 'the refusals wrote no audit row');

-- A preview that is not held any more counts as expired and writes nothing.
INSERT INTO institution.isvu_grade_export (id, institution_id, course_id, created_by, expires_at, row_count)
SELECT 'ffffffff-0000-4000-8000-000000345001', pg_temp.id('fak_a'), pg_temp.id('k1'), pg_temp.id('vesna'),
       now() + interval '10 minutes', 3;
SELECT is(pg_temp.conf('vesna', '{k1}', quote_literal('ffffffff-0000-4000-8000-000000345001'), '{key3}', 'NULL')::jsonb ->> 'outcome',
  'expired', 'a preview the server no longer holds is expired');
SELECT is((SELECT confirmed_at FROM institution.isvu_grade_export WHERE id = 'ffffffff-0000-4000-8000-000000345001'), NULL,
  'it stays unconfirmed');

-- A preview past its expiry: inserted in the past by the owner role.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.isvu_grade_export (id, institution_id, course_id, created_by, created_at, expires_at, row_count)
VALUES ('ffffffff-0000-4000-8000-000000345002', pg_temp.id('fak_a'), pg_temp.id('k1'), pg_temp.id('vesna'),
        now() - interval '2 hours', now() - interval '1 hour', 3);
RESET ROLE;
SELECT is(pg_temp.conf('vesna', '{k1}', quote_literal('ffffffff-0000-4000-8000-000000345002'), '{key3}', '2')::jsonb ->> 'outcome',
  'expired', 'a preview past its expiry is expired');
SELECT is((SELECT count(*) FROM institution.isvu_grade_export WHERE confirmed_at IS NOT NULL), 0::bigint,
  'an expired preview confirms nothing');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event), 0::bigint, 'an expired preview writes no audit row');

-- The confirmation.
CREATE TEMP TABLE cf AS
SELECT pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2')::jsonb AS r;
GRANT SELECT ON cf TO PUBLIC;
SELECT is((SELECT r ->> 'outcome' FROM cf), 'confirmed', 'the teacher confirms the export');
SELECT is((SELECT (r ->> 'sent_count')::integer FROM cf), 2, 'the answer names how many were sent');
SELECT is((SELECT count(*) FROM institution.isvu_grade_export e, pv
            WHERE e.id = (pv.r ->> 'export_id')::uuid AND e.confirmed_by = pg_temp.id('vesna')
              AND e.request_key = '00000000-0000-4000-8000-000000345c01' AND e.sent_count = 2
              AND e.confirmed_at IS NOT NULL), 1::bigint, 'the row records who confirmed, the key and the count');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event), 1::bigint, 'one audit row');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event ev, pv
            WHERE ev.export_id = (pv.r ->> 'export_id')::uuid AND ev.sent_count = 2
              AND ev.actor_id = pg_temp.id('vesna') AND ev.course_id = pg_temp.id('k1')
              AND ev.institution_id = pg_temp.id('fak_a')), 1::bigint,
  'the audit row names the export, the course, Vesna and the count');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2')::jsonb ->> 'outcome',
  'replayed', 'the same request key replays');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '1')::jsonb ->> 'confirmed_at',
  (SELECT r ->> 'confirmed_at' FROM cf), 'the replay returns the first confirmation time');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '1')::jsonb ->> 'sent_count',
  '2', 'the replay returns the first count');
SELECT is(pg_temp.conf('vesna', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key2}', '2')::jsonb ->> 'outcome',
  'already_confirmed', 'another request key finds it already confirmed');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event), 1::bigint, 'replays write no further audit row');
SELECT is(pg_temp.conf('marko', '{k1}', (SELECT quote_literal(r ->> 'export_id') FROM pv), '{key1}', '2'),
  'ZD403: forbidden', 'a confirmed export is still closed to others');

-- Fixed rows.
SELECT throws_ok(
  $$ UPDATE institution.isvu_grade_export SET sent_count = 1 WHERE request_key IS NOT NULL $$,
  'ZD409', 'isvu grade export is fixed', 'even the owner role cannot change a confirmed row');
SELECT throws_ok(
  $$ UPDATE institution.isvu_grade_export SET row_count = 9 WHERE request_key IS NULL $$,
  'ZD409', 'isvu grade export is fixed', 'nor an unconfirmed row other than by its confirmation');
SELECT throws_ok(
  $$ DELETE FROM institution.isvu_grade_export $$, 'ZD409', 'isvu grade export is fixed', 'nor delete an export');
SELECT throws_ok(
  $$ TRUNCATE institution.isvu_grade_export CASCADE $$, 'ZD409', 'isvu grade export is fixed', 'nor truncate it');
SELECT throws_ok(
  $$ UPDATE audit.isvu_grade_export_event SET sent_count = 1 $$, NULL, NULL, 'an audit row cannot be updated');
SELECT throws_ok(
  $$ DELETE FROM audit.isvu_grade_export_event $$, NULL, NULL, 'an audit row cannot be deleted');
SELECT throws_ok(
  $$ TRUNCATE audit.isvu_grade_export_event $$, NULL, NULL, 'the audit trail cannot be truncated');
SELECT is((SELECT count(*) FROM audit.isvu_grade_export_event), 1::bigint, 'the audit trail is as it was');

SELECT * FROM finish();
ROLLBACK;
