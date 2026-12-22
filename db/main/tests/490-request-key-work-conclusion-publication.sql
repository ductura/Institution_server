-- ARH-S9b: the shared request key (436-request-key.sql) on the publication of the closing review
-- that names the submission shown (migration 20261227399500). The request carries no text, so the
-- same request without a key publishes whatever the draft holds when it arrives, and a publication
-- stays. With a key a repeat publishes nothing, also after the teacher has gone on writing. Another
-- submission or work under the key is ZD409; a refused request leaves its key free; access is
-- checked on a repeat too (C-23). Two open connections are in
-- tests/db/request-key-work-conclusion-publication-race.integration.test.ts. All data is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 is not (as 336).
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
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000490e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000490e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Marko teaches K1 too: a second teacher of the same work, with keys and a draft of the own.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004900' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES ('other', '00000000-0000-4000-8000-000000490e02');
INSERT INTO ref SELECT 'shown', id FROM evidence.submission
  WHERE submission_request_id = '00000000-0000-4000-8000-000000490e01';

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key
   WHERE action = 'teacher.work-conclusion-publish-for-submission.post';
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.published() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT coalesce(string_agg(body, ',' ORDER BY published_at, body), '') INTO v FROM collaboration.work_conclusion_publication;
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.save(p_actor text, p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_body, '-') || ' | ' || coalesce(published_body, '-')
          FROM collaboration.save_work_conclusion_draft('doc-a', %L) $q$, p_body))
$$;
-- The key and the submission are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.publish(p_actor text, p_key text, p_shown text DEFAULT '{shown}', p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_body, '-') || ' | ' || coalesce(published_body, '-') || ' | ' || (published_at IS NOT NULL)
          FROM collaboration.publish_work_conclusion_for_submission_with_key(%L, %s, %s) $q$,
    p_document, p_key, p_shown))
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s %s', proowner::regrole, provolatile, prosecdef, proconfig = ARRAY['search_path=""'],
                 (SELECT string_agg(r, ',' ORDER BY r)
                    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                      'ductus_evidence', 'ductus_queue', 'public']) r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE')))
     FROM pg_proc p
    WHERE p.oid = 'collaboration.publish_work_conclusion_for_submission_with_key(text,uuid,uuid)'::regprocedure),
  'ductus_identity v t t ductus_app', 'the entry with a key is open to the web role alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the migration leaves no schema right behind');

-- 2. A refused request publishes nothing and leaves its key free.
SELECT matches(pg_temp.publish('vesna', '{key1}'), '^ZD4(04|09|22)', 'there is no draft to publish');
SELECT is(pg_temp.save('vesna', 'Prva inačica.'), 'Prva inačica. | -', 'fixture: a draft');
SELECT is(pg_temp.publish('vesna', '{key1}', '{other}'), 'ZD409: conflict', 'another submission than the live one');
SELECT is(pg_temp.publish('vesna', '{key1}', 'NULL'), 'ZD409: conflict', 'none shown, one is there');
SELECT is(pg_temp.publish('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.keys(), 0::bigint, 'none of them kept a key');
SELECT is(pg_temp.published(), '', 'or published');

-- 3. A repeat, before and after the teacher writes on.
SELECT is(pg_temp.publish('vesna', '{key1}'), 'Prva inačica. | Prva inačica. | true', 'the review is published');
SELECT is(pg_temp.publish('vesna', '{key1}'), 'Prva inačica. | Prva inačica. | true', 'its repeat answers the same');
SELECT is(pg_temp.save('vesna', 'Nedovršeno.'), 'Nedovršeno. | Prva inačica.', 'the teacher writes on');
SELECT is(pg_temp.publish('vesna', '{key1}'), 'Nedovršeno. | Prva inačica. | true',
  'a late repeat answers the draft and the publication as they are');
SELECT is(pg_temp.published(), 'Prva inačica.', 'and does not publish the unfinished draft');
SELECT is(pg_temp.publish('vesna', '{key2}'), 'Nedovršeno. | Nedovršeno. | true', 'another press publishes it');
SELECT is(pg_temp.save('marko', 'Markova.'), 'Markova. | Nedovršeno.', 'the second teacher has an own draft');
SELECT is(pg_temp.publish('marko', '{key1}'), 'Markova. | Markova. | true',
  'the key belongs to one person: the second teacher uses the same value');
SELECT is(pg_temp.keys(), 3::bigint, 'three keys');

-- 4. The same key with one field changed is refused, each field on its own.
SELECT is(pg_temp.publish('vesna', '{key1}', shown), 'ZD409: conflict', label)
  FROM (VALUES ('{other}', 'another submission under the key'), ('NULL', 'no submission under the key')) AS c (shown, label);

-- 5. Nobody else learns about the work or the key.
SELECT is(pg_temp.publish(who, '{key1}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('iva', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS t (who, expected);
SELECT is(pg_temp.publish('vesna', '{key1}', p_document => document), 'ZD403: forbidden',
  'an unknown or malformed work is one answer')
  FROM unnest(ARRAY['doc-nema', '', ' doc-a']) document;

-- 6. The same key for another work of the same teacher.
SELECT is(pg_temp.publish('vesna', '{key1}', p_document => 'doc-d'), 'ZD409: conflict',
  'another work under the key is refused');
SELECT is(pg_temp.keys(), 3::bigint, 'and none of them left a key');

-- 7. A relation that has ended: the repeat answers as to a stranger.
DELETE FROM institution.course_member WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.publish('vesna', '{key1}'), 'ZD403: forbidden',
  'a teacher who left the course learns nothing from an own key');

SELECT * FROM finish();
ROLLBACK;
