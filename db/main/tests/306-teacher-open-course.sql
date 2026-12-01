-- NAS-KOLEGIJ-SRV (Ductus#2063; owner decision of 30 Nov 2026): a teacher
-- opens a course in their own institution as a fallback; a duplicate of an
-- existing course of the same name key and year is offered instead; every
-- step leaves a row in audit.teacher_course_event; an administrator of the
-- institution lists the opened courses and keeps or merges them.
-- Every person and course below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(88);

-- One row of teacher_open_course as "outcome course is_member has_code".
CREATE FUNCTION pg_temp.open(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('' '', outcome, course_name, academic_year, is_member, enrollment_code IS NOT NULL) '
    'FROM institution.teacher_open_course(%s)', p_args))
$$;
CREATE FUNCTION pg_temp.resolve(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_resolve_teacher_course(%s)', p_args))
$$;
CREATE FUNCTION pg_temp.courses() RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM institution.course $$;
CREATE FUNCTION pg_temp.course(p_name text, p_year text) RETURNS uuid
LANGUAGE sql AS $$
  SELECT c.id FROM institution.course c JOIN audit.teacher_course_event e ON e.course_id = c.id AND e.kind = 'opened'
   WHERE c.name = p_name AND c.academic_year = p_year
$$;

-- 0. Catalogue: owner, forced RLS, the only policy, no privilege for anyone else.
SELECT row_eq(
  $$ SELECT relowner::regrole::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'audit.teacher_course_event'::regclass $$,
  ROW('ductus_identity'::text, true, true), 'the identity role owns the trail and RLS is enabled and forced');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy WHERE polrelid = 'audit.teacher_course_event'::regclass $$,
  $$ VALUES ('teacher_course_event_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT a.grantee::regrole::text FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.oid = 'audit.teacher_course_event'::regclass AND a.grantee <> c.relowner $$,
  'no role but the owner has any privilege on the trail');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
  CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_migrator']) AS r
  WHERE has_table_privilege(r, 'audit.teacher_course_event', p)
), 'no other role reads, writes or empties the trail directly');
SELECT is(pg_temp.ask('marko', $$ INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, actor_id, occurred_at)
  VALUES ({fak_a}, {k2}, 'opened', {marko}, now()) RETURNING 'written' $$),
  '42501: permission denied for schema audit', 'the web role cannot write the trail');
SELECT is(pg_temp.ask(v.actor, v.sql), 'ZD401: not authenticated', 'anon: ' || v.what)
FROM (VALUES (1, 'anon', 'SELECT count(*) FROM institution.admin_teacher_courses()', 'the list'),
             (2, 'anon', format('SELECT institution.admin_resolve_teacher_course(%L, ''kept'', NULL)', pg_temp.id('k1')), 'a resolution'))
  AS v (n, actor, sql, what) ORDER BY v.n;

-- 1. Only a confirmed teacher of the session's institution.
SELECT is(pg_temp.open(v.actor, $$ 'Izmišljeni kolegij', '2026/2027', 'encouraged' $$), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'expired', 'ZD401: not authenticated', 'with an expired session is refused'),
  (3, 'nina', 'ZD403: forbidden', 'an unconfirmed teacher is refused'),
  (4, 'ana', 'ZD403: forbidden', 'a student is refused'),
  (5, 'boris', 'ZD403: forbidden', 'a user without a role is refused'),
  (6, 'iva', 'ZD403: forbidden', 'an administrator without the teacher role is refused')
) AS v (n, actor, answer, what)
ORDER BY v.n;

-- 2. Input.
SELECT is(pg_temp.open('marko', v.args), 'ZD422: invalid input', 'Marko: ' || v.what)
FROM (VALUES
  (1, $$ '', '2026/2027', 'encouraged' $$, 'an empty name'),
  (2, $$ NULL, '2026/2027', 'encouraged' $$, 'no name'),
  (3, $$ 'Seminar', '2026/2028', 'encouraged' $$, 'an academic year of two years'),
  (4, $$ 'Seminar', '2026/2027', 'allowed' $$, 'an AI policy outside the three')
) AS v (n, args, what)
ORDER BY v.n;
SELECT is(pg_temp.courses(), 3::bigint, 'the refused calls created no course');

