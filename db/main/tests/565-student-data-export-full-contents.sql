-- TEH-140: what the person's own export reads beside the submitted texts.
-- Ana of fak-a submitted Z1 (doc-a) at revision 2, kept revision 1 of it and
-- saved a revision 3 later; she saved three versions of Z2 (doc-a2) and never
-- submitted it. She added a picture, a drawing with two versions and a data
-- set with two descriptions; Dora added one of each. The reads give Ana hers,
-- only while her own export is approved, and no history of a team's shared
-- document. Every person, text and file is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE due AS
SELECT (SELECT due_at FROM institution.assignment_version
         WHERE assignment_id = pg_temp.id('z1') AND version_no = 2) AS z1_due;
GRANT SELECT ON due TO PUBLIC;
CREATE TEMP TABLE saved (doc text, revision bigint, body text, at timestamptz);
GRANT SELECT ON saved TO PUBLIC;
INSERT INTO saved VALUES
  ('doc-a', 1, 'Prva Z1', '2026-11-01 10:00:41.123Z'), ('doc-a', 2, 'Predana Z1', '2026-11-02 10:00:59.999Z'),
  ('doc-a', 3, 'Kasnija Z1', '2026-11-03 10:00:00Z'),
  ('doc-a2', 1, 'Prva Z2', '2026-11-04 10:00:07Z'), ('doc-a2', 2, 'Druga Z2', '2026-11-05 10:00:07Z'),
  ('doc-a2', 3, 'Treća Z2', '2026-11-06 10:00:07Z');

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a2', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a2', pg_temp.id('fak_a'), 'project-a2', pg_temp.id('ana'), pg_temp.sha(repeat('e', 64)));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a2', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), pg_temp.sha(repeat('e', 64))
UNION ALL
SELECT s.doc, pg_temp.id('fak_a'), s.revision, s.revision - 1, pg_temp.id('ana'), pg_temp.sha(s.body) FROM saved s;
-- The seal writes the time of a snapshot; these need a known one.
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT s.doc, pg_temp.id('fak_a'), s.revision, s.body, pg_temp.sha(s.body), s.at FROM saved s;
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.revision_point (document_id, institution_id, revision, name, principal_id)
VALUES ('doc-a2', pg_temp.id('fak_a'), 1, 'Izmišljena točka', pg_temp.id('ana'));
INSERT INTO evidence.revision_restore (document_id, institution_id, revision, restored_from_revision, principal_id)
VALUES ('doc-a2', pg_temp.id('fak_a'), 3, 1, pg_temp.id('ana'));
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
SELECT '00000000-0000-4000-8000-0000000005a1'::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
       pg_temp.id('ana'), 2, pg_temp.sha('Predana Z1'), due.z1_due - interval '1 day' FROM due;
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                 revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, due.z1_due, q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q, due WHERE q.id = '00000000-0000-4000-8000-0000000005a1';
RESET ROLE;

INSERT INTO institution.work_attachment (id, institution_id, assignment_id, student_id, media_type, byte_size, sha256,
                                         pixel_width, pixel_height, storage_ref)
VALUES ('00000000-0000-4000-8000-0000000005b1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'),
        'image/png', 11, repeat('1', 64), 3, 2, 'slika-ana'),
       ('00000000-0000-4000-8000-0000000005b2', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'),
        'image/png', 12, repeat('2', 64), 3, 2, 'slika-dora');
