-- ARH-S8c (20261227400000): while the name is hidden, a student has a label per assignment that
-- stands for the id. The functions only. Personas of institution.inc, all
-- invented: Vesna teaches K1 (Z1) and Marko K2 (Z2); Ana and Dora are students in K1; Marko
-- mentors Ana (ZM1); Lea, Petra and Tomo are of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: the application calls the two functions; nobody reads the key or makes a label.
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'the app role calls ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_shown_ids(uuid,uuid[])'),
               ('collaboration.anonymous_grading_student(uuid,uuid)')) AS t(f);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_shown_ids(uuid,uuid[])'),
               ('collaboration.anonymous_grading_student(uuid,uuid)')) AS t(f)
  CROSS JOIN (VALUES ('ductus_worker'), ('ductus_auth'), ('public')) AS u(r);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_label_of(bytea,bytea,uuid,uuid)'),
               ('collaboration.anonymous_grading_add_key()')) AS t(f)
  CROSS JOIN (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_auth'), ('public')) AS u(r);
SELECT ok(NOT has_table_privilege(r, 'collaboration.anonymous_grading_key', p), r || ' has no ' || p)
  FROM (VALUES ('ductus_app'), ('ductus_auth'), ('ductus_worker'), ('public')) AS u(r)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS v(p);
SELECT is((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'collaboration.anonymous_grading_key'::regclass), true, 'the key has forced RLS');
SELECT is(pg_temp.ask('vesna', $$ SELECT encode(secret, 'hex') FROM collaboration.anonymous_grading_key $$),
  '42501: permission denied for table anonymous_grading_key', 'a teacher''s session cannot read a key');

CREATE FUNCTION pg_temp.u(p_id uuid) RETURNS text
LANGUAGE sql AS $$ SELECT coalesce(quote_literal(p_id::text), 'NULL') || '::uuid' $$;
-- What the actor is shown for one student of the assignment.
CREATE FUNCTION pg_temp.shown(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT shown_id::text FROM collaboration.anonymous_grading_shown_ids(%s, ARRAY[%s])',
    pg_temp.u(pg_temp.id(p_assignment)), pg_temp.u(pg_temp.id(p_student))))
$$;
-- The student a shown id stands for, by name; 'none' when it is unknown.
CREATE FUNCTION pg_temp.student(p_actor text, p_assignment text, p_shown text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce((SELECT p.name FROM person p WHERE p.id::text = v), v, 'none')
    FROM (SELECT pg_temp.ask(p_actor, format('SELECT collaboration.anonymous_grading_student(%s, %s)::text',
            pg_temp.u(pg_temp.id(p_assignment)), pg_temp.u(p_shown::uuid))) AS v) t
$$;
CREATE FUNCTION pg_temp.set(p_actor text, p_assignment text, p_on boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.set_anonymous_grading(%s, %L)::text',
    pg_temp.u(pg_temp.id(p_assignment)), p_on))
$$;
CREATE TEMP TABLE label (name text PRIMARY KEY, val text);

-- 2. An assignment that is not anonymous: every id is itself, both ways, and no key exists.
SELECT is(pg_temp.shown('vesna', 'z1', s), pg_temp.id(s)::text, s || ' is shown by id while off')
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id('ana')::text), 'ana', 'and the id is itself');
SELECT is(pg_temp.student('vesna', 'z1', '00000000-0000-4000-8000-00000000dead'),
  '00000000-0000-4000-8000-00000000dead', 'an unknown id passes through for the read to refuse');
SELECT is((SELECT count(*) FROM collaboration.anonymous_grading_key), 0::bigint, 'no key before anonymous grading');
SELECT is(pg_temp.ask('anon', format('SELECT 1 FROM collaboration.anonymous_grading_shown_ids(%s, %L)',
  pg_temp.u(pg_temp.id('z1')), '{}')), 'ZD401: not authenticated', 'a label needs a session');
SELECT is(pg_temp.student('anon', 'z1', pg_temp.id('ana')::text), 'ZD401: not authenticated', 'and so does the way back');

-- 3. Turning it on makes one key; while hidden a teacher is shown a label, never the id.
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'Vesna turns Z1 on');
SELECT is((SELECT count(*) FROM collaboration.anonymous_grading_key WHERE assignment_id = pg_temp.id('z1')
             AND octet_length(secret) = 32), 1::bigint, 'one key of 32 bytes');
INSERT INTO label SELECT 'z1-' || s, pg_temp.shown('vesna', 'z1', s) FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT matches(val, '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', name || ' has the form of a uuid')
  FROM label;
