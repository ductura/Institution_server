-- NF-S-IZVOZ-SVE-SRV: the person's own export of all their works. Ana of
-- fak-a submitted Z1 (doc-a) and saved two versions of Z2 without submitting
-- (doc-a2); Dora has the registry office's export open; Tomo of fak-b already
-- asked three times today, Lea twice today and once yesterday. Ana asks for
-- her own export: it is approved at once, holds only the hash of her link,
-- and only the self job of the worker reads it, only Ana's rows and only
-- while approved; ready, the link she holds downloads it once. Every person,
-- text and reference is invented (fixtures/institution.inc and
-- evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE due AS
SELECT (SELECT due_at FROM institution.assignment_version
         WHERE assignment_id = pg_temp.id('z1') AND version_no = 2) AS z1_due;
GRANT SELECT ON due TO PUBLIC;

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a2', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a2', pg_temp.id('fak_a'), 'project-a2', pg_temp.id('ana'), pg_temp.sha(repeat('e', 64)));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT r.doc, pg_temp.id('fak_a'), r.revision, nullif(r.revision - 1, -1), pg_temp.id('ana'), pg_temp.sha(r.body)
  FROM (VALUES ('doc-a', 1, 'Izmišljeni predani tekst Ane.'),
               ('doc-a2', 0, repeat('e', 64)),
               ('doc-a2', 1, 'Izmišljena prva spremljena verzija Ane.'),
               ('doc-a2', 2, 'Izmišljena zadnja spremljena verzija Ane.')
  ) AS r (doc, revision, body);
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT r.doc, pg_temp.id('fak_a'), r.revision, r.body, pg_temp.sha(r.body), now()
  FROM (VALUES ('doc-a', 1, 'Izmišljeni predani tekst Ane.'),
               ('doc-a2', 1, 'Izmišljena prva spremljena verzija Ane.'),
               ('doc-a2', 2, 'Izmišljena zadnja spremljena verzija Ane.')
  ) AS r (doc, revision, body);
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
SELECT '00000000-0000-4000-8000-0000000003e1'::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
       pg_temp.id('ana'), 1, pg_temp.sha('Izmišljeni predani tekst Ane.'), due.z1_due - interval '1 day'
  FROM due;
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, due.z1_due, q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q, due
 WHERE q.id = '00000000-0000-4000-8000-0000000003e1';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Dora's export by the registry office, still requested; Tomo's and Lea's
-- earlier own exports, downloaded.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref)
VALUES ('00000000-0000-4000-8000-0000000003f2', pg_temp.id('fak_a'), pg_temp.id('dora'), 'requested',
        pg_temp.id('boris'), 'osobna iskaznica · Provjera 3/2026');
INSERT INTO app.student_data_export (institution_id, student_id, status, requested_by, requested_at,
                                     identity_check_ref, approved_at, job_ref, source, ready_at, expires_at,
                                     downloaded_at)
SELECT pg_temp.id(p.fak), pg_temp.id(p.who), 'downloaded', pg_temp.id(p.who), now() - p.ago, 'aai', now() - p.ago,
       'self', 'self', now() - p.ago, now() - p.ago + interval '24 hours', now() - p.ago
  FROM (VALUES ('fak_b', 'tomo', interval '1 hour'), ('fak_b', 'tomo', interval '2 hours'),
               ('fak_b', 'tomo', interval '23 hours'),
               ('fak_b', 'lea', interval '1 hour'), ('fak_b', 'lea', interval '2 hours'),
               ('fak_b', 'lea', interval '25 hours')) AS p (fak, who, ago);