-- 3. A duplicate of an existing course is offered, nothing written.
SELECT is(pg_temp.open('vesna', $$ 'k1', '2026/2027', 'prohibited' $$), 'existing K1 2026/2027 t f',
          'Vesna asking for k1 is offered K1, where she teaches');
SELECT is(pg_temp.open('marko', $$ 'K1', '2026/2027', 'encouraged' $$), 'existing K1 2026/2027 f f',
          'Marko asking for K1 is offered K1 and told he is no member');
SELECT is(pg_temp.courses() || ' ' || (SELECT count(*) FROM audit.teacher_course_event), '3 0',
          'an offered course writes no course and no audit row');
SELECT is(pg_temp.open('petra', $$ 'K2', '2026/2027', 'encouraged' $$), 'created K2 2026/2027 t t',
          'K2 of fak-a is no duplicate for Petra of fak-b');
SELECT is(pg_temp.open('marko', $$ 'K1', '2027/2028', 'encouraged' $$), 'created K1 2027/2028 t t',
          'K1 of another academic year is no duplicate');

-- 4. A new course.
-- The call itself, as Marko through ductus_app, keeping its code.
CREATE TEMP TABLE marko_code (code text);
INSERT INTO marko_code
SELECT pg_temp.ask('marko', $$ SELECT enrollment_code FROM institution.teacher_open_course('Izmišljeni kolegij', '2026/2027', 'encouraged') $$);
SELECT matches((SELECT code FROM marko_code), '^[0-9A-F]{4}(-[0-9A-F]{4}){3}$',
               'Marko opens a new course and gets its enrolment code once');
SELECT is(
  (SELECT concat_ws(' ', c.institution_id = pg_temp.id('fak_a'), c.created_by = pg_temp.id('marko'), c.ai_policy)
     FROM institution.course c WHERE c.id = pg_temp.course('Izmišljeni kolegij', '2026/2027')),
  't t encouraged', 'the course is in fak-a, by Marko, as asked');
SELECT is(
  (SELECT string_agg(p.name || ':' || m.role, ' ') FROM institution.course_member m JOIN person p ON p.id = m.user_id
    WHERE m.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND m.member_to IS NULL),
  'marko:teacher', 'Marko is its only member, as teacher');
SELECT is(
  (SELECT string_agg(p.name || ' by ' || a.name, ' ') FROM institution.course_holder h
     JOIN person p ON p.id = h.user_id JOIN person a ON a.id = h.assigned_by
    WHERE h.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND h.valid_to IS NULL),
  'marko by marko', 'Marko is its open holder');
