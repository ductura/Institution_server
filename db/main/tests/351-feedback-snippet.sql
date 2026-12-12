-- POST-SRV-PREDLOSCI-KOMENTARA (20261223310000_feedback_snippet.sql): a
-- teacher's feedback snippets. The owner lists, adds, changes and removes
-- them; a snippet shared with a course is read by the other open teachers of
-- that course and by nobody else. A student, a teacher of another course, a
-- teacher of another institution, an unconfirmed teacher and an anonymous
-- caller never see a snippet; only the owner changes or removes one.
-- Every person, course and text is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(52);

CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(body || ':' || mine::text, ',' ORDER BY body), '-')
                                     FROM institution.feedback_snippets() $q$)
$$;

-- 1. The owner adds, lists, changes and removes own snippets.
SELECT is(pg_temp.list('vesna'), '-', 'a teacher without snippets lists none');
SELECT is(pg_temp.ask('vesna', $$ SELECT body || ':' || mine::text || ':' || coalesce(shared_course_id::text, '-')
                                   FROM institution.create_feedback_snippet('Dobra struktura rada.', NULL) $$),
  'Dobra struktura rada.:true:-', 'the teacher adds a private snippet');
SELECT is(pg_temp.ask('vesna', $$ SELECT shared_course_id::text
                                   FROM institution.create_feedback_snippet(E'Navedi izvore.\nHvala.', {k1}) $$),
  pg_temp.id('k1')::text, 'the teacher adds a snippet shared with the own course');
SELECT is(pg_temp.list('vesna'), E'Dobra struktura rada.:true,Navedi izvore.\nHvala.:true', 'the owner lists both');
SELECT is((SELECT owner_id::text || ':' || institution_id::text FROM institution.feedback_snippet LIMIT 1),
  pg_temp.id('vesna')::text || ':' || pg_temp.id('fak_a')::text, 'the owner and the institution come from the session');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.update_feedback_snippet(
                                   (SELECT id FROM institution.feedback_snippets() WHERE body LIKE 'Dobra%'),
                                   'Jasna struktura rada.', NULL) $$),
  'Jasna struktura rada.', 'the owner changes the text');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(shared_course_id::text, '-') FROM institution.update_feedback_snippet(
                                   (SELECT id FROM institution.feedback_snippets() WHERE body LIKE 'Jasna%'),
                                   'Jasna struktura rada.', {k1}) $$),
  pg_temp.id('k1')::text, 'the owner shares a private snippet with the own course');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(shared_course_id::text, '-') FROM institution.update_feedback_snippet(
                                   (SELECT id FROM institution.feedback_snippets() WHERE body LIKE 'Jasna%'),
                                   'Jasna struktura rada.', NULL) $$),
  '-', 'the owner stops sharing it');

-- 2. Sharing: a co-teacher of the course reads, nobody else does.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');
SELECT is(pg_temp.list('marko'), E'Navedi izvore.\nHvala.:false', 'a co-teacher of the course reads the shared snippet, not the private one');
SELECT is(pg_temp.list(actor), expected, description)
FROM (VALUES ('petra', '-', 'a teacher of another institution reads none'),
             ('lea', 'ZD403: forbidden', 'the administrator of another institution is refused')) AS cases(actor, expected, description);
SELECT is(pg_temp.list(actor), 'ZD403: forbidden', description)
FROM (VALUES ('ana', 'a student of the course is refused'),
             ('dora', 'another student of the course is refused'),
             ('boris', 'a student of no course is refused'),
             ('tomo', 'a student of another institution is refused'),
             ('iva', 'the administrator is refused'),
             ('nina', 'a teacher whose role nobody confirmed is refused')) AS cases(actor, description);
SELECT is(pg_temp.list('anon'), 'ZD401: not authenticated', 'anonymous is refused');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.list('marko'), '-', 'a teacher who left the course no longer reads its shared snippets');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.list('marko'), '-', 'a snippet of an owner who left the course is no longer shared');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.list('marko'), E'Navedi izvore.\nHvala.:false', 'back in the course, it is shared again');

-- 3. Only the owner changes or removes a snippet; anything else is one refusal.
CREATE TEMP TABLE shared_one AS SELECT id FROM institution.feedback_snippet WHERE body LIKE 'Navedi%';
GRANT SELECT ON shared_one TO PUBLIC;
INSERT INTO ref SELECT 'shared', id::text FROM shared_one;
SELECT is(pg_temp.ask(actor, $$ SELECT body FROM institution.update_feedback_snippet({shared}, 'Tuđe.', NULL) $$),
  expected, description)
