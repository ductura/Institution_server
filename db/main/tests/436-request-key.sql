-- ARH-C1: one request key for the whole server (migration 20261227380000): a repeated grade or
-- rubric mark with the same key writes once, another content under the key is ZD409, and nobody
-- without the relation to the work learns whether a key was used (C-23). Two open connections are in
-- tests/db/request-key-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;

INSERT INTO ref VALUES
  ('q1', '00000000-0000-4000-8000-000000436e01'), ('q2', '00000000-0000-4000-8000-000000436e02'),
  ('k-grade', '00000000-0000-4000-8000-000000436a01'), ('k-refused', '00000000-0000-4000-8000-000000436a02'),
  ('k-points', '00000000-0000-4000-8000-000000436a03'), ('k-mark', '00000000-0000-4000-8000-000000436a04'),
  ('k-work', '00000000-0000-4000-8000-000000436a05'), ('k-second', '00000000-0000-4000-8000-000000436a06'), ('k-again', '00000000-0000-4000-8000-000000436a07'),
  ('k-fields', '00000000-0000-4000-8000-000000436a08'),
  ('k-new', '00000000-0000-4000-8000-000000436aff'),
  ('other', '00000000-0000-4000-8000-000000436eff');

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day';
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
RESET ROLE;

-- Ana's attempt on doc-a, asked and recorded as their owner writes them.
CREATE FUNCTION pg_temp.requested(p_attempt integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_request (
    id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
    revision, content_hash, requested_at, attempt)
  VALUES (pg_temp.id('q' || p_attempt), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
    pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour' + p_attempt * interval '1 minute', p_attempt);
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.recorded(p_attempt integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission (
    submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
    artifact_hash, requested_at, due_at, recorded_at)
  SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
         q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
    FROM evidence.submission_request q WHERE q.id = pg_temp.id('q' || p_attempt);
  RESET ROLE;
  INSERT INTO ref SELECT 's' || p_attempt, s.id::text FROM evidence.submission s
   WHERE s.submission_request_id = pg_temp.id('q' || p_attempt);
END $$;
-- Boris is a student of another course and a co-mentor of Ana's work by work grant.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;

-- p_key and p_sub are names in ref, or NULL.
CREATE FUNCTION pg_temp.grade(p_actor text, p_key text, p_sub text, p_grade text, p_reason text DEFAULT NULL,
                              p_points text DEFAULT NULL, p_max text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.put_work_grade_with_key(''doc-a'', %L::uuid, %L::uuid, %L, %L, false, %L, %L::numeric, %L::numeric)::text',
    (SELECT val FROM ref WHERE name = p_key), (SELECT val FROM ref WHERE name = p_sub), p_grade, p_reason,
    p_points IS NULL, p_points, p_max))
$$;
CREATE FUNCTION pg_temp.mark(p_actor text, p_key text, p_sub text, p_level integer, p_note text DEFAULT 'Izmišljeno.') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.save_work_rubric_mark_with_key(''doc-a'', %L::uuid, %L::uuid, ''topic'', %L::smallint, %L)::text',
    (SELECT val FROM ref WHERE name = p_key), (SELECT val FROM ref WHERE name = p_sub), p_level, p_note))
$$;
CREATE FUNCTION pg_temp.written() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM collaboration.work_grade g WHERE g.document_id = 'doc-a') || ' / '
      || coalesce((SELECT string_agg(m.level::text, ',') FROM collaboration.work_rubric_level m
                    WHERE m.document_id = 'doc-a'), '-')
