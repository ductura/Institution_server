-- NF-S-TIM-DOK-SRV-1 (docs/contracts/work-team-v1.md): the shared document of a
-- team. The teacher picks the document mode (separate parts or one shared
-- document) until the notice is first acknowledged; the team's document
-- belongs to the team; only its current members record changes and read it,
-- the teachers of the course read it; a member who left reads and writes
-- nothing of it any more, and their earlier changes keep their name; anything
-- else is the same refusal. Personas of institution.inc, on Z2 of K2 (Marko),
-- which no student has acknowledged yet: Ana, Dora and Boris are enrolled in
-- K2 here. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić')) AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('ana'), ('dora'), ('boris')) AS s (who);

-- 'ok' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z2'))
   WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.set6(p_actor text, p_max text, p_mode text, p_enabled text DEFAULT 'true') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.code(p_actor, format('SELECT 1 FROM app.set_assignment_team_setting({z2}, %s, 2, %s, ''student_choice'', %s)',
                                      p_enabled, p_max, p_mode))
$$;
CREATE FUNCTION pg_temp.mode(p_actor text, p_assignment text DEFAULT '{z2}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.assignment_team_document_mode(%s)', p_assignment))
$$;
-- A change of p_actor's document with the content hash of p_body.
CREATE FUNCTION pg_temp.write(p_actor text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.team_document_record_change({z2}, sha256(convert_to(%L, ''UTF8'')))::text', p_body))
$$;
-- The changes of a team's document as one line: number and family name of the author.
CREATE FUNCTION pg_temp.changes(p_actor text, p_team uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(change_no || ' ' || family_name, ', ' ORDER BY change_no), '-')
      FROM app.team_document_changes({z2}, %L) $q$, p_team))
$$;

-- Catalogue: forced RLS, owned by the identity role, no runtime role on the record.
SELECT is((SELECT string_agg(format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole), ',' ORDER BY c.relname)
             FROM pg_class c WHERE c.oid = ANY (ARRAY['institution.work_team_document'::regclass,
                  'institution.work_team_document_change'::regclass])),
  't|t|ductus_identity,t|t|ductus_identity', 'the document tables belong to the identity role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['institution.work_team_document', 'institution.work_team_document_change']) AS t
  WHERE has_table_privilege(r, t, p)
), 'no runtime role reads or writes the team documents directly');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM institution.work_team_document_change $$),
  '42501: permission denied for table work_team_document_change', 'the web role reads no document table');

