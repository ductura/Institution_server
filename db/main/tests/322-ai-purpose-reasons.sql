-- ED-D-SVRHE-SRV (migration 20261221700000): an assignment version may give a
-- reason for each AI purpose it does not allow, in
-- institution.assignment_version.ai_purpose_reasons. The reasons are part of
-- the notice fingerprint only when there are any; the golden vectors are the
-- same as in server/domain/notice/fingerprint.test.ts (GOLDEN_BASE and
-- GOLDEN_REASONS). Personas of institution.inc; every text is invented.
-- Vesna teaches K1 (Ana and Dora are its students), Marko K2.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- The id or version, or "SQLSTATE: ...". p_reasons is the SQL of the map.
CREATE FUNCTION pg_temp.create_with(p_actor text, p_key text, p_purposes text, p_reasons text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT institution.create_assignment_with_groups({k1}, %L::uuid,
      'Izmišljeni osvrt', 'Izmišljene upute', 'essay', now(), now() + interval '1 day',
      'partially_allowed', %L, 'basic', false, NULL, NULL, 1, false, false, false, '{}'::uuid[], 'text',
      %s)::text
  $q$, p_key, p_purposes, p_reasons))
$$;
CREATE FUNCTION pg_temp.publish_with(p_actor text, p_assignment text, p_expected integer, p_purposes text,
                                     p_reasons text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT institution.publish_assignment_version(%L::uuid, %s,
      'Izmišljeni osvrt', 'Izmišljene upute', 'essay', now(), now() + interval '1 day',
      'partially_allowed', %L, 'basic', false, NULL, NULL, NULL, %s)::text
  $q$, p_assignment, p_expected, p_purposes, p_reasons))
$$;
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.reasons_of(p_assignment text, p_version integer) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT v.ai_purpose_reasons FROM institution.assignment_version v
   WHERE v.assignment_id = p_assignment::uuid AND v.version_no = p_version
$$;