CREATE FUNCTION pg_temp.work(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;

-- 1. Catalogue: owners, SECURITY DEFINER, an empty search_path.
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                     || p.prosecdef || ' ' || ('search_path=""' = ANY (p.proconfig)), ', '
                     ORDER BY p.oid::regprocedure::text COLLATE "C")
     FROM pg_proc p
    WHERE p.proname IN ('request_own_student_data_export', 'worker_own_student_data_exports_to_prepare',
                        'worker_mark_own_student_data_export_ready', 'own_student_data_export_subject',
                        'own_student_data_export_documents', 'worker_own_student_data_export_works',
                        'worker_own_student_data_export_submission_documents',
                        'worker_own_student_data_export_declarations', 'worker_own_student_data_export_evidence',
                        'worker_own_student_data_export_keys', 'worker_own_student_data_export_team_works',
                        'student_data_export_submission_ids', 'student_data_export_document_ids',
                        'student_shared_document_teams')
      AND p.pronamespace = 'app'::regnamespace),
  'app.own_student_data_export_documents(uuid) ductus_evidence true true, '
  || 'app.own_student_data_export_subject(uuid) ductus_identity true true, '
  || 'app.request_own_student_data_export(bytea) ductus_identity true true, '
  || 'app.student_data_export_document_ids(uuid) ductus_evidence true true, '
  || 'app.student_data_export_submission_ids(uuid) ductus_evidence true true, '
  || 'app.student_shared_document_teams(uuid) ductus_identity true true, '
  || 'app.worker_mark_own_student_data_export_ready(uuid) ductus_identity true true, '
  || 'app.worker_own_student_data_export_declarations(uuid) ductus_evidence true true, '
  || 'app.worker_own_student_data_export_evidence(uuid) ductus_evidence true true, '
  || 'app.worker_own_student_data_export_keys(uuid) ductus_evidence true true, '
  || 'app.worker_own_student_data_export_submission_documents(uuid) ductus_evidence true true, '
  || 'app.worker_own_student_data_export_team_works(uuid) ductus_evidence true true, '
  || 'app.worker_own_student_data_export_works(uuid) ductus_identity true true, '
  || 'app.worker_own_student_data_exports_to_prepare() ductus_identity true true',
  'owners of their tables, SECURITY DEFINER and an empty search_path');

-- 2. Who executes what: the web role asks, the worker runs the job and its
-- reads, the private steps stay with the owners of their tables.
SELECT bag_eq(
  $$ SELECT r || ' ' || p.oid::regprocedure::text
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth',
                         'ductus_test_stranger', 'public']) r
      CROSS JOIN pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('request_own_student_data_export', 'worker_own_student_data_exports_to_prepare',
                          'worker_mark_own_student_data_export_ready', 'own_student_data_export_subject',
                          'own_student_data_export_documents', 'worker_own_student_data_export_works',
                          'worker_own_student_data_export_submission_documents',
                          'worker_own_student_data_export_declarations', 'worker_own_student_data_export_evidence',
                          'worker_own_student_data_export_keys', 'worker_own_student_data_export_team_works',
                          'student_data_export_submission_ids', 'student_data_export_document_ids',
                          'student_shared_document_teams')
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app app.request_own_student_data_export(bytea)',
        'ductus_worker app.worker_own_student_data_exports_to_prepare()',
        'ductus_worker app.worker_mark_own_student_data_export_ready(uuid)',
        'ductus_worker app.worker_own_student_data_export_works(uuid)',
        'ductus_worker app.worker_own_student_data_export_submission_documents(uuid)',
        'ductus_worker app.worker_own_student_data_export_declarations(uuid)',
        'ductus_worker app.worker_own_student_data_export_evidence(uuid)',
        'ductus_worker app.worker_own_student_data_export_keys(uuid)',
        'ductus_worker app.worker_own_student_data_export_team_works(uuid)',
        'ductus_evidence app.own_student_data_export_subject(uuid)',
        'ductus_evidence app.own_student_data_export_documents(uuid)',
        'ductus_evidence app.worker_own_student_data_export_submission_documents(uuid)',
        'ductus_evidence app.worker_own_student_data_export_declarations(uuid)',
        'ductus_evidence app.worker_own_student_data_export_evidence(uuid)',
        'ductus_evidence app.worker_own_student_data_export_keys(uuid)',
        'ductus_evidence app.worker_own_student_data_export_team_works(uuid)',
        'ductus_evidence app.student_data_export_submission_ids(uuid)',
        'ductus_evidence app.student_data_export_document_ids(uuid)',
        'ductus_evidence app.student_shared_document_teams(uuid)'],
  'the web role asks, the worker runs the self job, nobody else anything but the owners');