-- The mode: separate parts until the teacher says otherwise, for every assignment.
SELECT is(pg_temp.mode('marko'), 'separate_parts', 'an assignment with no setting has separate parts');
SELECT is(pg_temp.mode('vesna', '{z1}'), 'separate_parts', 'so has an assignment with a setting made before the mode');
SELECT is(pg_temp.mode(a.name), 'separate_parts', a.name || ', a student of Z2, reads the mode')
FROM (VALUES ('ana'), ('dora'), ('boris')) AS a (name);
SELECT is(pg_temp.code(a.name, 'SELECT app.assignment_team_document_mode({z2})'), 'ZD404', a.name || ' does not read the mode of Z2')
FROM (VALUES ('vesna'), ('iva'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.code('anon', 'SELECT app.assignment_team_document_mode({z2})'), 'ZD401', 'without a session no mode');
SELECT is(pg_temp.code('marko', 'SELECT app.assignment_team_document_mode({z3})'), 'ZD404', 'another institution''s assignment reads 404');
SELECT is(pg_temp.code('marko', 'SELECT app.assignment_team_document_mode({nobody})'), 'ZD404', 'an unknown assignment reads 404');
SELECT is(pg_temp.code('marko', 'SELECT app.assignment_team_document_mode(NULL)'), 'ZD404', 'a missing assignment reads 404');

-- Setting the mode: the teachers of K2 only; closed input.
SELECT is(pg_temp.set6(a.name, '3', '''shared_document'''), 'ZD404', a.name || ' does not set the mode of Z2')
FROM (VALUES ('ana'), ('vesna'), ('iva'), ('tomo')) AS a (name);
SELECT is(pg_temp.set6('anon', '3', '''shared_document'''), 'ZD401', 'without a session nothing is set');
SELECT is(pg_temp.set6('marko', '3', '''together'''), 'ZD422', 'an unknown mode is refused');
SELECT is(pg_temp.set6('marko', '2', '''separate_parts'''), 'ok', 'Marko turns teams on with separate parts');
SELECT is(pg_temp.mode('ana'), 'separate_parts', 'the mode in force is separate parts');

-- Teams: Ana and Dora in one, Boris in another.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z2}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z2}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok', 'Dora joins it');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z2}, 'create', NULL) $$), 'ok', 'Boris creates his own team');
SELECT is(pg_temp.code('ana', 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD409',
  'with separate parts there is no shared document to change');

SELECT is(pg_temp.set6('marko', '2', '''shared_document'''), 'ok', 'before any acknowledgment the mode can change');
SELECT is(pg_temp.mode('dora'), 'shared_document', 'the team works in one shared document');
SELECT is(pg_temp.code('marko', $$ SELECT 1 FROM app.set_assignment_team_setting({z2}, true, 2, 3, 'student_choice') $$), 'ok',
  'the setter without a mode widens the team');
SELECT is(pg_temp.mode('marko'), 'shared_document', 'and keeps the mode in force');
SELECT is(pg_temp.ask('marko', $$ SELECT concat_ws('|', enabled, max_size, document_mode)
                                    FROM app.set_assignment_team_setting({z2}, true, 2, 3, 'student_choice', NULL) $$),
  't|3|shared_document', 'a null mode keeps the mode in force and returns it');

-- Writing: a current member only, into the own team's document; closed input.
SELECT is(pg_temp.write('ana', 'prvi'), '1', 'Ana records the first change of her team''s document');
SELECT is(pg_temp.write('dora', 'drugi'), '2', 'Dora records the second change of the same document');
SELECT is(pg_temp.write('boris', 'treći'), '1', 'Boris records the first change of his own team''s document');
SELECT is((SELECT count(*)::integer FROM institution.work_team_document), 2, 'one document per team');
SELECT is(pg_temp.code(a.name, 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD404',
  a.name || ' records no change on Z2')
FROM (VALUES ('marko'), ('vesna'), ('iva'), ('nina'), ('tomo')) AS a (name);
SELECT is(pg_temp.code('anon', 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD401',
  'without a session nothing is recorded');
SELECT is(pg_temp.code('ana', format('SELECT app.team_document_record_change({z2}, %s)', v.h)), 'ZD422', 'refused: ' || v.why)
FROM (VALUES ('NULL', 'no hash'), ('''\x00''::bytea', 'a hash of one byte'),
             ('sha512(''a''::bytea)', 'a hash of 64 bytes')) AS v (h, why);
SELECT is(pg_temp.code('ana', 'SELECT app.team_document_record_change({z3}, sha256(''a''::bytea))'), 'ZD404',
  'nothing is recorded on another institution''s assignment');
SELECT is((SELECT encode(content_hash, 'hex') FROM institution.work_team_document_change
            WHERE author_id = pg_temp.id('dora')), encode(sha256(convert_to('drugi', 'UTF8')), 'hex'),
  'a change carries the hash of the content after it');

-- Reading: the current members of the team and the teachers of K2.
SELECT is(pg_temp.changes(a.name, pg_temp.team_of('ana')), '1 Horvat, 2 Babić', a.name || ' reads the changes of team A with their authors')
FROM (VALUES ('ana'), ('dora'), ('marko')) AS a (name);
SELECT is(pg_temp.changes('marko', pg_temp.team_of('boris')), '1 Anić', 'the teacher reads every team''s document');
SELECT is(pg_temp.code(a.name, format('SELECT 1 FROM app.team_document_changes({z2}, %L)', pg_temp.team_of('ana'))), 'ZD404',
  a.name || ' does not read the document of team A')
FROM (VALUES ('boris'), ('vesna'), ('iva'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.code('anon', format('SELECT 1 FROM app.team_document_changes({z2}, %L)', pg_temp.team_of('ana'))), 'ZD401',
  'without a session nothing is read');
SELECT is(pg_temp.code('marko', 'SELECT 1 FROM app.team_document_changes({z2}, gen_random_uuid())'), 'ZD404', 'an unknown team reads 404');
SELECT is(pg_temp.code('marko', 'SELECT 1 FROM app.team_document_changes({z2}, NULL)'), 'ZD404', 'a missing team reads 404');
SELECT is(pg_temp.code('vesna', format('SELECT 1 FROM app.team_document_changes({z1}, %L)', pg_temp.team_of('ana'))), 'ZD404',
  'a team of Z2 is not a team of Z1');

-- Leaving: no more reading or writing; the earlier change keeps its author.
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM app.team_action({z2}, 'leave', NULL) $$), 'ok', 'Dora leaves team A');
SELECT is(pg_temp.code('dora', format('SELECT 1 FROM app.team_document_changes({z2}, %L)', pg_temp.team_of('ana'))), 'ZD404',
  'a former member does not read the document any more');
SELECT is(pg_temp.code('dora', 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD409',
  'a former member records no change');
SELECT is(pg_temp.changes('ana', pg_temp.team_of('ana')), '1 Horvat, 2 Babić', 'the change of the former member stays hers');
SELECT is(pg_temp.write('ana', 'četvrti'), '3', 'the remaining member goes on');

-- Teams off: nothing is recorded, the record is still read.
SELECT is(pg_temp.code('marko', $$ SELECT 1 FROM app.set_assignment_team_setting({z2}, false, 2, 3, 'student_choice') $$), 'ok', 'Marko turns teams off');
SELECT is(pg_temp.code('ana', 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD409', 'with teams off nothing is recorded');
SELECT is(pg_temp.changes('marko', pg_temp.team_of('ana')), '1 Horvat, 2 Babić, 3 Horvat', 'the record stays readable');
SELECT is(pg_temp.set6('marko', '3', 'NULL'), 'ok', 'Marko turns teams on again');

-- Rule 14: after the first acknowledgment of the notice the mode stays.
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z2'), 1, pg_temp.id('boris'), pg_temp.id('fak_a'));
SELECT is(pg_temp.set6('marko', '3', '''separate_parts'''), 'ZD409', 'after an acknowledgment the mode cannot change');
SELECT is(pg_temp.mode('marko'), 'shared_document', 'the mode in force is unchanged');
SELECT is(pg_temp.set6('marko', '3', '''shared_document'''), 'ok', 'the same mode is no change');
SELECT is(pg_temp.set6('marko', '3', 'NULL', 'false'), 'ok', 'the rest of the setting still changes');
SELECT is(pg_temp.code('vesna', $$ SELECT 1 FROM app.set_assignment_team_setting({z1}, true, 2, 3, 'student_choice', 'shared_document') $$), 'ZD409',
  'Z1, acknowledged in the fixture, keeps separate parts');
SELECT is(pg_temp.mode('vesna', '{z1}'), 'separate_parts', 'Z1 still has separate parts');
SELECT is(pg_temp.set6('marko', '3', 'NULL'), 'ok', 'teams on again');

-- A student who withdrew from the course has no part in the document.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('boris') AND course_id = pg_temp.id('k2');
SELECT is(pg_temp.code('marko', format('SELECT 1 FROM app.team_document_changes({z2}, %L)', pg_temp.team_of('boris'))), 'ok',
  'the teacher still reads the team of a withdrawn student');
SELECT is(pg_temp.code('boris', format('SELECT 1 FROM app.team_document_changes({z2}, %L)', pg_temp.team_of('boris'))), 'ZD404',
  'a withdrawn student does not read the document');
SELECT is(pg_temp.code('boris', 'SELECT app.team_document_record_change({z2}, sha256(''a''::bytea))'), 'ZD404',
  'a withdrawn student records no change');
SELECT is(pg_temp.code('boris', 'SELECT app.assignment_team_document_mode({z2})'), 'ZD404', 'nor reads the mode');

-- The record: only added. The owner cannot change or remove it either.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ UPDATE institution.work_team_document SET created_at = now() RETURNING 1 $$),
  'ZD409: conflict', 'a document is never changed');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ DELETE FROM institution.work_team_document RETURNING 1 $$),
  'ZD409: conflict', 'a document is never deleted');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ UPDATE institution.work_team_document_change SET at = now() RETURNING 1 $$),
  'ZD409: conflict', 'a change is never changed');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ DELETE FROM institution.work_team_document_change RETURNING 1 $$),
  'ZD409: conflict', 'a change is never removed');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ TRUNCATE institution.work_team_document_change $$), 'ZD409: conflict', 'no truncate of the changes');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ TRUNCATE institution.work_team_document CASCADE $$), 'ZD409: conflict', 'no truncate of the documents');
SELECT throws_ok(
  format($$ INSERT INTO institution.work_team_document_change (institution_id, assignment_id, team_id, document_id, author_id, content_hash)
            SELECT d.institution_id, d.assignment_id, %L, d.id, %L, sha256('a'::bytea)
              FROM institution.work_team_document d WHERE d.team_id = %L $$,
    pg_temp.team_of('boris'), pg_temp.id('ana'), pg_temp.team_of('ana')),
  '23503', NULL, 'a change cannot name the document of another team');

SELECT * FROM finish();
ROLLBACK;