$$;
CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.age(p_key text, p_age interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  UPDATE institution.request_key SET created_at = now() - p_age WHERE request_key = pg_temp.id(p_key);
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.purge(p_before timestamptz) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_result text;
BEGIN
  SET LOCAL ROLE ductus_retention;
  BEGIN
    v_result := app.purge_request_keys(p_before)::text;
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE || ': ' || SQLERRM;
  END;
  RESET ROLE;
  RETURN v_result;
END $$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default"
    FROM unnest(ARRAY[
      'institution.request_key_retention()',
      'institution.take_request_key(text, uuid, jsonb)',
      'institution.record_request_key(text, uuid, uuid)',
      'app.purge_request_keys(timestamptz)',
      'collaboration.put_work_grade_with_key(text, uuid, uuid, text, text, boolean, boolean, numeric, numeric)',
      'collaboration.save_work_rubric_mark_with_key(text, uuid, uuid, text, smallint, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('institution.request_key_retention()', 'ductus_identity', false, true, NULL),
            ('institution.take_request_key(text, uuid, jsonb)', 'ductus_identity', false, true, NULL),
            ('institution.record_request_key(text, uuid, uuid)', 'ductus_identity', false, true, NULL),
            ('app.purge_request_keys(timestamptz)', 'ductus_identity', true, true, 'ductus_retention'),
            ('collaboration.put_work_grade_with_key(text, uuid, uuid, text, text, boolean, boolean, numeric, numeric)',
             'ductus_identity', true, true, 'ductus_app'),
            ('collaboration.save_work_rubric_mark_with_key(text, uuid, uuid, text, smallint, text)',
             'ductus_identity', true, true, 'ductus_app') $$,
  'the shared parts are closed to every runtime role, the writes are open to the app, the purge to retention');
SELECT is_empty($$
  SELECT p.proname FROM pg_proc p, aclexplode(p.proacl) a
   WHERE a.grantee = 0 AND p.proname IN ('request_key_retention', 'take_request_key', 'record_request_key',
     'purge_request_keys', 'put_work_grade_with_key', 'save_work_rubric_mark_with_key') $$,
  'and none is open to PUBLIC');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the table has forced RLS')
  FROM pg_class c WHERE c.oid = 'institution.request_key'::regclass;
SELECT is_empty($$
  SELECT r.rolname, v.p FROM pg_roles r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) v (p)
   WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
     AND has_table_privilege(r.oid, 'institution.request_key', v.p) $$,
  'no runtime role has a privilege on the table');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.request_key'),
  '42501: permission denied for table request_key', 'not even the account that sent the key reads it');

-- 2. The first request, its repeat and another content.
SELECT pg_temp.requested(1);
SELECT pg_temp.recorded(1);
SELECT is(pg_temp.grade('vesna', NULL, 's1', '4'), 'ZD422: invalid input', 'the call with a key needs one');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '4'), 'true', 'the key is new: the grade is written');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '4'), 'false', 'the repeat writes nothing');
SELECT is(pg_temp.written(), '1 / -', 'one grade');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '5', 'Izmišljeni razlog.'), 'ZD409: conflict', 'another grade under the key is a conflict');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '4', 'Izmišljeni razlog.'), 'ZD409: conflict', 'so is another reason');
SELECT is(pg_temp.grade('vesna', 'k-grade', NULL, '4'), 'ZD409: conflict', 'and the grade without the submission');
SELECT is(pg_temp.grade('vesna', 'k-new', 's1', '3', 'Izmišljeni razlog.'), 'true', 'another key writes a newer grade');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '4'), 'false', 'the old key after the newer grade writes nothing');
SELECT is(pg_temp.written(), '2 / -', 'the newer grade stays the last');

-- 3. The mark; a key belongs to its action.
SELECT is(pg_temp.mark('vesna', NULL, 's1', 2), 'ZD422: invalid input', 'the mark with a key needs one');
SELECT is(pg_temp.mark('vesna', 'k-mark', NULL, 2), 'ZD422: invalid input', 'and the submission');
SELECT is(pg_temp.mark('vesna', 'k-mark', 's1', 2), 'true', 'the first mark is written');
SELECT is(pg_temp.mark('vesna', 'k-mark', 's1', 2), 'false', 'the second writes nothing');
SELECT is(pg_temp.mark('vesna', 'k-mark', 's1', 2, 'Drugo.'), 'ZD409: conflict', 'another note is a conflict');
SELECT is(pg_temp.mark('vesna', 'k-grade', 's1', 1), 'true', 'the key of a grade is new for a mark');
SELECT is(pg_temp.mark('vesna', 'k-mark', 's1', 2), 'false', 'the old key after the newer mark is still a repeat');
SELECT is(pg_temp.written(), '2 / 1', 'and does not bring the old mark back');