SELECT is(
  (SELECT concat_ws(' ', e.kind, a.name, e.target_course_id IS NULL) FROM audit.teacher_course_event e
     JOIN person a ON a.id = e.actor_id WHERE e.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')),
  'opened marko t', 'one audit row: opened by Marko');
SELECT is(
  (SELECT concat_ws(' ', count(*), bool_and(e.code_hash = sha256(convert_to(replace((SELECT code FROM marko_code), '-', ''), 'UTF8'))),
                    bool_and(e.valid_until BETWEEN now() + interval '29 days' AND now() + interval '31 days'))
     FROM institution.course_enrollment_code e
    WHERE e.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND e.active),
  '1 t t', 'one active code, stored only hashed, valid for 30 days');
SELECT is(pg_temp.ask('boris', format('SELECT outcome FROM institution.enroll_with_code(%L)', (SELECT code FROM marko_code))),
          'enrolled_no_assignment', 'Boris enrols with the code');
SELECT is(pg_temp.ask('marko', format('SELECT name FROM institution.course WHERE id = %L',
                                      pg_temp.course('Izmišljeni kolegij', '2026/2027'))),
          'Izmišljeni kolegij', 'Marko reads the course at once');

-- 5. The same course again, by its opener and by another teacher.
SELECT is(pg_temp.open('marko', $$ 'Izmišljeni kolegij', '2026/2027', 'encouraged' $$),
          'existing Izmišljeni kolegij 2026/2027 t f', 'the same request again is offered the same course, no new code');
SELECT is(pg_temp.open('vesna', $$ 'IZMIŠLJENI    kolegij', '2026/2027', 'prohibited' $$),
          'existing Izmišljeni kolegij 2026/2027 f f', 'case and white space do not make another course');
SELECT is(pg_temp.courses(), 6::bigint, 'three courses opened in all');

-- 6. The trail is not the client's.
SELECT is(pg_temp.ask(v.actor, 'SELECT count(*) FROM audit.teacher_course_event'),
          '42501: permission denied for schema audit', v.actor || ' cannot read the trail directly')
FROM (VALUES (1, 'marko'), (2, 'iva')) AS v (n, actor) ORDER BY v.n;

-- 7. The administrator's list.
SELECT is(pg_temp.ask(v.actor, 'SELECT count(*) FROM institution.admin_teacher_courses()'), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'marko', 'ZD403: forbidden', 'a teacher is refused'),
  (3, 'ana', 'ZD403: forbidden', 'a student is refused'),
  (4, 'iva', '2', 'the administrator of fak-a sees the two courses opened there'),
  (5, 'lea', '1', 'the administrator of fak-b sees only the one opened there')
) AS v (n, actor, answer, what)
ORDER BY v.n;
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws(' ', course_name, academic_year, state, opened_by = {marko}, similar_course_id IS NULL), ', ' ORDER BY academic_year) FROM institution.admin_teacher_courses() $$),
          'Izmišljeni kolegij 2026/2027 pending t t, K1 2027/2028 pending t t', 'pending, opened by Marko, nothing similar yet');
-- The administrator opens the same course later on the main path.
CREATE TEMP TABLE official AS
SELECT pg_temp.ask('iva', $$ SELECT institution.admin_create_course('Izmišljeni Kolegij', '2026/2027', 'encouraged', {vesna})::text $$)::uuid AS id;
SELECT is(pg_temp.ask('iva', $$ SELECT similar_course_id::text FROM institution.admin_teacher_courses() WHERE academic_year = '2026/2027' $$),
          (SELECT id::text FROM official), 'the administrator''s course of the same name key is offered to merge into');

-- 8. Resolving: who and what.
SELECT is(pg_temp.resolve(v.actor, format(v.args, pg_temp.course('Izmišljeni kolegij', '2026/2027'), (SELECT id FROM official))),
          v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', '%L, ''kept'', NULL', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'marko', '%L, ''kept'', NULL', 'ZD403: forbidden', 'the opener is refused'),
  (3, 'lea', '%L, ''kept'', NULL', 'ZD404: not found', 'the administrator of fak-b finds no such course'),
  (4, 'iva', '%L, ''merged'', NULL', 'ZD422: invalid input', 'a merge without a target'),
  (5, 'iva', '%L, ''kept'', %L', 'ZD422: invalid input', 'keeping with a target'),
  (6, 'iva', '%L, ''dropped'', NULL', 'ZD422: invalid input', 'a resolution outside the two'),
  (7, 'iva', '%1$L, ''merged'', %1$L', 'ZD422: invalid input', 'a merge into itself')
) AS v (n, actor, args, answer, what)
ORDER BY v.n;
SELECT is(pg_temp.resolve('iva', format('%L, ''kept'', NULL', pg_temp.id('k1'))), 'ZD404: not found',
          'a course no teacher opened is not found');
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('Izmišljeni kolegij', '2026/2027'), pg_temp.id('k3'))),
          'ZD422: invalid input', 'a target of another institution');
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('Izmišljeni kolegij', '2026/2027'), pg_temp.course('K1', '2027/2028'))),
          'ZD422: invalid input', 'a target of another academic year');
SELECT is((SELECT count(*) FROM audit.teacher_course_event WHERE kind <> 'opened'), 0::bigint, 'the refused calls resolved nothing');

