-- R-11: app.read_replay_drawing_versions places each version of the drawings of
-- a work after the last segment received before it, for the student of the work
-- and its reader, for nobody else. Persons of institution.inc, doc-a of
-- evidence-acceptance.inc (Ana on Z1 of K1, teacher Vesna). Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
ALTER TABLE institution.assignment ALTER COLUMN notice_template_version SET DEFAULT 4;
\ir fixtures/evidence-acceptance.inc
-- As in 508: the team below needs the notice of template 4 acknowledged.
DELETE FROM institution.notice_acknowledgment
 WHERE assignment_id = pg_temp.id('z1') AND notice_binding = 'legacy_unverified';
SELECT no_plan();
SELECT is(pg_temp.ask(w, 'SELECT ''ok'' FROM institution.acknowledge_notice({z1}, 2, 4)'), 'ok', 'fixture: ' || w || ' acknowledges the notice')
  FROM unnest(ARRAY['ana', 'dora']) w;

CREATE FUNCTION pg_temp.body(p_n integer) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('schemaVersion',5,'content',jsonb_build_array('tekst ' || p_n))::text
$$;
CREATE FUNCTION pg_temp.commit(p_actor text, p_n integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'r-' || p_n, p_n - 1, pg_temp.sha(CASE WHEN p_n = 1 THEN repeat('a', 64) ELSE pg_temp.body(p_n - 1) END),
    pg_temp.sha(pg_temp.body(p_n)),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-' || p_n, p_n, p_n, 1, repeat(p_n::text, 64),
                       CASE WHEN p_n > 1 THEN repeat((p_n - 1)::text, 64) END)::text,
    repeat(p_n::text, 64), 'synthetic://pkg-a/r-' || p_n, pg_temp.body(p_n)))
$$;
CREATE FUNCTION pg_temp.add(p_actor text, p_letter text, p_title text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT bool_or(created)::text FROM institution.add_work_drawing({z1}, %L, NULL, %L, %L, 4096, %L, %L, %L, 1024, %L, %L)',
    p_title, 'tlocrt.dwg', 'image/vnd.dwg', repeat(p_letter, 64), 'crtezi/' || p_letter, 'application/pdf', repeat('0', 64), 'crtezi/p' || p_letter))
$$;
CREATE FUNCTION pg_temp.next(p_title text, p_expected integer, p_letter text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT bool_or(created)::text FROM institution.add_work_drawing_version(%L, %s, %L, %L, %L, 4096, %L, %L, %L, 1024, %L, %L)',
    (SELECT id FROM institution.work_drawing WHERE title = p_title), p_expected, 'Izmjena ' || p_letter, 'tlocrt.dwg', 'image/vnd.dwg',
    repeat(p_letter, 64), 'crtezi/' || p_letter, 'application/pdf', repeat('0', 64), 'crtezi/p' || p_letter))