-- 4. A refused write gives its key back.
SELECT is(pg_temp.grade('vesna', 'k-refused', 'other', '5', 'Izmišljeni razlog.'), 'ZD409: conflict', 'a wrong submission is refused');
SELECT is(pg_temp.grade('vesna', 'k-refused', 's1', '5', 'Izmišljeni razlog.'), 'true', 'the same key then writes');
SELECT is(pg_temp.mark('vesna', 'k-refused', 'other', 2), 'ZD409: conflict', 'a wrong submission is refused for the mark');
SELECT is(pg_temp.mark('vesna', 'k-refused', 's1', 2), 'true', 'the same key then writes the mark');

-- 5. Points are compared as numbers.
SELECT is(pg_temp.grade('vesna', 'k-points', 's1', '5', 'Izmišljeni razlog.', '8.50', '10'), 'true', 'a grade with points');
SELECT is(pg_temp.grade('vesna', 'k-points', 's1', '5', 'Izmišljeni razlog.', '8.5', '10.0'), 'false', 'the same points written otherwise');
SELECT is(pg_temp.grade('vesna', 'k-points', 's1', '5', 'Izmišljeni razlog.', '8.4', '10'), 'ZD409: conflict', 'other points are a conflict');

-- 6. C-23: without the relation the answer never depends on the key.
SELECT is(pg_temp.grade(a, k, 's1', '4'), 'ZD403: forbidden', format('grade: %s with %s', a, coalesce(k, 'no key')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['k-grade', 'other', NULL]) k;
SELECT is(pg_temp.mark(a, k, 's1', 2), 'ZD403: forbidden', format('mark: %s with %s', a, coalesce(k, 'no key')))
  FROM unnest(ARRAY['marko', 'iva', 'ana', 'dora', 'boris', 'petra']) a, unnest(ARRAY['k-mark', 'other', NULL]) k;
SELECT is(pg_temp.grade('anon', 'k-grade', 's1', '4'), 'ZD401: not authenticated', 'no session, no answer');

-- 7. The key of one account is new for another teacher of the same work.
SELECT is(pg_temp.keys(), 7::bigint, 'one row for each key that wrote');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT a.course_id, a.institution_id, pg_temp.id('marko'), 'teacher' FROM institution.assignment a WHERE a.id = pg_temp.id('z1');
SELECT is(pg_temp.mark('marko', 'k-mark', 's1', 1, 'Drugo.'), 'true', 'other content under the key of Vesna is no conflict for Marko');
SELECT is(pg_temp.mark('vesna', 'k-mark', 's1', 2), 'false', 'and the key of Vesna still answers hers');
SELECT is(pg_temp.keys(), 8::bigint, 'each has a row of their own');
-- The right is checked before the key, on a repeat as well.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('marko')
   AND course_id = (SELECT course_id FROM institution.assignment WHERE id = pg_temp.id('z1'));
SELECT is(pg_temp.mark('marko', 'k-mark', 's1', 1, 'Drugo.'), 'ZD403: forbidden', 'a teacher whose relation ended gets no repeat');

-- 8. What is kept: no text, no grade, no mark. email_sent_count is a number of e-mails (437), never of a person.
SELECT columns_are('institution', 'request_key', ARRAY['institution_id', 'user_id', 'action', 'request_key',
  'content_digest', 'outcome_id', 'recorded_at', 'created_at', 'email_sent_count'], 'the row has no column for a content');
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', $$SELECT count(*)::text FROM institution.request_key
  WHERE recorded_at IS NOT NULL AND outcome_id IS NULL AND octet_length(content_digest) = 32$$),
  '8', 'every key has its outcome recorded, and none of these two actions keeps an id');

-- 9. Twenty-four hours.
SELECT pg_temp.age('k-grade', interval '23 hours 59 minutes');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '4'), 'false', 'a key younger than a day still answers');
SELECT pg_temp.age('k-grade', interval '24 hours');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '2', 'Izmišljeni razlog.'), 'true', 'after a day the key is new, before any purge');
SELECT is(pg_temp.grade('vesna', 'k-grade', 's1', '2', 'Izmišljeni razlog.'), 'false', 'and holds the new content');

-- 10. The purge.
SELECT is(pg_temp.purge(c), 'ZD422: invalid input', format('no purge before %s', coalesce(c::text, 'nothing')))
  FROM unnest(ARRAY[NULL, 'infinity', '-infinity', now(), now() - interval '23 hours 59 minutes']::timestamptz[]) c;