-- 3. Ana asks: approved at once, for herself, with only her link's hash.
INSERT INTO ref VALUES ('own', pg_temp.ask('ana',
  $$ SELECT app.request_own_student_data_export(sha256('izmisljeni-token-355'::bytea))::text $$));
SELECT matches((SELECT val FROM ref WHERE name = 'own'), '^[0-9a-f-]{36}$', 'Ana asks for her own export');
SELECT is(
  (SELECT e.status || '|' || e.source || '|' || (e.requested_by = e.student_id)::text || '|'
          || (e.student_id = pg_temp.id('ana'))::text || '|' || (e.approved_by IS NULL)::text || '|'
          || (e.self_token_hash = sha256('izmisljeni-token-355'::bytea))::text || '|' || (e.token_hash IS NULL)::text
          || '|' || (e.expires_at IS NULL)::text
     FROM app.student_data_export e WHERE e.id = (SELECT val::uuid FROM ref WHERE name = 'own')),
  'approved|self|true|true|true|true|true|true',
  'the own export is approved for Ana herself, without an approver, holding only the hash of her link');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(status, ',') FROM app.student_data_exports() $$), 'approved',
  'Ana follows the state in her list');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.student_data_exports()
                                  WHERE export_id::text = (SELECT val FROM ref WHERE name = 'own') $$), '0',
  'Dora does not see Ana''s export');

