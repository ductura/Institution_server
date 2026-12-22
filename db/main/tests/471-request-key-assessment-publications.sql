-- ARH-S9b: the shared request key (436-request-key.sql) on the publication of several assessments at
-- once (migration 20261227397100). A request repeated after a correction must not publish the older
-- assessment again: it writes nothing and answers with what the student reads now. Another content
-- under the key is ZD409 and access is checked on a repeat too (C-23). The publication itself is in
-- 336-assessment-publication.sql. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004710' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES ('other', '00000000-0000-4000-8000-0000004710ff');
-- Ana's doc-a and Dora's doc-d on Z1 (K1, Vesna) are submitted.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('e')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000471e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour'),
       ('00000000-0000-4000-8000-000000471e02', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-d',
        'doc-d', pg_temp.id('dora'), 1, pg_temp.h('e'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id::text LIKE '%471e0_';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
INSERT INTO ref SELECT CASE q.document_id WHEN 'doc-a' THEN 'sa' ELSE 'sd' END, s.id::text
  FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
 WHERE q.id::text LIKE '%471e0_';

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.stored() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM collaboration.assessment_publication
$$;
CREATE FUNCTION pg_temp.works(p_a text, p_d text) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('documentId', 'doc-d', 'feedback', p_d),
                           jsonb_build_object('documentId', 'doc-a', 'feedback', p_a))::text
$$;
-- Keys, the assignment and the submissions are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.publish(p_actor text, p_key text, p_works text, p_submissions text DEFAULT 'NULL',
                                p_version integer DEFAULT 0, p_assignment text DEFAULT 'z1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(document_id || ' ' || coalesce(feedback, '-') || ' ' || created, ', ')
          FROM collaboration.publish_assessment_drafts_with_key({%s}, %s, %L, %L, %s) $q$,
    p_assignment, p_key, p_version, p_works, p_submissions))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_document text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT feedback FROM collaboration.read_assessment_publication(%L)', p_document))
$$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef, p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM pg_proc p
   WHERE p.oid = 'collaboration.publish_assessment_drafts_with_key(uuid, uuid, integer, jsonb, uuid[])'::regprocedure $$,
  $$ VALUES ('ductus_identity', true, true, 'ductus_app', false) $$,
  'the action is open to the web role alone');

-- 2. One write, whatever the number of repeats.
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.')),
  'doc-d Prvo D. true, doc-a Prvo A. true', 'the first request publishes both works');
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.')),
  'doc-d Prvo D. false, doc-a Prvo A. false', 'a repeat answers the same publications in the order sent');
SELECT is(pg_temp.stored(), 2::bigint, 'and writes nothing');
SELECT is(pg_temp.keys(), 1::bigint, 'one key is kept');

-- 3. A late repeat, after one of the works was corrected.
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Ispravljeno A.') $$),
  'true', 'Vesna corrects one work');
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.')),
  'doc-d Prvo D. false, doc-a Ispravljeno A. false', 'a late repeat answers the correction');
SELECT is(pg_temp.stored(), 3::bigint, 'and publishes no older assessment again');
SELECT is(pg_temp.read('ana', 'doc-a'), 'Ispravljeno A.', 'the student still reads the correction');

-- 4. Another content under the key. The first change is refused by the relation before the key.
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.'), p_assignment => 'z2'),
  'ZD403: forbidden', 'another assignment is not the one of the works');
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.'), p_version => 1),
  'ZD409: conflict', 'another version of the rubric');
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Drugo A.', 'Prvo D.')), 'ZD409: conflict', 'another justification');
SELECT is(pg_temp.publish('vesna', '{key1}', '[{"documentId":"doc-d","feedback":"Prvo D."}]'), 'ZD409: conflict', 'fewer works');
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.'), 'ARRAY[{sd}, {sa}]::uuid[]'),
  'ZD409: conflict', 'the submissions shown, when the first request named none');
SELECT is(pg_temp.stored(), 3::bigint, 'none of them writes');

-- 5. Bound to the submissions shown.
SELECT is(pg_temp.publish('vesna', '{key2}', pg_temp.works('Viđeno A.', 'Viđeno D.'), 'ARRAY[{sd}, {other}]::uuid[]'),
  'ZD409: conflict', 'one other submission refuses all');