INSERT INTO institution.work_drawing (id, institution_id, assignment_id, student_id, title)
VALUES ('00000000-0000-4000-8000-0000000005c1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'Presjek'),
       ('00000000-0000-4000-8000-0000000005c2', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'Tlocrt');
INSERT INTO institution.work_drawing_version (drawing_id, institution_id, version, summary, author_id, file_name,
                                              media_type, byte_size, sha256, storage_ref, preview_media_type,
                                              preview_byte_size, preview_sha256, preview_storage_ref, created_at)
SELECT ('00000000-0000-4000-8000-0000000005c' || v.d)::uuid, pg_temp.id('fak_a'), v.n, v.summary, pg_temp.id(v.who),
       v.file, v.type, 20 + v.n, repeat('3', 64), v.ref, v.ptype, v.psize, repeat(v.psha, 64), v.pref,
       '2026-11-07 09:30:45.5Z'
  FROM (VALUES (1, 1, NULL, 'ana', 'presjek.png', 'image/png', 'crtez-1', 'image/png', 21, '3', 'crtez-1'),
               (1, 2, 'Dopuna.', 'ana', 'presjek.dwg', 'image/vnd.dwg', 'crtez-2', 'application/pdf', 9, '4', 'prikaz-2'),
               (2, 1, NULL, 'dora', 'tlocrt.png', 'image/png', 'crtez-d', 'image/png', 21, '3', 'crtez-d')
       ) AS v (d, n, summary, who, file, type, ref, ptype, psize, psha, pref);
INSERT INTO institution.research_attachment (id, institution_id, assignment_id, student_id, kind, file_name, media_type,
                                             byte_size, sha256, storage_ref)
VALUES ('00000000-0000-4000-8000-0000000005d1', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana'), 'dataset',
        'mjerenja.csv', 'text/csv', 31, repeat('5', 64), 'skup-ana'),
       ('00000000-0000-4000-8000-0000000005d2', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('dora'), 'dataset',
        'dora.csv', 'text/csv', 32, repeat('6', 64), 'skup-dora');
INSERT INTO institution.research_attachment_version (attachment_id, version, institution_id, title, authors, year,
                                                     included, recorded_at)
VALUES ('00000000-0000-4000-8000-0000000005d1', 1, pg_temp.id('fak_a'), 'Mjerenja', ARRAY['Ana Izmišljena'], 2026, true,
        '2026-11-08 09:30:45Z'),
       ('00000000-0000-4000-8000-0000000005d1', 2, pg_temp.id('fak_a'), 'Mjerenja, dopuna', ARRAY['Ana Izmišljena'], 2026,
        false, '2026-11-09 09:30:45Z'),
       ('00000000-0000-4000-8000-0000000005d2', 1, pg_temp.id('fak_a'), 'Dorina', ARRAY['Dora Izmišljena'], 2026, true,
        '2026-11-08 09:30:45Z');
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION pg_temp.work(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
CREATE FUNCTION pg_temp.versions(p_export text, p_bytes bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.work(format($q$ SELECT string_agg(concat_ws(' ', document_id, revision, coalesce(body, '-')), ', '
                                                   ORDER BY document_id, revision)
                                   FROM app.worker_own_student_data_export_versions(%L, %s) $q$, p_export, p_bytes))
$$;

INSERT INTO ref VALUES ('own', pg_temp.ask('ana',
  $$ SELECT app.request_own_student_data_export(sha256('izmisljeni-token-565'::bytea))::text $$));
SELECT matches((SELECT val FROM ref WHERE name = 'own'), '^[0-9a-f-]{36}$', 'Ana asks for her own export');

-- 1. The files, hers alone.
SELECT is(pg_temp.work(format($$ SELECT string_agg(concat_ws(' ', right(attachment_id::text, 3), media_type, byte_size,
    left(sha256, 1), pixel_width, pixel_height, storage_ref), ', ')
      FROM app.worker_own_student_data_export_pictures(%L) $$, (SELECT val FROM ref WHERE name = 'own'))),
  '5b1 image/png 11 1 3 2 slika-ana', 'only Ana''s picture');
SELECT is(pg_temp.work(format($$ SELECT string_agg(concat_ws(' ', right(drawing_id::text, 3), title, version,
    coalesce(summary, '-'), to_char(saved_minute AT TIME ZONE 'UTC', 'HH24:MI:SS.MS'), file_name, storage_ref,
    coalesce(preview_media_type || preview_byte_size || left(preview_sha256, 1) || preview_storage_ref, '-')), ', '
    ORDER BY version) FROM app.worker_own_student_data_export_drawings(%L) $$, (SELECT val FROM ref WHERE name = 'own'))),
  '5c1 Presjek 1 - 09:30:00.000 presjek.png crtez-1 -, '
  || '5c1 Presjek 2 Dopuna. 09:30:00.000 presjek.dwg crtez-2 application/pdf94prikaz-2',
  'every version of Ana''s drawing to the minute, with an image only where it is another file');
SELECT is(pg_temp.work(format($$ SELECT string_agg(concat_ws(' ', right(attachment_id::text, 3), file_name, version, title,
    authors[1], year, included, to_char(saved_minute AT TIME ZONE 'UTC', 'DD HH24:MI:SS')), ', ' ORDER BY version)
      FROM app.worker_own_student_data_export_research_attachments(%L) $$, (SELECT val FROM ref WHERE name = 'own'))),
  '5d1 mjerenja.csv 1 Mjerenja Ana Izmišljena 2026 t 08 09:30:00, '
  || '5d1 mjerenja.csv 2 Mjerenja, dopuna Ana Izmišljena 2026 f 09 09:30:00',
  'Ana''s data set with both descriptions');

-- 2. The saved versions: never revision 0, never one after the submission.
SELECT is(pg_temp.versions((SELECT val FROM ref WHERE name = 'own'), 1048576),
  'doc-a 1 Prva Z1, doc-a 2 Predana Z1, doc-a2 1 Prva Z2, doc-a2 2 Druga Z2, doc-a2 3 Treća Z2',
  'the versions Ana sees in her works');
SELECT is(pg_temp.work(format($$ SELECT string_agg(concat_ws(' ', document_id, revision,
    to_char(saved_minute AT TIME ZONE 'UTC', 'HH24:MI:SS.MS'), coalesce(name, '-'), coalesce(restored_from_revision, 0),
    submitted, content_sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex')), ', ' ORDER BY document_id, revision)
      FROM app.worker_own_student_data_export_versions(%L, 1048576) $$, (SELECT val FROM ref WHERE name = 'own'))),
  'doc-a 1 10:00:00.000 - 0 f t, doc-a 2 10:00:00.000 - 0 t t, doc-a2 1 10:00:00.000 Izmišljena točka 0 f t, '
  || 'doc-a2 2 10:00:00.000 - 0 f t, doc-a2 3 10:00:00.000 - 1 f t',
  'with the time to the minute, the name, what was restored, the submitted one and the hash of the text');
SELECT is(pg_temp.versions((SELECT val FROM ref WHERE name = 'own'), 3 * 4200),
  'doc-a 1 -, doc-a 2 Predana Z1, doc-a2 1 Prva Z2, doc-a2 2 -, doc-a2 3 Treća Z2',
  'under a small limit the marked versions keep their text and every version stays listed');

-- 3. Nothing outside an approved self export.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref)
VALUES ('00000000-0000-4000-8000-0000000005f2', pg_temp.id('fak_a'), pg_temp.id('dora'), 'requested',
        pg_temp.id('boris'), 'osobna iskaznica · Provjera 5/2026');
CREATE FUNCTION pg_temp.rows_of(p_export text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.work(format($q$ SELECT ((SELECT count(*) FROM app.worker_own_student_data_export_pictures(%1$s))
    + (SELECT count(*) FROM app.worker_own_student_data_export_drawings(%1$s))
    + (SELECT count(*) FROM app.worker_own_student_data_export_research_attachments(%1$s))
    + (SELECT count(*) FROM app.worker_own_student_data_export_versions(%1$s, 1048576)))::text $q$, p_export))
$$;
SELECT is(pg_temp.rows_of(quote_literal((SELECT val FROM ref WHERE name = 'own')) || '::uuid'), '10',
  'the approved export reads all of it');
SELECT is(pg_temp.rows_of(e.id), '0', e.label || ' reads nothing')
  FROM (VALUES ('''00000000-0000-4000-8000-0000000005f2''::uuid', 'the registry office''s export'),
               ('''00000000-0000-4000-8000-0000000005ff''::uuid', 'an unknown export'),
               ('NULL::uuid', 'no export')) AS e (id, label);

-- 4. A team's shared document has no history here, also for its holder.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a2', pg_temp.id('fak_a'), pg_temp.id('z2'), '00000000-0000-4000-8000-0000000005c9', pg_temp.id('ana'));
RESET ROLE;
SELECT is(pg_temp.versions((SELECT val FROM ref WHERE name = 'own'), 1048576),
  'doc-a 1 Prva Z1, doc-a 2 Predana Z1', 'the shared document has no versions in the export');

-- 5. Ready: nothing more is read.
SELECT ok(pg_temp.work(format($$ SELECT app.worker_mark_own_student_data_export_ready(%L)::text $$,
                              (SELECT val FROM ref WHERE name = 'own'))) ~ '^\d{4}-', 'the worker marks the export ready');
SELECT is(pg_temp.rows_of(quote_literal((SELECT val FROM ref WHERE name = 'own')) || '::uuid'), '0',
  'a ready export reads nothing');

SELECT * FROM finish();
ROLLBACK;