-- 1. The column and its rule. Every version that existed before has '{}',
-- and the CHECK is validated.
SELECT col_type_is('institution', 'assignment_version', 'ai_purpose_reasons', 'jsonb', 'ai_purpose_reasons is jsonb');
SELECT col_not_null('institution', 'assignment_version', 'ai_purpose_reasons', 'ai_purpose_reasons is NOT NULL');
SELECT is((SELECT pg_get_expr(d.adbin, d.adrelid)
             FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = 'institution.assignment_version'::regclass AND a.attname = 'ai_purpose_reasons'),
  '''{}''::jsonb', 'ai_purpose_reasons defaults to {}');
SELECT is((SELECT count(*) FROM institution.assignment_version WHERE ai_purpose_reasons <> '{}'::jsonb), 0::bigint,
  'every version of the fixtures, written as before, has no reasons');
SELECT is((SELECT convalidated FROM pg_constraint
            WHERE conrelid = 'institution.assignment_version'::regclass
              AND conname = 'assignment_version_ai_purpose_reasons_check' AND contype = 'c'),
  true, 'the reasons CHECK exists and is validated');
SELECT is((SELECT count(*) FROM institution.assignment_version v
            WHERE NOT institution.is_ai_purpose_reasons(v.ai_purpose_reasons, v.ai_purposes)), 0::bigint,
  'every stored version satisfies the rule');

-- 2. The rule: what is a map of reasons for the purposes a version allows.
SELECT is(institution.is_ai_purpose_reasons(c.reasons::jsonb, c.purposes::text[]), c.expected, c.why)
FROM (VALUES
  (1, '{}', '{}', true, 'no reasons'),
  (2, '{"translation":"Prijevod je vlastiti rad."}', '{formatting}', true, 'a reason for a purpose not allowed'),
  (3, '{"formatting":"a","proofreading":"b","literature_search":"c","transcription":"d","translation":"e"}', '{}', true,
   'a reason for each of the five purposes when none is allowed'),
  (4, '{"translation":"x"}', NULL, true, 'no purposes is none allowed'),
  (5, json_build_object('translation', repeat('ž', 300))::text, '{}', true, '300 characters'),
  (6, json_build_object('translation', repeat('ž', 301))::text, '{}', false, '301 characters'),
  (7, '{"formatting":"Oblikujte sami."}', '{formatting}', false, 'a reason for an allowed purpose'),
  (8, '{"summarising":"Nije dopušteno."}', '{}', false, 'a key outside the purposes'),
  (9, '{"translation":""}', '{}', false, 'an empty reason'),
  (10, '{"translation":" razlog"}', '{}', false, 'a leading space'),
  (11, '{"translation":"razlog "}', '{}', false, 'a trailing space'),
  (12, '{"translation":"razlog\u00a0"}', '{}', false, 'a trailing no-break space'),
  (13, '{"translation":"red\nred"}', '{}', false, 'a line feed'),
  (14, '{"translation":"a\u200bb"}', '{}', false, 'a zero-width space'),
  (15, '{"translation":"Z\u030c"}', '{}', false, 'a decomposed letter (not NFC)'),
  (16, '{"translation":1}', '{}', false, 'a number'),
  (17, '{"translation":null}', '{}', false, 'null'),
  (18, '{"translation":["a"]}', '{}', false, 'an array'),
  (19, '[]', '{}', false, 'an array instead of a map'),
  (20, '"razlog"', '{}', false, 'a string instead of a map'),
  (21, 'null', '{}', false, 'JSON null instead of a map')
) AS c (n, reasons, purposes, expected, why)
ORDER BY c.n;
SELECT is(institution.is_ai_purpose_reasons(NULL, '{}'), false, 'SQL NULL is not a map');

-- 3. The fingerprint: the golden vector with reasons is the TS mirror's, and
-- no reasons, {} or NULL, is the fingerprint of the 11 arguments.
SET LOCAL TimeZone TO 'UTC';
SELECT is(
  institution.notice_fingerprint(1, 'Osvrt na zadani ulomak', 'Napišite osvrt na zadani ulomak.', 'essay',
    '2026-11-10T08:00:00.000Z', '2026-11-24T22:59:00.000Z', 'partially_allowed',
    '{proofreading,formatting,proofreading}', 'basic', 800, 1200,
    jsonb_build_object('translation', E'Prijevod je vlastiti rad: "bez alata" \\ ž.',
                       'literature_search', 'Izvore tražite samostalno u knjižnici.')),
  '55c4bd44eccc0e80a3059fdab36c26ce275b07c68a03139be64fbfcd73d04d38',
  'the golden vector with reasons (GOLDEN_REASONS)'
);
SELECT is(
  encode(sha256(convert_to('ductus-notice-fingerprint-v1' || E'\n'
    || '{"aiPolicy":"partially_allowed","aiPurposeReasons":{"literature_search":"Izvore tražite samostalno u knjižnici.",'
    || '"translation":"Prijevod je vlastiti rad: \"bez alata\" \\ ž."},"aiPurposes":["formatting","proofreading"],'
    || '"dueAt":"2026-11-24T22:59:00.000Z","evidenceProfile":"basic","instructions":"Napišite osvrt na zadani ulomak.",'
    || '"opensAt":"2026-11-10T08:00:00.000Z","templateVersion":1,"title":"Osvrt na zadani ulomak","wordMax":1200,'
    || '"wordMin":800,"workType":"essay"}', 'UTF8')), 'hex'),
  '55c4bd44eccc0e80a3059fdab36c26ce275b07c68a03139be64fbfcd73d04d38',
  'GOLDEN_REASONS is sha256 of the prefix, a line feed and the JCS text, the reasons between aiPolicy and aiPurposes'
);
SELECT is(
  institution.notice_fingerprint(1, 'Osvrt na zadani ulomak', 'Napišite osvrt na zadani ulomak.', 'essay',
    '2026-11-10T08:00:00.000Z', '2026-11-24T22:59:00.000Z', 'partially_allowed',
    '{proofreading,formatting,proofreading}', 'basic', 800, 1200, r.reasons),
  '46887c60a041c0c4d9b03a87bc255037fd18a8d15eaf276aefd7c3e4877baf2d',
  'reasons ' || coalesce(r.reasons::text, 'NULL') || ' give GOLDEN_BASE'
)
FROM (VALUES (1, '{}'::jsonb), (2, NULL::jsonb)) AS r (n, reasons)
ORDER BY r.n;
SELECT is(
  institution.notice_fingerprint(2, 'Kratki rad', E'Redak 1\r\nRedak\t2 "citat" \\ ž 😀', 'master_thesis',
    '2027-01-01T00:00:00.000Z', '2027-01-31T23:59:59.999Z', 'prohibited', '{translation}', 'extended',
    NULL, NULL, '{}'::jsonb),
  'ed1f97681a3e115bced99beb26d683f5ed57b59bb3c420602671894db0582c1d',
  '{} keeps GOLDEN_EDGE'
);
SELECT is(
  institution.notice_fingerprint(1, 't', 'u', 'essay', '2026-11-10 00:00Z', '2026-11-24 00:00Z', 'prohibited', '{}',
    'basic', NULL, NULL, '{"translation":"a","formatting":"b"}'),
  institution.notice_fingerprint(1, 't', 'u', 'essay', '2026-11-10 00:00Z', '2026-11-24 00:00Z', 'prohibited', '{}',
    'basic', NULL, NULL, '{"formatting":"b","translation":"a"}'),
  'the order of the reasons does not matter'
);
SELECT isnt(
  institution.notice_fingerprint(1, 't', 'u', 'essay', '2026-11-10 00:00Z', '2026-11-24 00:00Z', 'prohibited', '{}',
    'basic', NULL, NULL, '{"translation":"a"}'),
  institution.notice_fingerprint(1, 't', 'u', 'essay', '2026-11-10 00:00Z', '2026-11-24 00:00Z', 'prohibited', '{}',
    'basic', NULL, NULL, '{"translation":"b"}'),
  'another reason is another notice'
);

-- 4. The writers: a valid map is stored, an invalid one is ZD422 and writes
-- nothing, a replay with other reasons is ZD409.
INSERT INTO ref SELECT 'zr', pg_temp.create_with('vesna', '00000000-0000-4000-8000-00000000e321', '{formatting}',
  $$'{"translation":"Prijevod je vlastiti rad."}'::jsonb$$);
SELECT matches(pg_temp.val('zr'), '^[0-9a-f-]{36}$', 'Vesna creates an assignment with a reason');
SELECT is(pg_temp.reasons_of(pg_temp.val('zr'), 1), '{"translation":"Prijevod je vlastiti rad."}'::jsonb,
  'version 1 holds the reason');
SELECT is(pg_temp.create_with('vesna', '00000000-0000-4000-8000-00000000e321', '{formatting}',
  $$'{"translation":"Prijevod je vlastiti rad."}'::jsonb$$), pg_temp.val('zr'),
  'a replay with the same reasons returns the same assignment');
SELECT is(pg_temp.create_with('vesna', '00000000-0000-4000-8000-00000000e321', '{formatting}',
  $$'{"translation":"Drugi razlog."}'::jsonb$$), 'ZD409: conflict', 'a replay with another reason is ZD409');
SELECT is(pg_temp.create_with('vesna', '00000000-0000-4000-8000-00000000e321', '{formatting}', $$'{}'::jsonb$$),
  'ZD409: conflict', 'a replay without the reason is ZD409');
CREATE TEMP TABLE before_refusals AS SELECT count(*) AS n FROM institution.assignment_version;
SELECT is(pg_temp.create_with('vesna', c.key, '{formatting}', c.reasons), 'ZD422: invalid input', 'creation: ' || c.why)
FROM (VALUES
  (1, '00000000-0000-4000-8000-00000000e322', $$'{"formatting":"Oblikujte sami."}'::jsonb$$, 'a reason for an allowed purpose'),
  (2, '00000000-0000-4000-8000-00000000e323', $$'{"summarising":"Ne."}'::jsonb$$, 'an unknown key'),
  (3, '00000000-0000-4000-8000-00000000e324', $$jsonb_build_object('translation', repeat('a', 301))$$, '301 characters'),
  (4, '00000000-0000-4000-8000-00000000e325', $$'{"translation":""}'::jsonb$$, 'an empty reason'),
  (5, '00000000-0000-4000-8000-00000000e326', 'NULL', 'no map at all')
) AS c (n, key, reasons, why)
ORDER BY c.n;
SELECT is(pg_temp.publish_with('vesna', pg_temp.val('zr'), 1, '{formatting}', $$'{"formatting":"x"}'::jsonb$$),
  'ZD422: invalid input', 'a version with a reason for an allowed purpose is ZD422');
SELECT is((SELECT count(*) FROM institution.assignment_version), (SELECT n FROM before_refusals),
  'the refused calls wrote no version');
SELECT is(pg_temp.publish_with('vesna', pg_temp.val('zr'), 1, '{}',
  $$'{"formatting":"Oblikovanje je dio ocjene.","translation":"Prijevod je vlastiti rad."}'::jsonb$$), '2',
  'Vesna publishes version 2 with a reason for each purpose it no longer allows');
SELECT is(pg_temp.reasons_of(pg_temp.val('zr'), 2),
  '{"formatting":"Oblikovanje je dio ocjene.","translation":"Prijevod je vlastiti rad."}'::jsonb,
  'version 2 holds its reasons and version 1 keeps its own');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT institution.publish_assignment_version(%L::uuid, 2,
      'Izmišljeni osvrt', 'Izmišljene upute', 'essay', now(), now() + interval '1 day',
      'partially_allowed', '{}', 'basic', false, NULL, NULL)::text $q$, pg_temp.val('zr'))), '3',
  'the earlier signature still publishes, without reasons');
SELECT is(pg_temp.reasons_of(pg_temp.val('zr'), 3), '{}'::jsonb, 'and its version has none');
SELECT is(pg_temp.publish_with('marko', pg_temp.val('zr'), 3, '{}', $$'{}'::jsonb$$), 'ZD403: forbidden',
  'a teacher of K2 cannot publish, with or without reasons');

-- 5. The acknowledgment hashes the stored reasons.
SELECT is(pg_temp.publish_with('vesna', pg_temp.val('zr'), 3, '{}', $$'{"translation":"Prijevod je vlastiti rad."}'::jsonb$$),
  '4', 'Vesna publishes version 4 with a reason');
SELECT matches(pg_temp.ask('ana', format('SELECT institution.acknowledge_notice(%L::uuid, 4, 1)::text', pg_temp.val('zr'))),
  '^[0-9]{4}-', 'Ana acknowledges version 4');
SELECT is((SELECT n.notice_fingerprint FROM institution.notice_acknowledgment n
            WHERE n.assignment_id = pg_temp.val('zr')::uuid AND n.version_no = 4 AND n.student_id = pg_temp.id('ana')),
  (SELECT institution.notice_fingerprint(1, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
            v.ai_purposes, v.evidence_profile, v.word_min, v.word_max, v.ai_purpose_reasons)
     FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.val('zr')::uuid AND v.version_no = 4),
  'the stored fingerprint is that of the version with its reasons');
SELECT isnt((SELECT n.notice_fingerprint FROM institution.notice_acknowledgment n
              WHERE n.assignment_id = pg_temp.val('zr')::uuid AND n.version_no = 4 AND n.student_id = pg_temp.id('ana')),
  (SELECT institution.notice_fingerprint(1, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
            v.ai_purposes, v.evidence_profile, v.word_min, v.word_max)
     FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.val('zr')::uuid AND v.version_no = 4),
  'and not that of the version without them');

-- 6. A version stays immutable: the owner role cannot change its reasons.
SELECT matches(pg_temp.ask_as('ductus_identity', 'anon', format(
  $q$ UPDATE institution.assignment_version SET ai_purpose_reasons = '{}' WHERE assignment_id = %L::uuid $q$,
  pg_temp.val('zr'))), '^ZD403: ', 'the reasons of a version cannot be changed');
SELECT matches(pg_temp.ask('vesna', format(
  $q$ UPDATE institution.assignment_version SET ai_purpose_reasons = '{}' WHERE assignment_id = %L::uuid $q$,
  pg_temp.val('zr'))), '^42501: ', 'ductus_app cannot write the reasons');

-- 7. No access change. The new overloads have the grant of the ones they
-- extend; the rule and the 12-argument fingerprint are no client's.
SELECT ok(has_function_privilege('ductus_app', p.fn, 'EXECUTE') AND NOT has_function_privilege('public', p.fn, 'EXECUTE')
          AND (SELECT prosecdef FROM pg_proc WHERE oid = p.fn::regprocedure),
  'ductus_app and not PUBLIC executes ' || p.fn || ', SECURITY DEFINER')
FROM (VALUES
  (1, 'institution.create_assignment(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,jsonb)'),
  (2, 'institution.create_assignment_with_groups(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,uuid[],text,jsonb)'),
  (3, 'institution.publish_assignment_version(uuid,integer,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,text,jsonb)'),
  (4, 'institution.create_assignment(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean)'),
  (5, 'institution.create_assignment_with_groups(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,uuid[],text)'),
  (6, 'institution.publish_assignment_version(uuid,integer,text,text,text,timestamptz,timestamptz,text,text[],text,boolean,integer,integer,text)'),
  (7, 'institution.acknowledge_notice(uuid,integer,integer)')
) AS p (n, fn)
ORDER BY p.n;
SELECT ok(NOT has_function_privilege(r.role, p.fn, 'EXECUTE'), r.role || ' does not execute ' || p.fn)
FROM (VALUES
  (1, 'institution.is_ai_purpose_reasons(jsonb,text[])'),
  (2, 'institution.notice_fingerprint(integer,text,text,text,timestamptz,timestamptz,text,text[],text,integer,integer,jsonb)')
) AS p (n, fn),
(VALUES (1, 'ductus_app'), (2, 'public')) AS r (m, role)
ORDER BY p.n, r.m;
SELECT ok(NOT has_column_privilege('ductus_app', 'institution.assignment_version', 'ai_purpose_reasons', 'INSERT')
          AND NOT has_column_privilege('ductus_app', 'institution.assignment_version', 'ai_purpose_reasons', 'UPDATE'),
  'ductus_app writes the column only through the RPCs');
SELECT ok(has_column_privilege('ductus_app', 'institution.assignment_version', 'ai_purpose_reasons', 'SELECT'),
  'ductus_app reads the column under the row security of the table');

SELECT * FROM finish();
ROLLBACK;
