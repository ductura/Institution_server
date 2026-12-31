-- OC-8, OC-133: the published text for a single criterion (migrations 20261231150000 and
-- 20261231150100). "Not applicable" always has its reason and never a level; a criterion with neither
-- is not assessed, which is refused until the teacher confirms it and is never the lowest level. Only
-- the relation gives access (C-23). All data is invented.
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
VALUES ('00000000-0000-4000-8000-000000561e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at,
       (SELECT z1_due FROM due),
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000561e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Marko teaches K1 too: a second teacher of the same work.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000005610' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES ('other', '00000000-0000-4000-8000-000000561e02');
INSERT INTO ref SELECT 'shown', id FROM evidence.submission
  WHERE submission_request_id = '00000000-0000-4000-8000-000000561e01';


CREATE TEMP TABLE criteria AS
SELECT criterion_id FROM collaboration.rubric_criterion_ids(pg_temp.id('z1')) WHERE rubric_version = 0;

CREATE FUNCTION pg_temp.x(p_criterion text, p_text text, p_none boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('criterionId', p_criterion, 'explanation', p_text, 'notApplicable', p_none)
$$;
-- Levels 'topic=1'; the answer is the levels, the feedback, the texts (N marks "not applicable") and created.
CREATE FUNCTION pg_temp.explained(p_actor text, p_explanations jsonb, p_levels text DEFAULT 'topic=1',
  p_feedback text DEFAULT NULL, p_all boolean DEFAULT false, p_key text DEFAULT 'NULL', p_shown text DEFAULT '-',
  p_latest text DEFAULT '-', p_document text DEFAULT 'doc-a', p_version integer DEFAULT 0)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws('/',
          (SELECT string_agg((l ->> 'criterionId') || '=' || (l ->> 'level'), ',') FROM jsonb_array_elements(selected_levels) l),
          feedback,
          (SELECT string_agg((t ->> 'criterionId') || ':' || (t ->> 'explanation')
                    || CASE WHEN (t ->> 'notApplicable')::boolean THEN ':N' ELSE '' END, ',')
             FROM jsonb_array_elements(criterion_explanations) t), created::text)
          FROM collaboration.publish_assessment_explained(%L, %s, %s, %s, %s, %s, %s, %L, %L, %L, %L) $q$,
    p_document, p_key, (p_shown <> '-')::text, CASE p_shown WHEN '-' THEN 'NULL' ELSE p_shown END,
    (p_latest <> '-')::text, CASE p_latest WHEN '-' THEN 'NULL' ELSE p_latest END, p_version,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('criterionId', split_part(e, '=', 1), 'level', split_part(e, '=', 2)::integer)), '[]')
       FROM unnest(string_to_array(p_levels, ',')) e),
    p_feedback, p_explanations, p_all))
$$;
CREATE FUNCTION pg_temp.latest(p_name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT id INTO v FROM collaboration.assessment_publication p WHERE document_id = 'doc-a'
     AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_publication n WHERE n.replaces_id = p.id);
  RESET ROLE;
  DELETE FROM ref WHERE name = p_name;
  INSERT INTO ref VALUES (p_name, v);
END $$;
CREATE FUNCTION pg_temp.total() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT (SELECT count(*) FROM collaboration.assessment_publication WHERE document_id = 'doc-a') || '/'
      || (SELECT count(*) FROM institution.request_key WHERE action = 'teacher.assessment-publication.post') INTO v;
  RESET ROLE;
  RETURN v;
END $$;

-- 1. Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s %s', proowner::regrole, provolatile, prosecdef, proconfig = ARRAY['search_path=""'],
                 (SELECT string_agg(r, ',' ORDER BY r)
                    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                      'ductus_evidence', 'ductus_queue', 'public']) r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE')))
     FROM pg_proc p WHERE p.oid = f::regprocedure), expected, 'who can call ' || f)
  FROM (VALUES
    ('collaboration.publish_assessment_explained(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text,jsonb,boolean)',
     'ductus_identity v t t ductus_app'),
    ('collaboration.publish_assessment_explained_one(text,integer,jsonb,text,jsonb,boolean)', 'ductus_identity v t t '),
    ('collaboration.publish_assessment_one(text,integer,jsonb,text)', 'ductus_identity v t t ')) AS c (f, expected);
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is((SELECT string_agg(conname || ' ' || convalidated, ',' ORDER BY conname) FROM pg_constraint
            WHERE conrelid = 'collaboration.assessment_publication'::regclass
              AND conname IN ('assessment_publication_content_check', 'assessment_publication_explanations_check',
                              'assessment_publication_check2')),
  'assessment_publication_content_check true,assessment_publication_explanations_check true',
  'both checks hold for every row, the replaced one is gone');