SELECT is(pg_temp.purge(now() - interval '24 hours'), '0', 'no key is old enough');
SELECT pg_temp.age('k-points', interval '25 hours');
SELECT is(pg_temp.purge(now() - interval '24 hours'), '1', 'the old key is removed');
SELECT is(pg_temp.purge(now() - interval '24 hours'), '0', 'once');
SELECT is(pg_temp.keys(), 7::bigint, 'the others stay');
SELECT is(pg_temp.ask('vesna', 'SELECT app.purge_request_keys(now() - interval ''25 hours'')::text'),
  '42501: permission denied for function purge_request_keys', 'the app cannot purge');

-- 11. The shared parts: an id as the outcome, and no key taken twice or recorded without being taken.
CREATE FUNCTION pg_temp.shared(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', 'vesna', p_sql) $$;
SELECT is(pg_temp.shared($$ SELECT t::text FROM institution.take_request_key('test.action', {k-new}::uuid, '{"a": 1}') t $$), '(f,)', 'a new key');
SELECT is(pg_temp.shared($$ SELECT t::text FROM institution.take_request_key('test.action', {k-new}::uuid, '{"a": 1}') t $$), 'ZD409: conflict', 'taken twice before an outcome');
SELECT is(pg_temp.shared($$ SELECT institution.record_request_key('test.action', {k-new}::uuid, {other}::uuid)::text $$), '', 'its outcome');
SELECT is(pg_temp.shared($$ SELECT t::text FROM institution.take_request_key('test.action', {k-new}::uuid, '{"a": 1}') t $$),
  '(t,00000000-0000-4000-8000-000000436eff)', 'the repeat answers the id');
SELECT is(pg_temp.shared($$ SELECT institution.record_request_key('test.action', {k-new}::uuid, NULL)::text $$), 'ZD409: conflict', 'an outcome is recorded once');
SELECT is(pg_temp.shared($$ SELECT institution.record_request_key('test.action', {other}::uuid, NULL)::text $$), 'ZD409: conflict', 'and only for a key that was taken');
SELECT is(pg_temp.shared(format('SELECT t::text FROM institution.take_request_key(%s) t', v)), 'ZD422: invalid input', 'invalid: ' || v)
  FROM unnest(ARRAY[$$NULL, {k-new}::uuid, '{}'$$, $$'test.action', NULL, '{}'$$, $$'test.action', {k-new}::uuid, NULL$$]) v;

-- 12. A teacher of the group of the student, without a place in the course, marks and repeats; the
-- end of the group place closes the repeat as well.
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
SELECT '00000000-0000-4000-8000-000000436b01', a.course_id, a.institution_id, 'Izmišljena grupa', pg_temp.id('vesna')
  FROM institution.assignment a WHERE a.id = pg_temp.id('z1');
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
SELECT g.id, g.course_id, g.institution_id, pg_temp.id('ana'), pg_temp.id('vesna')
  FROM institution.seminar_group g WHERE g.id = '00000000-0000-4000-8000-000000436b01';
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
SELECT g.id, g.course_id, g.institution_id, pg_temp.id('marko'), pg_temp.id('vesna')
  FROM institution.seminar_group g WHERE g.id = '00000000-0000-4000-8000-000000436b01';
SELECT is(pg_temp.mark('marko', 'k-new', 's1', 1), 'true', 'the teacher of the group marks with a key');
SELECT is(pg_temp.mark('marko', 'k-new', 's1', 1), 'false', 'and the repeat is a repeat');
UPDATE institution.seminar_group_teacher SET valid_to = now() WHERE user_id = pg_temp.id('marko')
   AND group_id = '00000000-0000-4000-8000-000000436b01';
SELECT is(pg_temp.mark('marko', 'k-new', 's1', 1), 'ZD403: forbidden', 'a group teacher whose place ended gets no repeat');

-- 13. The work is part of the content: Vesna's key from Ana's work is no key for Dora's, even when no
-- submission is named and the rest is equal.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('d'));
RESET ROLE;
CREATE FUNCTION pg_temp.grade_of(p_document text, p_key text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    'SELECT collaboration.put_work_grade_with_key(%L, %L::uuid, NULL, ''4'', ''Izmišljeni razlog.'', false, true, NULL, NULL)::text',
    p_document, (SELECT val FROM ref WHERE name = p_key)))
