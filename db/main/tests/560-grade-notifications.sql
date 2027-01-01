-- OC-28 and OC-16: the student is told once that a grade was published and once of every published
-- change of the grade or its points; a working grade and a repeated publication tell nobody. The
-- notification holds identifiers only: no grade, points or reason. Only the student of the work
-- reads it, and only while still a student (institution.list_grade_notifications).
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
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000560e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000560e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;


CREATE FUNCTION pg_temp.put(p_grade text, p_reason text, p_publish boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    $q$ SELECT collaboration.put_work_grade('doc-a', %L, %L, %L)::text $q$,
    p_grade, p_reason, p_publish));
$$;
-- Every stored notification of the two kinds, oldest first: kind, recipient, target.
CREATE FUNCTION pg_temp.told() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(n.kind || CASE WHEN n.recipient_id = pg_temp.id('ana')
                                             AND n.target_id = pg_temp.id('z1') THEN '' ELSE '!' END,
                             ' ' ORDER BY g.ord), '-')
    FROM institution.notification n
    JOIN collaboration.work_grade_chain('doc-a', pg_temp.id('fak_a')) g
      ON n.event_key = n.kind || ':' || g.id
   WHERE n.kind IN ('grade_published', 'grade_changed');
$$;
CREATE FUNCTION pg_temp.list(p_actor text, p_before uuid DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(kind || '/' || document_id, ' ' ORDER BY kind)
          FROM institution.list_grade_notifications(%L) $q$, p_before)), '-');
$$;

SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['institution.list_grade_notifications(uuid)',
         'institution.notify_work_grade()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:institution.list_grade_notifications(uuid)') $$,
  'only the application role reads the list; the trigger function is closed');

SELECT is(pg_temp.ask('vesna', $$ SELECT rubric_version::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  '0', 'the justification a published grade needs');

SELECT pg_temp.put('3', NULL, false);
SELECT is(pg_temp.told(), '-', 'a working grade tells nobody');
SELECT pg_temp.put('3', NULL, true);
SELECT is(pg_temp.told(), 'grade_published', 'the first publication tells the student');
SELECT pg_temp.put('3', NULL, true);
SELECT is(pg_temp.told(), 'grade_published', 'the same publication again tells nothing');
SELECT pg_temp.put('4', 'Izmišljen razlog.', false);
SELECT is(pg_temp.told(), 'grade_published', 'a changed working grade tells nobody');
SELECT pg_temp.put('4', 'Izmišljen razlog.', true);
SELECT is(pg_temp.told(), 'grade_published grade_changed', 'a published change tells exactly once');

-- The points alone: the first and a changed value are changes the student sees.
SELECT isnt(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a', '4',
    'Izmišljen razlog.', true, 40, 50)::text $$), NULL, 'points are published next to the grade');
SELECT is(pg_temp.told(), 'grade_published grade_changed grade_changed',
  'a published change of the points tells exactly once');

-- Back to what is shown through a working grade: nothing new for the student.
SELECT pg_temp.put('5', 'Izmišljen razlog.', false);
SELECT pg_temp.put('4', 'Izmišljen razlog.', true);
SELECT is(pg_temp.told(), 'grade_published grade_changed grade_changed',
  'publishing again what the student already sees tells nothing');

SELECT is_empty(
  $$ SELECT 1 FROM institution.notification n WHERE n.kind IN ('grade_published', 'grade_changed')
        AND to_jsonb(n)::text ~ '(Izmišljen|doc-a)' $$,
  'the stored row holds no reason and no text');

SELECT is(pg_temp.list('ana'), 'grade_changed/doc-a grade_changed/doc-a grade_published/doc-a',
  'the student reads the notices with the work they open');
SELECT is(pg_temp.list(actor), '-', actor || ' reads none')
  FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('nina')) AS actors(actor);
SELECT matches(pg_temp.list('anon'), '^ZD401', 'the list needs an active session');
CREATE TEMP TABLE first_notice AS
SELECT id FROM institution.notification WHERE kind = 'grade_published';
SELECT is(pg_temp.list('dora', (SELECT id FROM first_notice)), 'ZD403: forbidden',
  'a notice of another account is no cursor');
SELECT is(pg_temp.list('ana', pg_temp.id('z1')), 'ZD403: forbidden', 'an unknown cursor is refused');

DELETE FROM institution.course_member
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana');
SELECT is(pg_temp.list('ana'), '-', 'who is no longer a student of the work reads none');

SELECT * FROM finish();
ROLLBACK;