-- 9. Merging moves the members, closes the course and revokes its code.
-- Model source rows committed after the merge transaction began without a timing-dependent test.
UPDATE institution.course_member
   SET member_from = now() + interval '1 second'
 WHERE course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')
   AND user_id = pg_temp.id('boris') AND member_to IS NULL;
UPDATE institution.course_holder
   SET valid_from = now() + interval '1 second'
 WHERE course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')
   AND user_id = pg_temp.id('marko') AND valid_to IS NULL;
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('Izmišljeni kolegij', '2026/2027'), (SELECT id FROM official))),
          'merged', 'Iva merges Marko''s course into hers');
SELECT is(
  (SELECT m.member_to FROM institution.course_member m
    WHERE m.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')
      AND m.user_id = pg_temp.id('boris') AND m.member_from = now() + interval '1 second'),
  now() + interval '1 second', 'the late membership ends at its own start');
SELECT is(
  (SELECT h.valid_to FROM institution.course_holder h
    WHERE h.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')
      AND h.user_id = pg_temp.id('marko') AND h.valid_from = now() + interval '1 second'),
  now() + interval '1 second', 'the late holder ends at its own start');
SELECT is(
  (SELECT string_agg(p.name || ':' || m.role, ' ' ORDER BY p.name) FROM institution.course_member m JOIN person p ON p.id = m.user_id
    WHERE m.course_id = (SELECT id FROM official) AND m.member_to IS NULL),
  'boris:student marko:teacher vesna:teacher', 'the target has its holder, Marko and Boris');
SELECT is(
  (SELECT concat_ws(' ',
     (SELECT count(*) FROM institution.course_member m WHERE m.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND m.member_to IS NULL),
     (SELECT count(*) FROM institution.course_holder h WHERE h.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND h.valid_to IS NULL),
     (SELECT count(*) FROM institution.course_enrollment_code e WHERE e.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND e.active))),
  '0 0 0', 'the merged course has no open member, holder or active code');
SELECT is(
  (SELECT concat_ws(' ', e.kind, a.name) FROM audit.enrollment_code_event e JOIN person a ON a.id = e.actor_id
    WHERE e.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027')),
  'revoked iva', 'the code''s end is in its trail, by Iva');
SELECT is(
  (SELECT concat_ws(' ', e.kind, a.name, e.target_course_id = (SELECT id FROM official)) FROM audit.teacher_course_event e
     JOIN person a ON a.id = e.actor_id
    WHERE e.course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND e.kind <> 'opened'),
  'merged iva t', 'and the merge in the course''s trail');
SELECT is(pg_temp.ask('boris', format('SELECT name FROM institution.course WHERE id = %L', (SELECT id FROM official))),
          'Izmišljeni Kolegij', 'Boris reads the target course');
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('Izmišljeni kolegij', '2026/2027'), (SELECT id FROM official))),
          'merged', 'the same merge again answers the same');
SELECT is(pg_temp.resolve('iva', format('%L, ''kept'', NULL', pg_temp.course('Izmišljeni kolegij', '2026/2027'))),
          'ZD409: conflict', 'another resolution afterwards is a conflict');
SELECT is(pg_temp.open('marko', $$ 'Izmišljeni kolegij', '2026/2027', 'encouraged' $$),
          'existing Izmišljeni Kolegij 2026/2027 t f', 'Marko asking again is offered the target, where he now teaches');

-- 9b. Codex findings on #1186. No assignment lands on a merged course, and a
-- teacher reopening a course merged into a differently named one is offered
-- that course instead of colliding with course's unique (creator, year, name).
SELECT throws_ok(
  format($$ INSERT INTO institution.assignment (course_id, institution_id, created_by) VALUES (%L, %L, %L) $$,
         pg_temp.course('Izmišljeni kolegij', '2026/2027'), pg_temp.id('fak_a'), pg_temp.id('marko')),
  'ZD409', 'conflict', 'no assignment is created on a merged course');