-- 2. What is refused writes nothing and leaves its key free.
SELECT is(pg_temp.explained('vesna', texts, levels, p_all => every, p_key => '{key1}'), 'ZD422: invalid input', label)
  FROM (VALUES
    (jsonb_build_array(pg_temp.x('topic', 'A', true)), 'topic=1', false, 'a level and "not applicable" for one criterion'),
    (jsonb_build_array(pg_temp.x('topic', '', true)), NULL, false, '"not applicable" without a reason'),
    (jsonb_build_array(pg_temp.x('topic', '  ')), NULL, false, 'a blank text'),
    (jsonb_build_array(pg_temp.x('topic', repeat('a', 2001))), NULL, false, 'a text that is too long'),
    (jsonb_build_array(pg_temp.x('topic', NULL)), NULL, false, 'no text'),
    (jsonb_build_array(pg_temp.x('topic', 'A', NULL)), NULL, false, 'nothing said about applicability'),
    (jsonb_build_array(pg_temp.x('topic', 'A') || '{"level": 1}'), NULL, false, 'another field'),
    (jsonb_build_array(pg_temp.x('topic', 'A'), pg_temp.x('topic', 'B')), NULL, false, 'a criterion twice'),
    (jsonb_build_array(pg_temp.x('nepoznat', 'A')), 'topic=1', false, 'a criterion the rubric does not have'),
    ('["topic"]', 'topic=1', false, 'an entry that is not an object'),
    ('{}', 'topic=1', false, 'texts that are not a list'),
    ('[]', NULL, false, 'nothing at all'),
    (NULL, NULL, false, 'nothing at all, without a list'),
    (NULL, 'topic=1', true, 'criteria left without an assessment, not confirmed'),
    (jsonb_build_array(pg_temp.x('sources', 'A')), 'topic=1', true, 'a text alone does not assess a criterion'),
    (NULL, 'topic=1', NULL, 'no answer whether every criterion is assessed')
  ) AS c (texts, levels, every, label);
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A')), p_document => 'doc-d'),
  'ZD409: not submitted', 'a work that is not submitted');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A')), p_version => 7),
  'ZD409: conflict', 'another version of the rubric');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A')), p_shown => '{other}'),
  'ZD409: conflict', 'another submission than the live one');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A')), p_latest => '{other}'),
  'ZD409: conflict', 'a publication shown, none is there');
SELECT is(pg_temp.total(), '0/0', 'none of them published or kept a key');

-- 3. Only the relation opens it.
SELECT is(pg_temp.explained(who, jsonb_build_array(pg_temp.x('topic', 'A')), p_key => '{key1}'), expected,
  who || ' publishes nothing')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('iva', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS t (who, expected);
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A')), p_document => document),
  'ZD403: forbidden', 'an unknown or malformed work is one answer')
  FROM unnest(ARRAY['doc-nema', '', ' doc-a']) document;

-- 4. Texts, the same content again, corrections.
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('sources', 'B', true), pg_temp.x('topic', 'A'))),
  'topic=1/topic:A,sources:B:N/true', 'the texts are kept in the order of the rubric');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'A'), pg_temp.x('sources', 'B', true))),
  'topic=1/topic:A,sources:B:N/false', 'the same content adds nothing');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'C'), pg_temp.x('sources', 'B', true))),
  'topic=1/topic:C,sources:B:N/true', 'another text is a correction');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'C'), pg_temp.x('sources', 'B'))),
  'topic=1/topic:C,sources:B/true', 'so is a criterion that applies after all');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'D')), NULL), 'topic:D/true', 'a text alone is a publication');
SELECT is(pg_temp.total(), '4/0', 'every one of them is kept');
SELECT is(pg_temp.ask('ana', $$ SELECT criterion_explanations::text || selected_levels::text || coalesce(feedback, '-')
                                  FROM collaboration.read_assessment_publication('doc-a') $$),
  jsonb_build_array(pg_temp.x('topic', 'D'))::text || '[]-', 'the student reads the latest one');