-- 4. The limits: one open export (also the registry office's), three own
-- requests within 24 hours; a malformed hash is invalid; no session, none.
SELECT is(pg_temp.ask('ana', $$ SELECT app.request_own_student_data_export(sha256('drugi-token-355'::bytea))::text $$),
  'ZD409: conflict', 'a second own export while the first is open is a conflict');
SELECT is(pg_temp.ask('dora', $$ SELECT app.request_own_student_data_export(sha256('dorin-token-355'::bytea))::text $$),
  'ZD409: conflict', 'an open export of the registry office is a conflict too');
SELECT is(pg_temp.ask('tomo', $$ SELECT app.request_own_student_data_export(sha256('tomin-token-355'::bytea))::text $$),
  'ZD429: too many', 'a fourth own request within 24 hours is refused');
SELECT matches(pg_temp.ask('lea', $$ SELECT app.request_own_student_data_export(sha256('lein-token-355'::bytea))::text $$),
  '^[0-9a-f-]{36}$', 'a request older than 24 hours no longer counts');
SELECT is(pg_temp.ask('nina', $$ SELECT app.request_own_student_data_export('\x0102'::bytea)::text $$),
  'ZD422: invalid input', 'a hash that is not 32 bytes is invalid');
SELECT is(pg_temp.ask(a, $$ SELECT app.request_own_student_data_export(sha256('x'::bytea))::text $$),
  'ZD401: not authenticated', a || ' cannot ask')
  FROM unnest(ARRAY['anon', 'closed', 'expired', 'unknown']) a;

-- 5. The clerk's job never takes a self export, and the self job never a clerk's.
SELECT is(pg_temp.work($$ SELECT count(*)::text FROM app.worker_student_data_exports_to_prepare()
                           WHERE export_id::text = (SELECT val FROM ref WHERE name = 'own') $$), '0',
  'the clerk''s job does not list a self export');
SELECT is(pg_temp.work($$ SELECT count(*)::text FROM app.worker_own_student_data_exports_to_prepare()
                           WHERE export_id::text = (SELECT val FROM ref WHERE name = 'own') $$), '1',
  'the self job lists Ana''s export');
SELECT is(pg_temp.work($$ SELECT count(*)::text FROM app.worker_own_student_data_exports_to_prepare()
                           WHERE export_id = '00000000-0000-4000-8000-0000000003f2' $$), '0',
  'the self job does not list the registry office''s export');
SELECT is(pg_temp.work($$ SELECT app.worker_mark_student_data_export_ready(
                             (SELECT val::uuid FROM ref WHERE name = 'own'), sha256('podmetnuti-token'::bytea))::text $$),
  'ZD409: conflict', 'the clerk''s step cannot replace the link Ana holds');
SELECT is(pg_temp.work($$ SELECT app.worker_mark_own_student_data_export_ready('00000000-0000-4000-8000-0000000003f2')::text $$),
  'ZD409: conflict', 'the self step cannot finish an export of the registry office');

-- 5b. An own export the worker could not finish within the hour no longer
-- holds the open slot: the worker's expiry lets it expire, and so does each
-- request for that person (the own one and the registry office's), so neither
-- the person nor the registry office stays blocked. Ana's fresh one stays.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, requested_at,
                                     identity_check_ref, approved_at, job_ref, source, self_token_hash)
SELECT x.id::uuid, pg_temp.id('fak_a'), pg_temp.id(x.who), 'approved', pg_temp.id(x.who), now() - x.ago, 'aai',
       now() - x.ago, 'self', 'self', sha256(convert_to('zapeli-token-' || x.who, 'UTF8'))
  FROM (VALUES ('00000000-0000-4000-8000-0000000003a1', 'marko', interval '2 hours'),
               ('00000000-0000-4000-8000-0000000003a2', 'nina', interval '90 minutes'),
               ('00000000-0000-4000-8000-0000000003a3', 'vesna', interval '3 hours')) AS x (id, who, ago);
SELECT is(pg_temp.ask('nina', $$ SELECT app.request_own_student_data_export(sha256('ninin-token-355'::bytea)) IS NOT NULL $$),
  'true', 'Nina''s own export stuck for 90 minutes no longer blocks her new request');
SELECT is((SELECT status || '|' || (self_token_hash IS NULL)::text || '|' || (ready_at IS NULL)::text
             FROM app.student_data_export WHERE id = '00000000-0000-4000-8000-0000000003a2'),
  'expired|true|true', 'the stuck one expired, without its link hash and never ready');
SELECT app.appoint_registry_clerk(pg_temp.id('boris'), 'Zahtjev referada-a/355');
SELECT matches(pg_temp.ask('boris', $$ SELECT app.request_student_data_export({vesna}, true, 'Provjera 355')::text $$),
  '^[0-9a-f-]{36}$', 'a stuck own export does not block the registry office''s request for the person');
SELECT is((SELECT status FROM app.student_data_export WHERE id = '00000000-0000-4000-8000-0000000003a3'),
  'expired', 'the registry office''s request let Vesna''s stuck own export expire');
SELECT ok(pg_temp.work('SELECT app.worker_expire_student_data_exports()::text')::integer >= 1,
  'the worker''s expiry lets a stuck own export expire');
SELECT is((SELECT status FROM app.student_data_export WHERE id = '00000000-0000-4000-8000-0000000003a1'),
  'expired', 'Marko''s stuck own export expired by the worker''s step');
SELECT is((SELECT status FROM app.student_data_export WHERE id = (SELECT val::uuid FROM ref WHERE name = 'own')),
  'approved', 'Ana''s own export of a moment ago is still being prepared');
SELECT is(pg_temp.ask('ana', $$ SELECT app.request_own_student_data_export(sha256('cetvrti-token-355'::bytea))::text $$),
  'ZD409: conflict', 'and still holds her open slot');

-- 6 (acceptance). The reads of Ana's export: her two works, the submitted
-- one and the last saved version of the other (never the first), her one
-- submission, and nothing of anyone else.
SELECT is(pg_temp.work(format($$ SELECT string_agg(w.document_id || '|' || w.title || '|' || coalesce(w.latest_revision::text, '-')
                                                  || '|' || coalesce(w.latest_body, '-'), ';' ORDER BY w.document_id COLLATE "C")
                                   FROM app.worker_own_student_data_export_works(%L) w $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  (SELECT string_agg(x, ';' ORDER BY split_part(x, '|', 1) COLLATE "C") FROM (VALUES
     ('doc-a|' || (SELECT v.title FROM institution.assignment a JOIN institution.assignment_version v
                    ON v.assignment_id = a.id AND v.version_no = a.current_version WHERE a.id = pg_temp.id('z1'))
      || '|1|Izmišljeni predani tekst Ane.'),
     ('doc-a2|' || (SELECT v.title FROM institution.assignment a JOIN institution.assignment_version v
                     ON v.assignment_id = a.id AND v.version_no = a.current_version WHERE a.id = pg_temp.id('z2'))
      || '|2|Izmišljena zadnja spremljena verzija Ane.')) AS t (x)),
  'Ana''s works, each with its last saved version only');
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_works(%L) w
                                  WHERE w.latest_body LIKE '%%prva%%' $$, (SELECT val FROM ref WHERE name = 'own'))),
  '0', 'an earlier saved version never leaves');