SELECT is((SELECT count(*) FROM label l JOIN person p ON p.id::text = l.val), 0::bigint, 'a label is nobody''s id');
SELECT is((SELECT count(DISTINCT val) FROM label), 2::bigint, 'two students have two labels');
SELECT is(pg_temp.shown('vesna', 'z1', s), (SELECT val FROM label WHERE name = 'z1-' || s), 'the label of ' || s || ' is stable')
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', (SELECT val FROM label WHERE name = 'z1-' || s)), s, 'and finds ' || s)
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id(s)::text), 'none', 'the id of ' || s || ' is unknown while hidden')
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', '00000000-0000-4000-8000-00000000dead'), 'none', 'exactly like an unknown id');
SELECT is(pg_temp.student('vesna', 'z1', NULL), 'none', 'null stays null');
-- Repeats and nulls: one row per student.
SELECT is(pg_temp.ask('vesna', format(
  'SELECT count(*)::text || %L || count(shown_id)::text FROM collaboration.anonymous_grading_shown_ids(%s, ARRAY[%s, %s, NULL, %s])',
  '|', pg_temp.u(pg_temp.id('z1')), pg_temp.u(pg_temp.id('ana')), pg_temp.u(pg_temp.id('ana')), pg_temp.u(pg_temp.id('dora')))),
  '2|2', 'one row per distinct student');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM collaboration.anonymous_grading_shown_ids(%s, NULL)',
  pg_temp.u(pg_temp.id('z1')))), '0', 'no students, no rows');

-- 4. A label is the keyed value, not a plain digest of what the caller can know.
SELECT is((SELECT count(*) FROM person p, label l,
             LATERAL (VALUES (sha256(uuid_send(p.id))),
                             (sha256(uuid_send(pg_temp.id('z1')) || uuid_send(p.id))),
                             (sha256(uuid_send(p.id) || uuid_send(pg_temp.id('z1'))))) AS d(h)
            WHERE substr(encode(d.h, 'hex'), 1, 12) = substr(replace(l.val, '-', ''), 1, 12)), 0::bigint,
  'no unkeyed digest of the ids gives a label');
SELECT isnt(collaboration.anonymous_grading_label_of(sha256('a'), 'student', pg_temp.id('z1'), pg_temp.id('ana')),
            collaboration.anonymous_grading_label_of(sha256('b'), 'student', pg_temp.id('z1'), pg_temp.id('ana')),
  'another key gives another label');
SELECT isnt(collaboration.anonymous_grading_label_of(sha256('a'), 'student', pg_temp.id('z1'), pg_temp.id('ana')),
            collaboration.anonymous_grading_label_of(sha256('a'), 'student', pg_temp.id('z2'), pg_temp.id('ana')),
  'and so does another assignment');
SELECT isnt(collaboration.anonymous_grading_label_of(sha256('a'), 'student', pg_temp.id('z1'), pg_temp.id('ana')),
            collaboration.anonymous_grading_label_of(sha256('a'), 'work', pg_temp.id('z1'), pg_temp.id('ana')),
  'and another purpose, for the same id and the same key');

-- 5. Off and on again makes another key: new labels, and no label from before finds anyone, neither
-- while off nor afterwards. Turning on what is already on changes nothing.
INSERT INTO label SELECT 'first-' || s, val FROM (VALUES ('ana'), ('dora')) AS t(s) JOIN label ON name = 'z1-' || s;
SELECT is(pg_temp.set('vesna', 'z1', true), 'false', 'Z1 is already on');
SELECT is(pg_temp.shown('vesna', 'z1', 'ana'), (SELECT val FROM label WHERE name = 'first-ana'), 'and the label stays');
SELECT is(pg_temp.set('vesna', 'z1', false), 'true', 'Vesna turns Z1 off');
SELECT is(pg_temp.shown('vesna', 'z1', 'ana'), pg_temp.id('ana')::text, 'off shows the id');
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id('ana')::text), 'ana', 'and the id is itself');
SELECT is(pg_temp.student('vesna', 'z1', val), val, 'off, ' || name || ' passes through like an unknown id')
  FROM label WHERE name LIKE 'first-%';
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'and on again');
SELECT is((SELECT count(DISTINCT secret) FROM collaboration.anonymous_grading_key WHERE assignment_id = pg_temp.id('z1')),
  2::bigint, 'with a key of its own');
SELECT is((SELECT count(*) FROM collaboration.anonymous_grading_key k JOIN collaboration.anonymous_grading_event e
             ON e.id = k.event_id AND e.assignment_id = k.assignment_id AND e.institution_id = k.institution_id
            WHERE e.kind = 'enabled' AND e.assignment_id = pg_temp.id('z1')), 2::bigint, 'one per enabled event');
UPDATE label SET val = pg_temp.shown('vesna', 'z1', substr(name, 4)) WHERE name IN ('z1-ana', 'z1-dora');
SELECT is((SELECT count(DISTINCT val) FROM label), 4::bigint, 'every label is another one');
SELECT is((SELECT count(*) FROM label l JOIN person p ON p.id::text = l.val), 0::bigint, 'and still nobody''s id');
SELECT is(pg_temp.student('vesna', 'z1', (SELECT val FROM label WHERE name = 'z1-' || s)), s, 'the new label finds ' || s)
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', val), 'none', name || ' is unknown') FROM label WHERE name LIKE 'first-%';