$$;
-- "first digit of the segment>title v version" in order, '-' before the first segment, or the refusal.
CREATE FUNCTION pg_temp.places(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END FROM (SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(coalesce(left(after_segment_hash, 1), ''-'') || ''>'' || title || '' v'' || version, '','' ORDER BY place_no), ''none'')
       FROM app.read_replay_drawing_versions(%L)', p_document)) AS r) x
$$;
-- Everything in this test is received in one transaction, whose now() stands
-- still: the minute of a segment and of a version is set here.
CREATE FUNCTION pg_temp.at_minute(p_segment integer, p_minute integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE evidence.receipt SET created_at = timestamptz '2026-10-14 10:00Z' + make_interval(mins => p_minute)
   WHERE segment_id = 'seg-' || p_segment;
  SET LOCAL session_replication_role = origin;
END $$;
CREATE FUNCTION pg_temp.drawn_at(p_letter text, p_minute integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE evidence.work_drawing_record SET recorded_at = timestamptz '2026-10-14 10:00Z' + make_interval(mins => p_minute)
   WHERE sha256 = repeat(p_letter, 64);
  SET LOCAL session_replication_role = origin;
END $$;

-- 0. Catalogue.
SELECT is((SELECT string_agg(format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig)), ' ' ORDER BY proname)
    FROM pg_proc WHERE oid = ANY (ARRAY['app.read_replay_drawing_versions(text)', 'app.replay_drawing_places(text,text[])']::regprocedure[])),
  'ductus_identity|t|s|t ductus_evidence|t|s|t', 'the reader is the identity owner''s and its helper the evidence owner''s, both definers');
SELECT is_empty($$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                     'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) r
    CROSS JOIN (VALUES ('app.read_replay_drawing_versions(text)', 'ductus_app', 'ductus_identity'),
                       ('app.replay_drawing_places(text,text[])', 'ductus_identity', 'ductus_evidence')) x (f, caller, owner)
    WHERE has_function_privilege(r, f, 'EXECUTE') <> (r IN (caller, owner)) $$,
  'only the application calls the reader, only the identity owner its helper');
SELECT ok(NOT has_schema_privilege(r, 'app', 'CREATE'), 'no CREATE is left on app for ' || r)
  FROM unnest(ARRAY['ductus_identity', 'ductus_evidence']) AS o (r);
SELECT is(pg_get_function_result('app.read_replay_drawing_versions(text)'::regprocedure),
  'TABLE(place_no bigint, after_segment_hash text, drawing_id uuid, version_id uuid, title text, version integer, summary text, preview_media_type text, preview_byte_size integer, preview_sha256 text)',
  'the answer has no time, no storage reference and no author');

-- 1. The place.
SELECT is(pg_temp.places('ana'), 'none', 'a work without drawings has none');
SELECT is(pg_temp.add('ana', 'a', 'Tlocrt'), 'true', 'fixture: a drawing before the first segment');
SELECT is(pg_temp.places('ana'), '->Tlocrt v1', 'a record without a segment places it before the first one');
SELECT is(pg_temp.commit('ana', n), 'reserved', 'fixture: segment ' || n) FROM generate_series(1, 3) n;
SELECT is(pg_temp.next('Tlocrt', 1, 'b'), 'true', 'fixture: version 2');
SELECT is(pg_temp.add('ana', 'c', 'Presjek'), 'true', 'fixture: another drawing');
SELECT is(pg_temp.next('Tlocrt', 2, 'd'), 'true', 'fixture: version 3');
SELECT pg_temp.at_minute(1, 10), pg_temp.at_minute(2, 20), pg_temp.at_minute(3, 30);
SELECT pg_temp.drawn_at('a', 5), pg_temp.drawn_at('b', 15), pg_temp.drawn_at('c', 16), pg_temp.drawn_at('d', 40);
SELECT is(pg_temp.places(w), '->Tlocrt v1,1>Tlocrt v2,1>Presjek v1,3>Tlocrt v3',
  w || ' reads each version after the last segment received before it, in the order they were recorded')
  FROM unnest(ARRAY['ana']) w;
SELECT is(pg_temp.places('vesna'), 'ZD403', 'the teacher cannot replay private drawings');
SELECT pg_temp.drawn_at('b', 20);
SELECT is(pg_temp.places('ana'), '->Tlocrt v1,1>Presjek v1,2>Tlocrt v2,3>Tlocrt v3', 'the same instant comes after the segment');
SELECT pg_temp.drawn_at('b', 15);
SELECT pg_temp.at_minute(1, 20), pg_temp.at_minute(2, 10);
SELECT is(pg_temp.places('ana'), '->Tlocrt v1,2>Tlocrt v2,2>Presjek v1,3>Tlocrt v3',
  'the last segment is the last in the chain, never one before it');
SELECT pg_temp.at_minute(1, 10), pg_temp.at_minute(2, 20);
SELECT is(pg_temp.ask('ana', $$ SELECT concat_ws('|', summary, preview_media_type, preview_byte_size, preview_sha256 = repeat('0', 64))
    FROM app.read_replay_drawing_versions('doc-a') WHERE place_no = 2 $$),
  'Izmjena b|application/pdf|1024|t', 'with the summary and the image shown for the version');
SELECT set_eq(format('SELECT unnest(string_to_array(%L, '',''))', pg_temp.ask('ana', $$ SELECT string_agg(drawing_id || '/' || version_id, ',') FROM app.read_replay_drawing_versions('doc-a') $$)),
  $$ SELECT drawing_id || '/' || id FROM institution.work_drawing_version $$, 'under the ids the routes of the drawings read');

-- 2. Relations: every refusal is ZD403, never an empty answer.
SELECT is(pg_temp.places(x.who, x.doc), x.expected, format('%s on %s: %s', x.who, x.doc, x.expected))
FROM (VALUES ('dora', 'doc-a', 'ZD403'), ('boris', 'doc-a', 'ZD403'), ('marko', 'doc-a', 'ZD403'), ('nina', 'doc-a', 'ZD403'),
             ('iva', 'doc-a', 'ZD403'), ('lea', 'doc-a', 'ZD403'), ('petra', 'doc-a', 'ZD403'), ('tomo', 'doc-a', 'ZD403'),
             ('ana', 'doc-b', 'ZD403'), ('ana', 'nema', 'ZD403'), ('ana', '', 'ZD403'), ('tomo', 'doc-b', 'none'),
             ('anon', 'doc-a', 'ZD401'), ('expired', 'doc-a', 'ZD401')) AS x (who, doc, expected);
SELECT is(substr(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.read_replay_drawing_versions(NULL)'), 1, 5), 'ZD403', 'no document: refused');
SELECT is(pg_temp.add('dora', 'e', 'Dorin crtež'), 'true', 'fixture: Dora draws for her own work on the same assignment');
SELECT is(pg_temp.places('ana'), '->Tlocrt v1,1>Tlocrt v2,1>Presjek v1,3>Tlocrt v3', 'a drawing of another work is not in it');

SAVEPOINT team;
-- 3. A co-member replays the shared document, but the drawings are the holder's:
-- what the routes of the drawings refuse is not listed here either.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.ask('ana', $$ SELECT 'ok' FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'fixture: Ana creates a team');
SELECT is(pg_temp.ask('dora', format($$ SELECT 'ok' FROM app.team_action({z1}, 'join', %L) $$,
    (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))), 'ok', 'fixture: Dora joins it');
SELECT is(pg_temp.places('dora'), 'ZD403', 'a co-member does not read the drawings of the holder');
SELECT is(pg_temp.places('ana'), '->Tlocrt v1,1>Tlocrt v2,1>Presjek v1,3>Tlocrt v3', 'the holder still does');
ROLLBACK TO SAVEPOINT team;

-- 4. A submission changes nothing and no version comes behind it.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested', 'fixture: revision 3 is requested');
SELECT is(pg_temp.places('vesna'), 'ZD403', 'a request alone is not a recorded submission');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)', q.id, q.content_hash)),
          'recorded', 'fixture: revision 3 is recorded')
  FROM evidence.submission_request q WHERE q.document_id = 'doc-a';
SELECT is(pg_temp.places('ana'), '->Tlocrt v1,1>Tlocrt v2,1>Presjek v1,3>Tlocrt v3', 'the owner keeps the entire drawing history');
SELECT is(pg_temp.places('vesna'), '1>Presjek v1,3>Tlocrt v3', 'the teacher sees only the submitted versions, at their original positions');
SELECT is(substr(pg_temp.next('Tlocrt', 3, 'f'), 1, 5), 'ZD423', 'and no version is added');

-- An overlapping upload can commit after the request, with the same original
-- bytes, file name and number but a different preview. It was never selected.
WITH extra AS (
  INSERT INTO institution.work_drawing (institution_id, assignment_id, student_id, title)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'Privatno')
  RETURNING *
), version_row AS (
  INSERT INTO institution.work_drawing_version
    (drawing_id, institution_id, version, author_id, file_name, media_type, byte_size, sha256,
     storage_ref, preview_media_type, preview_byte_size, preview_sha256, preview_storage_ref)
  SELECT id, institution_id, 1, student_id, 'tlocrt.dwg', 'image/vnd.dwg', 4096, repeat('c',64),
         'crtezi/private', 'application/pdf', 1024, repeat('9',64), 'crtezi/p-private' FROM extra
  RETURNING *
)
INSERT INTO evidence.work_drawing_record
  (version_id, institution_id, principal_id, assignment_id, drawing_id, version, sha256, preview_sha256, recorded_at)