SELECT is(pg_temp.work(format($$ SELECT string_agg(d.document_id || '|' || d.artifact_sha256, ';')
                                   FROM app.worker_own_student_data_export_submission_documents(%L) d $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  'doc-a|' || pg_temp.sha('Izmišljeni predani tekst Ane.'), 'Ana''s one submission, of doc-a, with its artefact hash');
SELECT is(pg_temp.work(format($$ SELECT string_agg(s.body, ';') FROM app.worker_student_data_export_submissions(%L) s $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  'Izmišljeni predani tekst Ane.', 'the existing submissions read serves the self export too');
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_declarations(%L) $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  '0', 'no confirmed declaration, none in the export');
SELECT is(
  (SELECT count(*)::text FROM (
     SELECT k.key_id FROM app.worker_own_student_data_export_keys((SELECT val::uuid FROM ref WHERE name = 'own')) k
     EXCEPT SELECT s.key_id FROM evidence.signing_key s
             WHERE s.institution_id = pg_temp.id('fak_a') AND s.purpose = 'receipt') x),
  '0', 'only receipt keys of Ana''s institution');

-- 7. Only an approved self export reads anything: the registry office's
-- export, an unknown id and no id read nothing.
SELECT is(pg_temp.work(format($$ SELECT ((SELECT count(*) FROM app.worker_own_student_data_export_works(%1$s))
                                      + (SELECT count(*) FROM app.worker_own_student_data_export_submission_documents(%1$s))
                                      + (SELECT count(*) FROM app.worker_own_student_data_export_declarations(%1$s))
                                      + (SELECT count(*) FROM app.worker_own_student_data_export_evidence(%1$s))
                                      + (SELECT count(*) FROM app.worker_own_student_data_export_team_works(%1$s))
                                      + (SELECT count(*) FROM app.worker_own_student_data_export_keys(%1$s)))::text $$,
                              e.id)), '0', e.label || ' reads nothing')
  FROM (VALUES ('''00000000-0000-4000-8000-0000000003f2''::uuid', 'the registry office''s export'),
               ('''00000000-0000-4000-8000-0000000003ff''::uuid', 'an unknown export'),
               ('NULL::uuid', 'no export')) AS e (id, label);

-- 8. The evidence read leaves out every individual work that has a submission
-- that stands and takes only the document holder's package and, of the signed
-- receipts, only those of the person's own segments.
SELECT ok(pg_get_functiondef('app.worker_own_student_data_export_evidence(uuid)'::regprocedure)
            LIKE '%WHERE l.team_id IS NOT NULL OR l.kept_revision IS NULL%'
          AND pg_get_functiondef('app.worker_own_student_data_export_evidence(uuid)'::regprocedure)
            LIKE '%k.principal_id = d.principal_id%'
          AND pg_get_functiondef('app.worker_own_student_data_export_evidence(uuid)'::regprocedure)
            LIKE '%WHERE sg.own AND %y.status = ''signed''%',
  'the evidence of a work never submitted, from the document''s own package and the person''s own signed receipts only');
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_evidence(%L)
                                  WHERE document_id = 'doc-a' $$, (SELECT val FROM ref WHERE name = 'own'))),
  '0', 'the submitted work has no evidence in the export (its portable record has the receipt)');

-- 9. Ready: the link Ana holds starts its 24 hours and downloads once.
SELECT ok(pg_temp.work(format($$ SELECT app.worker_mark_own_student_data_export_ready(%L)::text $$,
                              (SELECT val FROM ref WHERE name = 'own'))) ~ '^\d{4}-',
  'the worker marks Ana''s export ready');
SELECT is(
  (SELECT e.status || '|' || (e.token_hash = sha256('izmisljeni-token-355'::bytea))::text || '|'
          || (e.self_token_hash IS NULL)::text || '|' || (e.expires_at = e.ready_at + interval '24 hours')::text
     FROM app.student_data_export e WHERE e.id = (SELECT val::uuid FROM ref WHERE name = 'own')),
  'ready|true|true|true', 'the hash of Ana''s link is now the link of the ready export');
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_works(%L) $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  '0', 'a ready export reads nothing');
SELECT is(pg_temp.work(format($$ SELECT app.worker_mark_own_student_data_export_ready(%L)::text $$,
                              (SELECT val FROM ref WHERE name = 'own'))),
  'ZD409: conflict', 'a ready export is not marked again');
