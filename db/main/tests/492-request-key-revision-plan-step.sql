-- ARH-S9b: the shared request key (436-request-key.sql) on a step of the revision plan (migration
-- 20261227399700). A repeated request answers the number and the minute of the step it wrote and
-- writes nothing more, also after the other side has answered, where the same request without a key
-- would write a second step that stays. Every other field under the key is ZD409; a refused request
-- leaves its key free; access is checked on a repeat too (C-23). Two open connections are in
-- tests/db/request-key-revision-plan-step-race.integration.test.ts. All data here is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), repeat('a', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004920' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 1,
    '[{"text": "Prva stavka."}, {"text": "Druga stavka."}]'::jsonb) $$), '2', 'fixture: a plan of two items');
INSERT INTO ref SELECT 'plan', id FROM collaboration.revision_plan WHERE document_id = 'doc-a';
INSERT INTO ref SELECT 'item' || position, id FROM collaboration.revision_plan_item
  WHERE plan_id = pg_temp.id('plan');

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key WHERE action = 'work.revision-plan-steps.post';
  RESET ROLE;
  RETURN v_count;
END $$;
-- The key, the plan and the item are written as {name} placeholders of ref.
-- A step is stamped with clock_timestamp(), so its minute may be later than the one this transaction
-- began in; it is still a whole minute, never before the start and never in the future.
CREATE FUNCTION pg_temp.step(p_actor text, p_key text, p_kind text, p_state text, p_body text,
  p_item text DEFAULT '{item1}', p_plan text DEFAULT '{plan}', p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT step_seq || CASE WHEN step_minute = date_trunc('minute', step_minute, 'UTC')
                                 AND step_minute BETWEEN date_trunc('minute', now(), 'UTC') AND clock_timestamp()
                                THEN '' ELSE '@' || step_minute END
          FROM collaboration.add_revision_plan_step_with_key(%L, %s, %s, %s, %L, %L, %L) $q$,
    p_document, p_key, p_plan, p_item, p_kind, p_state, p_body))
$$;
CREATE FUNCTION pg_temp.steps(p_item text DEFAULT 'item1') RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(seq || '=' || state || coalesce(':' || body, ''), ',' ORDER BY seq), '')
    FROM collaboration.revision_plan_step WHERE item_id = pg_temp.id(p_item)
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s %s', proowner::regrole, provolatile, prosecdef, proconfig = ARRAY['search_path=""'],
                 (SELECT string_agg(r, ',' ORDER BY r)
                    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                      'ductus_evidence', 'ductus_queue', 'public']) r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE')))
     FROM pg_proc p
    WHERE p.oid = 'collaboration.add_revision_plan_step_with_key(text,uuid,uuid,uuid,text,text,text)'::regprocedure),
  'ductus_identity v t t ductus_app', 'the entry with a key is open to the web role alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the migration leaves no schema right behind');

-- 2. A refused request writes no step and leaves its key free.
SELECT is(pg_temp.step(actor, key, kind, state, body, item), expected, label)
  FROM (VALUES
    ('vesna', '{key1}', 'decision', 'accepted', NULL, '{item1}', 'ZD409: out of order', 'nothing to decide on yet'),
    ('ana', '{key1}', 'response', 'accepted', NULL, '{item1}', 'ZD422: invalid input', 'a state of the other kind'),
    ('ana', '{key1}', 'response', 'kept', ' ', '{item1}', 'ZD422: invalid input', 'a blank text'),
    ('ana', '{key1}', 'response', NULL, NULL, '{item1}', 'ZD422: invalid input', 'no state'),
    ('ana', '{key1}', 'note', 'kept', NULL, '{item1}', 'ZD422: invalid input', 'an unknown kind'),
    ('ana', '{key1}', NULL, 'kept', NULL, '{item1}', 'ZD422: invalid input', 'no kind'),
    ('ana', '{key1}', 'response', 'kept', NULL, '{plan}', 'ZD403: forbidden', 'an item that is not in the plan'),
    ('ana', 'NULL', 'response', 'kept', NULL, '{item1}', 'ZD422: invalid input', 'the variant with a key requires one')
  ) AS c (actor, key, kind, state, body, item, expected, label);
