-- ARH-S9b: the publication of the levels and the justification of a graded work (migration
-- 20261227399800). The latest publication is what the student reads, so a late repeat would put the
-- old assessment back over a correction. Two guards are proven apart from each other: the shared
-- request key (436-request-key.sql), and the publication the teacher was shown, which holds without
-- a key and after the key has been forgotten. Every other field under the key is ZD409; a refused
-- request leaves its key free; access is checked on a repeat too (C-23). Two open connections are in
-- tests/db/request-key-assessment-publication-race.integration.test.ts. All data is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 is not.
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
VALUES ('00000000-0000-4000-8000-000000493e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at,
       (SELECT z1_due FROM due),
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000493e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Marko teaches K1 too: a second teacher of the same work.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004930' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES ('other', '00000000-0000-4000-8000-000000493e02');
INSERT INTO ref SELECT 'shown', id FROM evidence.submission
  WHERE submission_request_id = '00000000-0000-4000-8000-000000493e01';

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key WHERE action = 'teacher.assessment-publication.post';
  RESET ROLE;
  RETURN v_count;
END $$;
-- The publications from the first to the latest, along the chain of the replaced ones.
CREATE FUNCTION pg_temp.chain() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  WITH RECURSIVE c AS (
    SELECT id, feedback, 1 AS n FROM collaboration.assessment_publication WHERE document_id = 'doc-a' AND replaces_id IS NULL
    UNION ALL
    SELECT p.id, p.feedback, c.n + 1 FROM collaboration.assessment_publication p JOIN c ON p.replaces_id = c.id)
  SELECT coalesce(string_agg(feedback, ',' ORDER BY n), '') INTO v FROM c;
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.remember(p_name text, p_feedback text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT id INTO v FROM collaboration.assessment_publication WHERE document_id = 'doc-a' AND feedback = p_feedback;
  RESET ROLE;
  INSERT INTO ref VALUES (p_name, v);
END $$;
-- '-' stands for a value that is not compared; the others are SQL with {name} placeholders of ref.
CREATE FUNCTION pg_temp.args(p_shown text, p_latest text, p_version text, p_level integer, p_feedback text)
RETURNS text LANGUAGE sql AS $$
  SELECT format('%s, %s, %s, %s, %s, %L, %L',
    (p_shown <> '-')::text, CASE p_shown WHEN '-' THEN 'NULL' ELSE p_shown END,
    (p_latest <> '-')::text, CASE p_latest WHEN '-' THEN 'NULL' ELSE p_latest END, p_version,
    CASE WHEN p_level IS NOT NULL THEN jsonb_build_array(jsonb_build_object('criterionId', 'topic', 'level', p_level)) END,
    p_feedback)
$$;
CREATE FUNCTION pg_temp.keyed(p_actor text, p_key text, p_feedback text, p_level integer DEFAULT 1,
  p_shown text DEFAULT '-', p_latest text DEFAULT '-', p_version text DEFAULT '0', p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT feedback || '/' || (selected_levels -> 0 ->> 'level') || '/' || created
          FROM collaboration.publish_assessment_with_key(%L, %s, %s) $q$,
    p_document, p_key, pg_temp.args(p_shown, p_latest, p_version, p_level, p_feedback)))
$$;
CREATE FUNCTION pg_temp.expecting(p_actor text, p_feedback text, p_latest text DEFAULT '-', p_shown text DEFAULT '-',
  p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT feedback || '/' || created FROM collaboration.publish_assessment_expecting(%L, %s) $q$,
    p_document, pg_temp.args(p_shown, p_latest, '0', 1, p_feedback)))
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s %s', proowner::regrole, provolatile, prosecdef, proconfig = ARRAY['search_path=""'],
                 (SELECT string_agg(r, ',' ORDER BY r)
                    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                      'ductus_evidence', 'ductus_queue', 'public']) r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE')))
     FROM pg_proc p WHERE p.oid = f::regprocedure),
  'ductus_identity v t t ductus_app', 'open to the web role alone: ' || f)
  FROM unnest(ARRAY[
    'collaboration.publish_assessment_expecting(text,boolean,uuid,boolean,uuid,integer,jsonb,text)',
    'collaboration.publish_assessment_with_key(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text)']) f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the migration leaves no schema right behind');

-- 2. A refused request publishes nothing and leaves its key free.
SELECT is(pg_temp.keyed('vesna', key, 'A', level, shown, latest, version, document), expected, label)
  FROM (VALUES
    ('{key1}', 1, '-', '-', '7', 'doc-a', 'ZD409: conflict', 'another version of the rubric'),
    ('{key1}', 1, '{other}', '-', '0', 'doc-a', 'ZD409: conflict', 'another submission than the live one'),
    ('{key1}', 1, 'NULL', '-', '0', 'doc-a', 'ZD409: conflict', 'no submission shown, one is there'),
    ('{key1}', 1, '-', '{other}', '0', 'doc-a', 'ZD409: conflict', 'a publication shown, none is there'),
    ('{key1}', 1, '-', '-', '0', 'doc-d', 'ZD409: not submitted', 'a work that is not submitted'),
    ('{key1}', 9, '-', '-', '0', 'doc-a', 'ZD422: invalid input', 'a level the rubric does not have'),
    ('{key1}', NULL, '-', '-', '0', 'doc-a', 'ZD422: invalid input', 'no levels'),
    ('NULL', 1, '-', '-', '0', 'doc-a', 'ZD422: invalid input', 'the variant with a key requires one')
  ) AS c (key, level, shown, latest, version, document, expected, label);