SELECT is(pg_temp.open('vesna', $$ 'Kolegij za spajanje', '2026/2027', 'prohibited' $$),
          'created Kolegij za spajanje 2026/2027 t t', 'Vesna opens a course of another name');
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('Kolegij za spajanje', '2026/2027'), pg_temp.id('k1'))),
          'merged', 'Iva merges it into K1');
SELECT is(pg_temp.open('vesna', $$ 'Kolegij za spajanje', '2026/2027', 'prohibited' $$),
          'existing K1 2026/2027 t f', 'Vesna asking for it again is offered K1, where it was merged');
SELECT is((SELECT count(*) FROM institution.course WHERE name = 'Kolegij za spajanje'), 1::bigint,
          'and no second course of that name is written');

-- 9c. Orchestrator review on #1186: an enrolment that waited for the merge
-- finds the course closed. A code still active on the merged course stands for
-- a code read before the merge revoked it; without the trigger Dora would be
-- enrolled alone in the closed course.
INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, created_by)
VALUES (pg_temp.course('Izmišljeni kolegij', '2026/2027'), pg_temp.code_hash('SPOJEN-KOD-0001'), now() + interval '1 day', pg_temp.id('marko'));
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM institution.enroll_with_code('SPOJEN-KOD-0001') $$),
          'ZD403: forbidden', 'Dora cannot enrol in the merged course, even with a code read before the merge');
SELECT throws_ok(
  format($$ INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES (%L, %L, %L, 'student') $$,
         pg_temp.course('Izmišljeni kolegij', '2026/2027'), pg_temp.id('fak_a'), pg_temp.id('dora')),
  'ZD403', 'forbidden', 'no membership of a merged course is written by any path');
SELECT is((SELECT count(*) FROM institution.course_member
            WHERE course_id = pg_temp.course('Izmišljeni kolegij', '2026/2027') AND member_to IS NULL), 0::bigint,
          'the merged course still has no open member');

-- 10. Keeping, and no merge once the course has an assignment.
INSERT INTO institution.assignment (course_id, institution_id, created_by)
VALUES (pg_temp.course('K1', '2027/2028'), pg_temp.id('fak_a'), pg_temp.id('marko'));
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('K1', '2027/2028'), (SELECT id FROM official))),
          'ZD422: invalid input', 'a target of another year stays refused before the assignment check');
CREATE TEMP TABLE official_next AS
SELECT pg_temp.ask('iva', $$ SELECT institution.admin_create_course('K1', '2027/2028', 'encouraged', {vesna})::text $$)::uuid AS id;
SELECT is(pg_temp.resolve('iva', format('%L, ''merged'', %L', pg_temp.course('K1', '2027/2028'), (SELECT id FROM official_next))),
          'ZD409: conflict', 'a course with an assignment is not merged');
SELECT is(pg_temp.resolve('iva', format('%L, ''kept'', NULL', pg_temp.course('K1', '2027/2028'))),
          'kept', 'but the administrator keeps it');
SELECT is(pg_temp.resolve('lea', format('%L, ''kept'', NULL', pg_temp.course('K2', '2026/2027'))),
          'kept', 'Lea keeps Petra''s course in fak-b');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws(' ', course_name, academic_year, state, merged_into IS NOT NULL, similar_course_id IS NULL), ', ' ORDER BY academic_year, course_name) FROM institution.admin_teacher_courses() $$),
          'Izmišljeni kolegij 2026/2027 merged t t, Kolegij za spajanje 2026/2027 merged t t, K1 2027/2028 kept f t', 'the list shows each state');

-- 11. The trail stays as written.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ UPDATE audit.teacher_course_event SET kind = 'kept' WHERE kind = 'merged' RETURNING 'changed' $$),
          'ZD403: append-only row', 'the owner cannot change a row');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ DELETE FROM audit.teacher_course_event RETURNING 'deleted' $$),
          'ZD403: append-only row', 'nor delete one');