SELECT is(pg_temp.keys(), 0::bigint, 'none of them kept a key');
SELECT is(pg_temp.steps(), '', 'or wrote a step');

-- 3. A repeat, before and after the other side answers.
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.'), '1', 'the first answer is step 1');
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.'), '1', 'its repeat answers the same step');
SELECT is(pg_temp.step('vesna', '{key1}', 'decision', 'returned', 'Još jednom.'), '2',
  'the key belongs to one person: the teacher uses the same value');
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.'), '1',
  'a late repeat after the return still answers step 1');
SELECT is(pg_temp.steps(), '1=revised:Dopunjeno.,2=returned:Još jednom.', 'and writes no answer to the return');
SELECT is(pg_temp.step('ana', '{key2}', 'response', 'revised', 'Dopunjeno.'), '3', 'another press with the same text is a new answer');
SELECT is(pg_temp.step('vesna', '{key1}', 'decision', 'returned', 'Još jednom.'), '2',
  'a late repeat of the return does not return the new answer');
SELECT is(pg_temp.step('vesna', '{key2}', 'decision', 'accepted', NULL), '4', 'the teacher accepts');
SELECT is(pg_temp.step('vesna', '{key2}', 'decision', 'accepted', NULL), '4', 'and the repeat answers the same');
SELECT is(pg_temp.steps(), '1=revised:Dopunjeno.,2=returned:Još jednom.,3=revised:Dopunjeno.,4=accepted', 'four steps are kept');
SELECT is(pg_temp.keys(), 4::bigint, 'and four keys');

-- 4. The same key with one field changed is refused, each field on its own.
SELECT is(pg_temp.step('ana', '{key1}', 'response', state, body, item, plan), 'ZD409: conflict', label)
  FROM (VALUES
    ('kept', 'Dopunjeno.', '{item1}', '{plan}', 'another state under the key'),
    ('revised', 'Drugi tekst.', '{item1}', '{plan}', 'another text under the key'),
    ('revised', NULL, '{item1}', '{plan}', 'no text under the key'),
    ('revised', 'Dopunjeno.', '{item2}', '{plan}', 'another item under the key'),
    ('revised', 'Dopunjeno.', '{item1}', '{item2}', 'another plan under the key')
  ) AS c (state, body, item, plan, label);
SELECT is(pg_temp.steps('item2'), '', 'none of them wrote a step on the other item');

-- 5. Nobody else learns about the work or the key.
SELECT is(pg_temp.step(who, '{key1}', 'response', 'revised', 'Dopunjeno.'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'),
               ('marko', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t (who, expected);
SELECT is(pg_temp.step('ana', '{key1}', 'decision', 'returned', 'Još jednom.'), 'ZD403: forbidden',
  'the student does not decide, with a used key either');
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.', p_document => document), 'ZD403: forbidden',
  'an unknown or malformed work is one answer')
  FROM unnest(ARRAY['doc-nema', '', ' doc-a']) document;
SELECT is(pg_temp.keys(), 4::bigint, 'and none of them left a key');

-- 6. The same key and content for another work of the same student.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('z4', '00000000-0000-4000-8000-000000049204');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id('z4'), course_id, institution_id, 1, created_by FROM institution.assignment WHERE id = pg_temp.id('z1');
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id('z4'), 1, title, instructions, work_type, opens_at, due_at,
       ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
  FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 1;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-c', pg_temp.id('fak_a'), pg_temp.id('z4'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-c', pg_temp.id('fak_a'), 'project-c', pg_temp.id('ana'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-c', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64));
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.step('ana', '{key3}', 'response', 'revised', 'Dopunjeno.', p_document => 'doc-c'), 'ZD403: forbidden',
  'the plan is not of the second work');
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.', p_document => 'doc-c'), 'ZD409: conflict',
  'another work under the key is refused');

-- 7. A relation that has ended: the repeat answers as to a stranger.
DELETE FROM institution.course_member WHERE user_id = pg_temp.id('ana');
SELECT is(pg_temp.step('ana', '{key1}', 'response', 'revised', 'Dopunjeno.'), 'ZD403: forbidden',
  'a student who left the course learns nothing from an own key');

SELECT * FROM finish();
ROLLBACK;