SELECT isnt(coalesce(pg_temp.ask(who, $$ SELECT criterion_explanations::text
                                  FROM collaboration.read_assessment_publication('doc-a') $$), '-') LIKE '%"D"%', true,
  who || ' does not')
  FROM unnest(ARRAY['dora', 'boris', 'iva', 'petra', 'anon']) who;

-- 5. A gap is refused until it is confirmed; when everything is assessed there is nothing to confirm.
SELECT is(pg_temp.explained('vesna', NULL, 'topic=1'), 'topic=1/true', 'a confirmed gap is published and stays without a level');
SELECT is(pg_temp.explained('vesna',
    (SELECT jsonb_agg(pg_temp.x(c.criterion_id, 'E', true)) FROM criteria c WHERE c.criterion_id <> 'topic'), 'topic=0', p_all => true)
    LIKE 'topic=0/%:E:N/true', true, 'a level or "not applicable" for every criterion');

-- 6. The older functions: they know no texts, so over a publication with texts they make a correction.
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment('doc-a', 0,
    '[{"criterionId": "topic", "level": 0}]', NULL) $$), 'true', 'the same levels without the texts are another content');
SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(criterion_explanations::text, 'none')
                                  FROM collaboration.read_assessment_publication('doc-a') $$), 'none', 'and the student reads no text');
SELECT is(pg_temp.explained('vesna', NULL, 'topic=0'), 'topic=0/false', 'without texts both write the same content');

-- 7. The key, alone and across the function without texts; the publication shown.
SELECT pg_temp.latest('pub0');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'K')), p_key => '{key1}', p_shown => '{shown}', p_latest => '{pub0}'),
  'topic=1/topic:K/true', 'published over what the teacher was shown');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'L')), p_key => '{key2}'), 'topic=1/topic:L/true', 'a correction');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'K')), p_key => '{key1}', p_shown => '{shown}', p_latest => '{pub0}'),
  'topic=1/topic:K/false', 'a late repeat answers its first publication');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'K')), p_latest => '{pub0}'),
  'ZD409: conflict', 'without the key the publication shown refuses it');
SELECT is(pg_temp.explained('vesna', texts, p_key => '{key2}'), 'ZD409: conflict', label || ' under the key')
  FROM (VALUES (jsonb_build_array(pg_temp.x('topic', 'M')), 'another text'), (NULL, 'no text'),
               (jsonb_build_array(pg_temp.x('sources', 'L', true)), 'another criterion')) AS c (texts, label);
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment_with_key('doc-a', {key2}, false, NULL,
    false, NULL, 0, '[{"criterionId": "topic", "level": 1}]', NULL) $$), 'ZD409: conflict', 'the older function sees the same key');
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment_with_key('doc-a', {key3}, false, NULL,
    false, NULL, 0, '[{"criterionId": "topic", "level": 1}]', NULL) $$), 'true', 'a request without texts under the older function');
SELECT is(pg_temp.explained('vesna', NULL, p_key => '{key3}'), 'topic=1/false', 'is repeated by the new one');
SELECT is(pg_temp.explained('marko', jsonb_build_array(pg_temp.x('topic', 'M')), p_key => '{key1}'), 'topic=1/topic:M/true',
  'the key belongs to one person');

-- 8. The table keeps no empty list, and only the function writes.
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  INSERT INTO collaboration.assessment_publication
    SELECT (jsonb_populate_record(p, jsonb_build_object('id', gen_random_uuid(), 'replaces_id', p.id, 'criterion_explanations', '[]'::jsonb))).*
      FROM collaboration.assessment_publication p WHERE document_id = 'doc-a'
       AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_publication n WHERE n.replaces_id = p.id);
  PERFORM set_config('test.empty', 'stored', true);
EXCEPTION WHEN check_violation THEN
  PERFORM set_config('test.empty', 'refused', true);
END $$;
RESET ROLE;
SELECT is(current_setting('test.empty'), 'refused', 'an empty list is not stored');

-- 9. A relation that has ended.
DELETE FROM institution.course_member WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.explained('vesna', jsonb_build_array(pg_temp.x('topic', 'K')), p_key => '{key1}', p_shown => '{shown}', p_latest => '{pub0}'),
  'ZD403: forbidden', 'a teacher who left the course learns nothing from an own key');

SELECT * FROM finish();
ROLLBACK;