-- 12. A legitimate chain can be longer than sixteen hops.
CREATE TEMP TABLE long_course_chain (step integer PRIMARY KEY, course_id uuid NOT NULL);
DO $long_chain$
BEGIN
  FOR hop IN 0..17 LOOP
    INSERT INTO long_course_chain VALUES (hop, pg_temp.ask('marko',
      format($$ SELECT course_id::text FROM institution.teacher_open_course(%L, '2032/2033', 'prohibited') $$,
             'Dugi lanac ' || hop))::uuid);
  END LOOP;
  FOR hop IN 0..16 LOOP
    PERFORM pg_temp.resolve('iva', format('%L, ''merged'', %L',
      (SELECT c.course_id FROM long_course_chain c WHERE c.step = hop),
      (SELECT c.course_id FROM long_course_chain c WHERE c.step = hop + 1)));
  END LOOP;
END
$long_chain$;
SELECT is((SELECT count(*) FROM audit.teacher_course_event e JOIN long_course_chain c ON e.course_id = c.course_id
            WHERE e.kind = 'merged'), 17::bigint, 'all seventeen merges are recorded');
SELECT is(pg_temp.open('marko', $$ 'Dugi lanac 0', '2032/2033', 'prohibited' $$),
          'existing Dugi lanac 17 2032/2033 t f', 'a retry follows all seventeen hops to the terminal course');
SELECT is((SELECT count(*) FROM institution.course WHERE name = 'Dugi lanac 0'), 1::bigint,
          'the retry does not try to create the original course again');

-- A damaged cycle has no terminal course. Only the test writes this audit state directly.
CREATE TEMP TABLE cyclic_courses AS
SELECT n, pg_temp.ask('marko', format(
  $$ SELECT course_id::text FROM institution.teacher_open_course(%L, '2032/2033', 'prohibited') $$,
  'Osteceni lanac ' || n))::uuid AS id
FROM generate_series(0, 1) n;
INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
SELECT pg_temp.id('fak_a'), source.id, 'merged', target.id, pg_temp.id('iva'), now()
  FROM cyclic_courses source JOIN cyclic_courses target ON target.n <> source.n;
SELECT is(pg_temp.open('marko', $$ 'Osteceni lanac 0', '2032/2033', 'prohibited' $$),
          'ZD503: course unavailable', 'a cycle terminates and does not create another course');

-- 13. Reissuing at the terminal course is still allowed and replaces its code.
SELECT ok(pg_temp.ask('marko', format($$
  SELECT institution.create_enrollment_code(%L, now() + interval '1 day') $$,
  (SELECT c.course_id FROM long_course_chain c WHERE c.step = 17))) ~ '^[0-9A-F]{4}(-[0-9A-F]{4}){3}$',
  'a teacher at the terminal course still receives a replacement code');
SELECT is((SELECT count(*) FROM institution.course_enrollment_code e JOIN long_course_chain c ON e.course_id = c.course_id
            WHERE c.step = 17 AND e.active), 1::bigint, 'a successful reissue leaves exactly one active code');

-- The stale membership models the pre-lock authorization. The audit trail models the merge now visible.
CREATE TEMP TABLE stale_issuer_course AS
SELECT pg_temp.ask('marko', $$
  SELECT course_id::text FROM institution.teacher_open_course('Stari izdavatelj', '2032/2033', 'prohibited')
$$)::uuid AS id;
INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
SELECT pg_temp.id('fak_a'), s.id, 'merged', c.course_id, pg_temp.id('iva'), now()
  FROM stale_issuer_course s CROSS JOIN long_course_chain c WHERE c.step = 17;
SELECT is(pg_temp.ask('marko', format($$
  SELECT institution.create_enrollment_code(%L, now() + interval '1 day') $$, (SELECT id FROM stale_issuer_course))),
  'ZD403: forbidden', 'a merge visible after locking forbids reissue even with a stale teacher membership');
SELECT is((SELECT count(*) FROM audit.enrollment_code_event e JOIN stale_issuer_course s ON e.course_id = s.id
            WHERE e.kind = 'replaced'), 0::bigint, 'the refused issuer does not replace the old code');

SELECT * FROM finish();
ROLLBACK;
