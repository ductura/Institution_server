-- ARH-S9b: the shared request key (436-request-key.sql) on the name of a saved point (migration
-- 20261227399600). A repeated request answers the first outcome and revision and names nothing more,
-- also after the work moved to a later revision; another name or work under the key is ZD409; a
-- request that keeps nothing leaves its key free; access is checked on a repeat too (C-23). Two open
-- connections are in tests/db/request-key-revision-point-race.integration.test.ts. All data here is
-- invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004910' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key WHERE action = 'work.checkpoints.post';
  RESET ROLE;
  RETURN v_count;
END $$;
-- The key is written as a {name} placeholder of ref.
CREATE FUNCTION pg_temp.point(p_actor text, p_key text, p_name text, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_point_with_key(%L, %s, %L) $q$, p_document, p_key, p_name))
$$;
CREATE FUNCTION pg_temp.records() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(revision || '=' || name, ',' ORDER BY revision), '')
    FROM evidence.revision_point
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters), as in 312.
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_revision > 1 THEN repeat(
                         (ARRAY['b', 'c', '7', '8', '9'])[(p_revision - 1)::int], 64) END),
    p_revision - 1, repeat(p_from, 64), repeat(p_to, 64), repeat(p_segment_hash, 64))
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s %s', proowner::regrole, provolatile, prosecdef, proconfig = ARRAY['search_path=""'],
                 (SELECT string_agg(r, ',' ORDER BY r)
                    FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                      'ductus_evidence', 'ductus_queue', 'public']) r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE')))
     FROM pg_proc p WHERE p.oid = 'app.record_revision_point_with_key(text,uuid,text)'::regprocedure),
  'ductus_identity v t t ductus_app', 'the entry with a key is open to the web role alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- 2. A request that keeps nothing leaves its key free.
SELECT is(pg_temp.point('ana', '{key1}', 'Prva točka'), 'no_saved_revision', 'a work at revision 0 has no point to name');
SELECT is(pg_temp.keys(), 0::bigint, 'and the key is not kept');
SELECT is(pg_temp.commit(1, 'a', 'd', 'b'), 'reserved', 'fixture: revision 1 is d');
SELECT is(pg_temp.point('ana', '{key1}', ' '), 'ZD422: invalid input', 'a malformed name is refused');
SELECT is(pg_temp.point('ana', 'NULL', 'Prva točka'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.keys(), 0::bigint, 'and leaves the key free too');
SELECT is(pg_temp.point('ana', '{key1}', 'Prva točka'), 'saved@1', 'the same press works once the work is saved');

-- 3. A repeat, before and after the work moves on.
SELECT is(pg_temp.point('ana', '{key1}', 'Prva točka'), 'saved@1', 'a repeat answers the first outcome');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c'), 'reserved', 'fixture: revision 2 is e');
SELECT is(pg_temp.point('ana', '{key1}', 'Prva točka'), 'saved@1', 'also when the work is at a later revision');
SELECT is(pg_temp.records(), '1=Prva točka', 'and the later revision gets no name');
SELECT is(pg_temp.point('ana', '{key1}', 'Druga točka'), 'ZD409: conflict', 'another name under the key is refused');
SELECT is(pg_temp.point('ana', '{key2}', 'Druga točka'), 'saved@2', 'another press names the revision the work is at');
SELECT is(pg_temp.point('ana', '{key3}', 'Treća točka'), 'already_saved@2', 'a third keeps the name that is there');
SELECT is(pg_temp.commit(3, 'e', 'f', '7'), 'reserved', 'fixture: revision 3 is f');
SELECT is(pg_temp.point('ana', '{key3}', 'Treća točka'), 'already_saved@2', 'and its repeat answers the same');
SELECT is(pg_temp.records(), '1=Prva točka,2=Druga točka', 'two names are kept');
SELECT is(pg_temp.keys(), 3::bigint, 'and three keys');

-- 4. Nobody else learns about the work or the key.
SELECT is(pg_temp.point(who, '{key1}', 'Prva točka'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('boris', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'), ('petra', 'not_found'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.point('ana', '{key4}', 'Prva točka', document), 'not_found', 'an unknown or malformed work is one answer')
  FROM unnest(ARRAY['doc-nema', '', ' doc-a', repeat('a', 300)]) document;
SELECT is(pg_temp.keys(), 3::bigint, 'and none of them left a key');

-- 5. The key belongs to one work: ana has a second one, in another assignment of the same course.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('z4', '00000000-0000-4000-8000-000000049104');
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
  ('doc-c', pg_temp.id('fak_a'), 'project-c', pg_temp.id('ana'), pg_temp.h('a'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-c', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('a'));
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.point('ana', '{key4}', 'Prva točka', 'doc-c'), 'no_saved_revision', 'ana reaches the second work');
SELECT is(pg_temp.point('ana', '{key1}', 'Prva točka', 'doc-c'), 'ZD409: conflict', 'the same name for another work under the key is refused');

-- 6. The largest revision the answer can hold survives the way back.
SELECT is(('x' || right(replace(lpad('1' || lpad(to_hex(n), 16, '0'), 32, '0')::uuid::text, '-', ''), 16))::bit(64)::bigint, n,
  format('revision %s is read back as written', n))
  FROM unnest(ARRAY[1, 4294967296, 9007199254740991]::bigint[]) n;

SELECT * FROM finish();
ROLLBACK;