$$;
SELECT is(pg_temp.grade_of('doc-a', 'k-work'), 'true', 'a grade of the first work, no submission named');
SELECT is(pg_temp.grade_of('doc-a', 'k-work'), 'false', 'its repeat');
SELECT is(pg_temp.grade_of('doc-d', 'k-work'), 'ZD409: conflict', 'the same key and content on another work');
SELECT is((SELECT count(*) FROM collaboration.work_grade WHERE document_id = 'doc-d'), 0::bigint, 'writes nothing there');
SELECT is(pg_temp.grade_of('doc-d', 'k-second'), 'ZD409: not submitted', 'a key of its own is taken and only the missing submission stops it');

-- 14. A newer submission: the repeat of a grade written for the older one still writes nothing and is
-- no conflict; a new key for the older one is.
SELECT is(pg_temp.grade('vesna', 'k-again', 's1', '3', 'Izmišljeni razlog.'), 'true', 'a grade for the first submission');
SELECT pg_temp.requested(2);
SELECT pg_temp.recorded(2);
CREATE TEMP TABLE before AS SELECT pg_temp.written() AS w;
SELECT is(pg_temp.grade('vesna', 'k-again', 's1', '3', 'Izmišljeni razlog.'), 'false', 'its repeat after the second submission');
SELECT is(pg_temp.grade('vesna', 'other', 's1', '3', 'Izmišljeni razlog.'), 'ZD409: conflict', 'a new key for the first submission is refused');
SELECT is(pg_temp.written(), (SELECT w FROM before), 'and neither wrote a grade');

-- 15. Every field of the content counts: the same key with only that field changed is a conflict.
CREATE FUNCTION pg_temp.with_field(p_call text, p_base jsonb, p_field text, p_value jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(p_call, VARIADIC ARRAY(
    SELECT CASE WHEN b.value->>0 = p_field THEN p_value #>> '{}' ELSE b.value->>1 END
      FROM jsonb_array_elements(p_base) WITH ORDINALITY AS b (value, n) ORDER BY b.n)))
$$;
CREATE TEMP TABLE call (what text, statement text, base jsonb);
INSERT INTO call
SELECT 'grade', 'SELECT collaboration.put_work_grade_with_key(%L, ' || quote_literal(pg_temp.id('k-fields')) || '::uuid, %L::uuid, %L, %L, %L::boolean, %L::boolean, %L::numeric, %L::numeric)::text',
       jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('submission', pg_temp.id('s2')), '["grade", "3"]'::jsonb,
         '["reason", "Izmišljeni razlog."]'::jsonb, '["publish", false]'::jsonb, '["keepPoints", false]'::jsonb,
         '["points", 5]'::jsonb, '["maxPoints", 10]'::jsonb)
UNION ALL
SELECT 'mark', 'SELECT collaboration.save_work_rubric_mark_with_key(%L, ' || quote_literal(pg_temp.id('k-fields')) || '::uuid, %L::uuid, %L, %L::smallint, %L)::text',
       jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('submission', pg_temp.id('s2')), '["criterion", "topic"]'::jsonb,
         '["level", 2]'::jsonb, '["note", "Izmišljeno."]'::jsonb);
SELECT is(pg_temp.with_field(statement, base, NULL, NULL), 'true', what || ': the first request writes') FROM call;
SELECT is(pg_temp.with_field(c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('grade', 'document', '"doc-d"'::jsonb), ('grade', 'submission', to_jsonb(pg_temp.id('s1'))), ('grade', 'grade', '"4"'),
    ('grade', 'reason', '"Drugi izmišljeni razlog."'), ('grade', 'publish', 'true'), ('grade', 'keepPoints', 'true'),
    ('grade', 'points', '6'), ('grade', 'maxPoints', '11'),
    ('mark', 'document', '"doc-d"'), ('mark', 'submission', to_jsonb(pg_temp.id('s1'))), ('mark', 'criterion', '"other"'),
    ('mark', 'level', '1'), ('mark', 'note', '"Drugo."')) f (what, field, value) USING (what);
SELECT is(pg_temp.with_field(statement, base, NULL, NULL), 'false', what || ': the first content is still its repeat') FROM call;

SELECT * FROM finish();
ROLLBACK;