-- 6. Relations (C-23): a group teacher of the course is masked; anyone else gets no label and
-- cannot resolve one.
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(
  (SELECT string_agg(pg_temp.ask('vesna', c), ' ' ORDER BY n) FROM unnest(ARRAY[
     $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$]) WITH ORDINALITY AS t (c, n)),
  'ok ok ok', 'Marko teaches Ana''s seminar group of K1');
SELECT is(pg_temp.shown('marko', 'z1', 'ana'), (SELECT val FROM label WHERE name = 'z1-ana'), 'the group teacher is shown the same label');
SELECT is(pg_temp.student('marko', 'z1', (SELECT val FROM label WHERE name = 'z1-ana')), 'ana', 'and it finds Ana');
SELECT is(pg_temp.student('marko', 'z1', pg_temp.id('ana')::text), 'none', 'the id does not');
SELECT is(pg_temp.shown(a, 'z1', 'ana'), pg_temp.id('ana')::text, a || ' gets no label of Z1')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.student(a, 'z1', (SELECT val FROM label WHERE name = 'z1-ana')),
  (SELECT val FROM label WHERE name = 'z1-ana'), a || ' cannot resolve a label of Z1')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.shown('marko', 'zm1', 'ana'), pg_temp.id('ana')::text, 'a mentored work has no label');

-- 7. Two assignments: the same student cannot be joined between them.
SELECT is(pg_temp.set('marko', 'z2', true), 'true', 'Marko turns Z2 on');
INSERT INTO label SELECT 'z2-ana', pg_temp.shown('marko', 'z2', 'ana');
SELECT isnt((SELECT val FROM label WHERE name = 'z2-ana'), (SELECT val FROM label WHERE name = 'z1-ana'),
  'Ana has another label in Z2');
SELECT is(pg_temp.student('marko', 'z2', (SELECT val FROM label WHERE name = 'z1-ana')), 'none', 'a label of Z1 is unknown in Z2');
SELECT is(pg_temp.student('marko', 'z1', (SELECT val FROM label WHERE name = 'z2-ana')), 'none', 'and the other way round');
SELECT is((SELECT count(DISTINCT secret) FROM collaboration.anonymous_grading_key), 3::bigint, 'every key is another one');

-- 8. A student who left the course is still found by the label.
UPDATE institution.course_member SET member_to = greatest(now(), member_from + interval '1 second')
 WHERE user_id = pg_temp.id('dora') AND role = 'student' AND member_to IS NULL
   AND course_id = (SELECT course_id FROM institution.assignment WHERE id = pg_temp.id('z1'));
SELECT is(pg_temp.student('vesna', 'z1', (SELECT val FROM label WHERE name = 'z1-dora')), 'dora', 'the label of a closed membership');

-- 9. After the reveal the id is shown again; the last label finds the same student.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%s)::text', pg_temp.u(pg_temp.id('z1')))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.shown(a, 'z1', 'ana'), pg_temp.id('ana')::text, a || ' is shown the id after the reveal')
  FROM (VALUES ('vesna'), ('marko')) AS t(a);
SELECT is(pg_temp.student('vesna', 'z1', pg_temp.id(s)::text), s, 'the id of ' || s || ' is itself')
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', (SELECT val FROM label WHERE name = 'z1-' || s)), s, 'the label from before finds ' || s)
  FROM (VALUES ('ana'), ('dora')) AS t(s);
SELECT is(pg_temp.student('vesna', 'z1', val), val, name || ' still finds nobody') FROM label WHERE name LIKE 'first-%';

-- 10. The key is never changed or removed.
SELECT throws_ok($$ UPDATE collaboration.anonymous_grading_key SET secret = sha256('x') $$, 'ZD403', NULL, 'a key is not changed');
SELECT throws_ok($$ DELETE FROM collaboration.anonymous_grading_key $$, 'ZD403', NULL, 'nor removed');
SELECT throws_ok($$ TRUNCATE collaboration.anonymous_grading_key $$, 'ZD403', NULL, 'nor truncated');

-- 11. Hidden without a key is an error that carries no value, never the id (Z2 loses its key here,
-- which only this test's superuser can do).
ALTER TABLE collaboration.anonymous_grading_key DISABLE TRIGGER anonymous_grading_key_append_only;
DELETE FROM collaboration.anonymous_grading_key WHERE assignment_id = pg_temp.id('z2');
ALTER TABLE collaboration.anonymous_grading_key ENABLE TRIGGER anonymous_grading_key_append_only;
SELECT is(pg_temp.shown('marko', 'z2', 'ana'), 'ZD500: anonymous grading key missing', 'no key, no answer');
SELECT is(pg_temp.student('marko', 'z2', pg_temp.id('ana')::text), 'ZD500: anonymous grading key missing', 'nor a way back');

SELECT * FROM finish();
ROLLBACK;