FROM (VALUES ('marko', 'ZD403: not found', 'a co-teacher cannot change a shared snippet'),
             ('ana', 'ZD403: not found', 'a student cannot change it'),
             ('petra', 'ZD403: not found', 'a teacher of another institution cannot change it'),
             ('nina', 'ZD403: not found', 'an unconfirmed teacher cannot change it'),
             ('anon', 'ZD401: not authenticated', 'anonymous cannot change it')) AS cases(actor, expected, description);
SELECT is(pg_temp.ask(actor, $$ SELECT institution.delete_feedback_snippet({shared})::text $$), expected, description)
FROM (VALUES ('marko', 'ZD403: not found', 'a co-teacher cannot remove a shared snippet'),
             ('ana', 'ZD403: not found', 'a student cannot remove it'),
             ('petra', 'ZD403: not found', 'a teacher of another institution cannot remove it'),
             ('anon', 'ZD401: not authenticated', 'anonymous cannot remove it')) AS cases(actor, expected, description);
SELECT is((SELECT body FROM institution.feedback_snippet WHERE id = (SELECT id FROM shared_one)), E'Navedi izvore.\nHvala.',
  'the refused changes changed nothing');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.update_feedback_snippet({nobody}, 'Tekst.', NULL) $$),
  'ZD403: not found', 'an unknown snippet is the same refusal');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.delete_feedback_snippet({nobody})::text $$),
  'ZD403: not found', 'removing an unknown snippet is the same refusal');

-- 4. Invalid input and a course the owner does not teach.
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM institution.create_feedback_snippet(%L, NULL) $$, b)), 'ZD422: invalid input', description)
FROM (VALUES (NULL, 'a missing text is refused'),
             ('', 'an empty text is refused'),
             (E' \n\t ', 'a text of only white space is refused'),
             (repeat('a', 2001), 'a text above 2000 characters is refused'),
             (E'Tekst\u0007', 'a control character is refused'),
             (E'Red\r\nRed', 'a carriage return is refused')) AS cases(b, description);
SELECT is(pg_temp.ask('vesna', $$ SELECT char_length(body)::text FROM institution.create_feedback_snippet(repeat('ž', 2000), NULL) $$),
  '2000', 'a text of exactly 2000 characters is kept');
SELECT is(pg_temp.ask('vesna', format($$ SELECT body FROM institution.create_feedback_snippet('Tekst.', %s) $$, c)), 'ZD422: invalid input', description)
FROM (VALUES ('{k2}', 'a course of another teacher is refused'),
             ('{k3}', 'a course of another institution is refused'),
             ('{nobody}', 'an unknown course is refused')) AS cases(c, description);
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.update_feedback_snippet({shared}, 'Tekst.', {k2}) $$),
  'ZD422: invalid input', 'a change cannot share with a course the owner does not teach');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.update_feedback_snippet({shared}, '', NULL) $$),
  'ZD422: invalid input', 'a change cannot empty the text');

-- 5. At most 200 snippets per owner.
INSERT INTO institution.feedback_snippet (institution_id, owner_id, body)
SELECT pg_temp.id('fak_a'), pg_temp.id('vesna'), 'Predložak ' || n
  FROM generate_series(1, 200 - (SELECT count(*)::int FROM institution.feedback_snippet WHERE owner_id = pg_temp.id('vesna'))) n;
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.create_feedback_snippet('Previše.', NULL) $$),
  'ZD409: limit reached', 'the 201st snippet is refused');
SELECT is(pg_temp.ask('marko', $$ SELECT body FROM institution.create_feedback_snippet('Moj predložak.', NULL) $$),
  'Moj predložak.', 'the bound is per owner');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.delete_feedback_snippet({shared})::text $$),
  '', 'the owner removes a snippet');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM institution.feedback_snippets() WHERE NOT mine $$),
  '0', 'a removed shared snippet is gone for the co-teacher');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM institution.create_feedback_snippet('Opet ima mjesta.', NULL) $$),
  'Opet ima mjesta.', 'after a removal there is room again');

-- 6. No direct table access for the application.
SELECT is(substr(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.feedback_snippet $$), 1, 5),
  '42501', 'the application actor has no direct table read');
SELECT is(substr(pg_temp.ask('vesna', $$ INSERT INTO institution.feedback_snippet (institution_id, owner_id, body)
                                          VALUES ({fak_a}, {vesna}, 'x') RETURNING 'x' $$), 1, 5),
  '42501', 'the application actor has no direct table write');

SELECT * FROM finish();
ROLLBACK;