SELECT is(pg_temp.ask('anon', $$ SELECT export_id::text FROM app.consume_student_data_export(sha256('drugi-token-355'::bytea)) $$),
  'ZD410: gone', 'another token downloads nothing');
SELECT is(pg_temp.ask('anon', $$ SELECT export_id::text FROM app.consume_student_data_export(sha256('izmisljeni-token-355'::bytea)) $$),
  (SELECT val FROM ref WHERE name = 'own'), 'Ana''s link downloads her export');
SELECT is(pg_temp.ask('anon', $$ SELECT export_id::text FROM app.consume_student_data_export(sha256('izmisljeni-token-355'::bytea)) $$),
  'ZD410: gone', 'and only once');

-- 10. Downloaded, Ana may ask again (her second of three today).
INSERT INTO ref VALUES ('own2', pg_temp.ask('ana',
  $$ SELECT app.request_own_student_data_export(sha256('treci-token-355'::bytea))::text $$));
SELECT matches((SELECT val FROM ref WHERE name = 'own2'), '^[0-9a-f-]{36}$', 'after the download Ana may ask again');

-- 11. The row keeps its source, and the link hash of a self export may only
-- be cleared (the trigger and the checks hold for the owner and above).
SELECT throws_ok(
  $$ UPDATE app.student_data_export SET source = 'clerk' WHERE id = (SELECT val::uuid FROM ref WHERE name = 'own') $$::text,
  'ZD403'::char(5), 'append-only row'::text, 'the source never changes'::text);
SELECT throws_ok(
  $$ UPDATE app.student_data_export SET self_token_hash = sha256('podmetnuti-token'::bytea)
      WHERE student_id = pg_temp.id('ana') AND status = 'approved' $$::text,
  'ZD403'::char(5), 'append-only row'::text, 'the link hash of an approved self export is never replaced'::text);