SELECT is(pg_temp.ask('vesna', format(
    $q$ SELECT count(*) FROM collaboration.publish_assessment_expecting('doc-a', %s, 0, '[]', 'A') $q$, flags)),
  'ZD422: invalid input', 'an expected value and its flag go together: ' || flags)
  FROM unnest(ARRAY['NULL, NULL, false, NULL', 'false, NULL, NULL, NULL', 'false, {shown}, false, NULL',
                    'false, NULL, false, {other}']) flags;
SELECT is(pg_temp.keys(), 0::bigint, 'none of them kept a key');
SELECT is(pg_temp.chain(), '', 'or published');

-- 3. With a key alone: a repeat, before and after the correction.
SELECT is(pg_temp.keyed('vesna', '{key1}', 'A'), 'A/1/true', 'the assessment is published');
SELECT is(pg_temp.keyed('vesna', '{key1}', 'A'), 'A/1/false', 'its repeat answers the same publication');
SELECT is(pg_temp.keyed('vesna', '{key2}', 'B', 2), 'B/2/true', 'the teacher corrects it');
SELECT is(pg_temp.keyed('vesna', '{key1}', 'A'), 'A/1/false', 'a late repeat answers the first publication');
SELECT is(pg_temp.chain(), 'A,B', 'and does not put it back over the correction');
SELECT pg_temp.remember('pubA', 'A'), pg_temp.remember('pubB', 'B');

-- 4. With the publication shown alone, no key: the same late request is refused.
SELECT is(pg_temp.expecting('vesna', 'A', 'NULL'), 'ZD409: conflict', 'late, from the time before any publication');
SELECT is(pg_temp.expecting('vesna', 'A', '{pubA}'), 'ZD409: conflict', 'late, from the time of the first publication');
SELECT is(pg_temp.expecting('vesna', 'C', '{other}'), 'ZD409: conflict', 'a publication that does not exist');
SELECT is(pg_temp.chain(), 'A,B', 'the refused publication is not kept');
SELECT is(pg_temp.expecting('vesna', 'C', '{pubB}', '{shown}'), 'C/true', 'the publication shown is the latest one');
SELECT is(pg_temp.expecting('vesna', 'C', '{pubB}', '{shown}'), 'C/false', 'an immediate repeat is answered and writes nothing');
SELECT is(pg_temp.expecting('vesna', 'C', '{pubB}', '{other}'), 'ZD409: conflict', 'the submission shown is compared as before');
SELECT is(pg_temp.expecting('vesna', 'D'), 'D/true', 'nothing is compared for a caller that was told nothing');
SELECT is(pg_temp.chain(), 'A,B,C,D', 'four publications');
SELECT pg_temp.remember('pubD', 'D');

-- 5. Both, and the key forgotten: the expected publication still holds.
SELECT is(pg_temp.keyed('vesna', '{key3}', 'E', 1, '{shown}', '{pubD}'), 'E/1/true', 'both guards let a fresh request through');
SELECT is(pg_temp.keyed('vesna', '{key4}', 'F'), 'F/1/true', 'a correction');
SELECT is(pg_temp.keyed('vesna', '{key3}', 'E', 1, '{shown}', '{pubD}'), 'E/1/false', 'the key answers a late repeat');
SET LOCAL ROLE ductus_identity;
DELETE FROM institution.request_key
 WHERE action = 'teacher.assessment-publication.post' AND request_key = '00000000-0000-4000-8000-000000493003';
RESET ROLE;
SELECT is(pg_temp.keyed('vesna', '{key3}', 'E', 1, '{shown}', '{pubD}'), 'ZD409: conflict', 'without the key the publication shown refuses it');
SELECT is(pg_temp.chain(), 'A,B,C,D,E,F', 'the correction stays the latest');

-- 6. The same key with one field changed is refused, each field on its own.
SELECT is(pg_temp.keyed('vesna', '{key1}', feedback, level, shown, latest, version, document), 'ZD409: conflict', label || ' under the key')
  FROM (VALUES
    ('G', 1, '-', '-', '0', 'doc-a', 'another justification'),
    (NULL, 1, '-', '-', '0', 'doc-a', 'no justification'),
    ('A', 2, '-', '-', '0', 'doc-a', 'another level'),
    ('A', 1, '-', '-', '1', 'doc-a', 'another version of the rubric'),
    ('A', 1, '{shown}', '-', '0', 'doc-a', 'a submission shown'),
    ('A', 1, 'NULL', '-', '0', 'doc-a', 'no submission shown, compared,'),
    ('A', 1, '-', '{pubA}', '0', 'doc-a', 'a publication shown'),
    ('A', 1, '-', 'NULL', '0', 'doc-a', 'no publication shown, compared,'),
    ('A', 1, '-', '-', '0', 'doc-d', 'another work')
  ) AS c (feedback, level, shown, latest, version, document, label);

-- 7. The key belongs to one person, and nobody else learns about the work or the key.
SELECT is(pg_temp.keyed('marko', '{key1}', 'M'), 'M/1/true', 'the second teacher uses the same value');
SELECT is(pg_temp.keyed(who, '{key1}', 'A'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('iva', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS t (who, expected);
SELECT is(pg_temp.expecting(who, 'A', '{pubA}'), expected, who || ' is not told that the publication differs')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS t (who, expected);
SELECT is(pg_temp.keyed('vesna', '{key1}', 'A', p_document => document), 'ZD403: forbidden',
  'an unknown or malformed work is one answer')
  FROM unnest(ARRAY['doc-nema', '', ' doc-a']) document;
SELECT is(pg_temp.keys(), 4::bigint, 'and none of them left a key');

-- 8. A relation that has ended: the repeat answers as to a stranger.
DELETE FROM institution.course_member WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.keyed('vesna', '{key1}', 'A'), 'ZD403: forbidden',
  'a teacher who left the course learns nothing from an own key');

SELECT * FROM finish();
ROLLBACK;