SELECT is(pg_temp.stored(), 3::bigint, 'and nothing is published');
SELECT is(pg_temp.publish('vesna', '{key2}', pg_temp.works('Viđeno A.', 'Viđeno D.'), 'ARRAY[{sd}, {sa}]::uuid[]'),
  'doc-d Viđeno D. true, doc-a Viđeno A. true', 'a refused request leaves its key free');
SELECT is(pg_temp.publish('vesna', '{key2}', pg_temp.works('Viđeno A.', 'Viđeno D.'), 'ARRAY[{sd}, {sa}]::uuid[]'),
  'doc-d Viđeno D. false, doc-a Viđeno A. false', 'the same submissions are a repeat');
SELECT is(pg_temp.publish('vesna', '{key2}', pg_temp.works('Viđeno A.', 'Viđeno D.'), s), 'ZD409: conflict', 'another content: ' || s)
  FROM unnest(ARRAY['NULL', 'ARRAY[{sd}, NULL]::uuid[]', 'ARRAY[{sa}, {sd}]::uuid[]']) s;
SELECT is(pg_temp.stored(), 5::bigint, 'each work was published once more');

-- The marks are published with the works but are not in the request.
CREATE FUNCTION pg_temp.mark(p_level integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    $q$ SELECT level::text FROM collaboration.save_work_rubric_mark('doc-a', 'topic', %s::smallint, 'Privatno.') $q$, p_level))
$$;
SELECT is(pg_temp.mark(2), '2', 'Vesna marks one work');
SELECT is(pg_temp.publish('vesna', '{key2}', pg_temp.works('Viđeno A.', 'Viđeno D.'), 'ARRAY[{sd}, {sa}]::uuid[]'),
  'ZD409: conflict', 'another content: a mark set since the first request');
SELECT is(pg_temp.publish('vesna', '{key4}', pg_temp.works('Oznaka A.', 'Oznaka D.')),
  'doc-d Oznaka D. true, doc-a Oznaka A. true', 'a new key publishes the new mark');
SELECT is(pg_temp.publish('vesna', '{key4}', pg_temp.works('Oznaka A.', 'Oznaka D.')),
  'doc-d Oznaka D. false, doc-a Oznaka A. false', 'the same marks are a repeat');
SELECT is(pg_temp.mark(1), '1', 'the mark changes');
SELECT is(pg_temp.publish('vesna', '{key4}', pg_temp.works('Oznaka A.', 'Oznaka D.')), 'ZD409: conflict',
  'another content: another level');
SELECT is(pg_temp.mark(2), '2', 'the mark is as it was');
SELECT is(pg_temp.publish('vesna', '{key4}', pg_temp.works('Oznaka A.', 'Oznaka D.')),
  'doc-d Oznaka D. false, doc-a Oznaka A. false', 'and the request is the same again');
SELECT is(pg_temp.stored(), 7::bigint, 'only the new key wrote');

-- 6. Input.
SELECT is(pg_temp.publish('vesna', 'NULL', pg_temp.works('Prvo A.', 'Prvo D.')), 'ZD422: invalid input', 'no key');
SELECT is(pg_temp.publish('vesna', '{key3}', w), 'ZD422: invalid input', 'works: ' || w) FROM unnest(ARRAY['[]', '{}']) w;

-- 7. C-23: without the relation a used and a free key answer the same.
SELECT is(pg_temp.publish(a, k, pg_temp.works('Prvo A.', 'Prvo D.')), 'ZD403: forbidden', format('%s with %s', a, k))
  FROM unnest(ARRAY['ana', 'dora', 'marko', 'iva', 'boris', 'petra']) a, unnest(ARRAY['{key1}', '{key3}']) k;
SELECT is(pg_temp.publish('anon', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.')), 'ZD401: not authenticated', 'nobody signed in');
SELECT is(pg_temp.keys(), 3::bigint, 'refused requests keep no key');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.publish('vesna', '{key1}', pg_temp.works('Prvo A.', 'Prvo D.')), 'ZD403: forbidden',
  'a repeat after the teacher left the course is refused');

SELECT * FROM finish();
ROLLBACK;