SELECT throws_ok(
  $$ INSERT INTO app.student_data_export (institution_id, student_id, status, requested_by, identity_check_ref,
                                          approved_at, job_ref, source, self_token_hash)
     VALUES (pg_temp.id('fak_a'), pg_temp.id('nina'), 'approved', pg_temp.id('boris'), 'aai', now(), 'self', 'self',
             sha256('tuđi-token'::bytea)) $$::text,
  '23514'::char(5), NULL::text, 'a self export is only ever for the person who asked'::text);

-- 12. A declaration confirmed after the submission was asked for was never
-- bound to it (the request pinned none), so it does not leave as the
-- submission's declaration.
SET LOCAL ROLE ductus_evidence;
INSERT INTO declaration.statement (id, institution_id, assignment_id, assignment_version, project_id, principal_id,
                                   document_id, revision, version, form_text, payload_jcs, content_sha256)
SELECT '00000000-0000-4000-8000-0000000003d1', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
       pg_temp.id('ana'), 'doc-a', 1, 1, 'Izmišljeni obrazac izjave.', j.payload,
       encode(sha256(convert_to(j.payload, 'UTF8')), 'hex')
  FROM (SELECT declaration.canonical_payload(jsonb_build_object(
          'declarationSchema', 'ductura-declaration-v1', 'principalId', pg_temp.id('ana')::text,
          'assignmentId', pg_temp.id('z1')::text, 'assignmentVersion', 2, 'documentId', 'doc-a', 'revision', 1)) AS payload) j;
RESET ROLE;
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_declarations(%L) $$,
                              (SELECT val FROM ref WHERE name = 'own2'))),
  '0', 'a declaration the submission request did not pin is not the submission''s declaration');
SELECT ok(pg_get_functiondef('app.worker_own_student_data_export_declarations(uuid)'::regprocedure)
            LIKE '%st.id = q.declaration_version_id%st.content_sha256 = q.declaration_sha256%',
  'the declaration is the one the request pinned, with the hash the request recorded');

-- 13. Ana's never-submitted Z2 work becomes a team's shared document she holds,
-- and she is no member of that team now: it is no longer hers (C-23), so it
-- leaves neither as a work nor as evidence.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a2', pg_temp.id('fak_a'), pg_temp.id('z2'), '00000000-0000-4000-8000-0000000003c9', pg_temp.id('ana'));
RESET ROLE;
SELECT is(pg_temp.work(format($$ SELECT string_agg(document_id, ',' ORDER BY document_id)
                                   FROM app.worker_own_student_data_export_works(%L) $$,
                              (SELECT val FROM ref WHERE name = 'own2'))),
  'doc-a', 'the shared document the holder left is not in her export');
SELECT is(pg_temp.work(format($$ SELECT count(*)::text FROM app.worker_own_student_data_export_evidence(%L)
                                  WHERE document_id = 'doc-a2' $$, (SELECT val FROM ref WHERE name = 'own2'))),
  '0', 'nor its evidence');
SELECT ok((SELECT bool_and(pg_get_functiondef(f::regprocedure) LIKE '%app.student_data_export_submission_ids(p_export_id)%')
             FROM unnest(ARRAY['app.worker_own_student_data_export_submission_documents(uuid)',
                               'app.worker_own_student_data_export_declarations(uuid)',
                               'app.worker_student_data_export_submissions(uuid)',
                               'app.worker_student_data_export_confirmation_codes(uuid)',
                               'app.worker_student_data_export_submission_contents(uuid)',
                               'app.worker_student_data_export_submission_titles(uuid)']) AS f)
          AND pg_get_functiondef('app.student_data_export_submission_ids(uuid)'::regprocedure)
            LIKE '%NOT app.team_submission_left(s.id, x.student_id)%',
  'nor a submission or declaration made after the holder left the team');

SELECT * FROM finish();
ROLLBACK;