SELECT id, institution_id, author_id, pg_temp.id('z1'), drawing_id, version, sha256, preview_sha256,
       timestamptz '2026-10-14 10:17Z' FROM version_row;
SELECT matches(pg_temp.places('ana'), 'Privatno', 'the other preview exists for the owner');
SELECT doesnt_match(pg_temp.places('vesna'), 'Privatno', 'the manifest does not authorize an overlapping upload');
SELECT is(pg_temp.ask('vesna',format('SELECT version::text FROM institution.read_work_drawing_version(%L)',
  (SELECT id FROM institution.work_drawing_version WHERE storage_ref='crtezi/private'))),
  'ZD403: forbidden', 'knowing the id of the overlapping upload does not open its file');

SELECT is(pg_temp.places('vesna'), '1>Presjek v1,3>Tlocrt v3', 'the UUID snapshot preserves access to the actual submission');
-- Recreate a pre-upgrade fixture. The matching original committed between
-- the click and manifest capture. The other transaction became visible later.
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_request_contents SET drawing_version_ids = NULL;
UPDATE evidence.work_drawing_record SET recorded_at = clock_timestamp() + interval '1 minute'
 WHERE version_id = (SELECT id FROM institution.work_drawing_version WHERE storage_ref='crtezi/c');
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.places('vesna'), '3>Tlocrt v3', 'a legacy ambiguity closes both copies but preserves unrelated drawings');
SELECT is(pg_temp.ask('vesna',format('SELECT version::text FROM institution.read_work_drawing_version(%L)',
  (SELECT id FROM institution.work_drawing_version WHERE storage_ref='crtezi/private'))),
  'ZD403: forbidden', 'legacy access never guesses from upload times');

SELECT * FROM finish();
ROLLBACK;
