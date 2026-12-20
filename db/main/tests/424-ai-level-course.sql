-- AI-RAZINE-KOLEGIJ-SRV: a course chooses one of its institution's AI levels
-- when it is created (docs/contracts/ai-levels-v1.md §7, T1-T12). The choice
-- is optional (D1); the level sets the course's policy and the default
-- declaration_required of its new assignments (D2).
-- Every person, course and level below is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Each path: the course id, or "SQLSTATE: message".
CREATE FUNCTION pg_temp.teacher(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, format('SELECT institution.create_course(%s)::text', p_args)) $$;
CREATE FUNCTION pg_temp.opening(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome || '' '' || course_id FROM institution.teacher_open_course(%s)', p_args))
$$;
CREATE FUNCTION pg_temp.admin(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_create_course(%s)::text', p_args))
$$;
-- The stored level of a course by name, "-" for none.
CREATE FUNCTION pg_temp.level_of(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(c.ai_policy || ' ' || coalesce(c.ai_level_key, '-'), ', ') FROM institution.course c WHERE c.name = p_name
$$;
CREATE FUNCTION pg_temp.courses() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM institution.course $$;
CREATE TEMP TABLE before_count AS SELECT pg_temp.courses() AS n;

-- T1: the column.
SELECT is((SELECT format_type(a.atttypid, a.atttypmod) || ' ' || NOT a.attnotnull FROM pg_attribute a
            WHERE a.attrelid = 'institution.course'::regclass AND a.attname = 'ai_level_key'),
  'text true', 'T1: institution.course.ai_level_key is a nullable text');
SELECT is((SELECT count(*) FROM institution.course WHERE ai_level_key IS NOT NULL), 0::bigint,
  'T1: no existing course has a level');
SELECT throws_ok($$ UPDATE institution.course SET ai_level_key = 'Krivo' WHERE id = pg_temp.id('k1') $$,
  '23514', NULL, 'T1: a key of the wrong form is refused');
SELECT is(pg_temp.ask('vesna', 'SELECT coalesce(ai_level_key, ''-'') FROM institution.course WHERE id = {k1}'), '-',
  'T1: the application reads the column of a course it sees');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.course WHERE id = {k3}'), '0',
  'T1: and still not a course outside its relations (RLS)');

-- T2: signatures and privileges.
SELECT is(pg_get_function_arguments(f.sig::regprocedure), f.args, 'T2: ' || f.sig || ' takes the level last, NULL by default')
FROM (VALUES
  ('institution.create_course(text,text,text,text)',
   'p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text DEFAULT NULL::text'),
  ('institution.teacher_open_course(text,text,text,text)',
   'p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text DEFAULT NULL::text'),
  ('institution.admin_create_course(text,text,text,uuid,text)',
   'p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid, p_ai_level_key text DEFAULT NULL::text')
) f (sig, args);
SELECT is_empty($$ SELECT p.oid::regprocedure::text FROM pg_proc p
                    WHERE p.oid::regprocedure::text IN ('institution.create_course(text,text,text)',
                      'institution.teacher_open_course(text,text,text)', 'institution.admin_create_course(text,text,text,uuid)') $$,
  'T2: the old signatures are gone');
SELECT is((SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
            WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
              AND has_function_privilege(r.rolname, f.sig, 'EXECUTE')),
  'ductus_app', 'T2: only ductus_app may call ' || f.sig)
FROM unnest(ARRAY['institution.create_course(text,text,text,text)', 'institution.teacher_open_course(text,text,text,text)',
                  'institution.admin_create_course(text,text,text,uuid,text)']) f (sig);
SELECT ok(NOT has_function_privilege('public', f.sig, 'EXECUTE'), 'T2: PUBLIC may not call ' || f.sig)
FROM unnest(ARRAY['institution.create_course(text,text,text,text)', 'institution.teacher_open_course(text,text,text,text)',
                  'institution.admin_create_course(text,text,text,uuid,text)']) f (sig);
SELECT is_empty($$ SELECT r.rolname || ' ' || f.sig FROM pg_roles r
                    CROSS JOIN unnest(ARRAY['institution.course_ai_level(institution.course)',
                                            'institution.usable_ai_level_policy(text)',
                                            'institution.course_ai_level_consistent()',
                                            'institution.assignment_level_declaration()']) f (sig)
                    WHERE (r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity')
                      AND has_function_privilege(r.rolname, f.sig, 'EXECUTE') $$,
  'T2: the helpers are private to the identity owner');

-- T9: the role before the level; nothing about levels leaks.
SELECT is(v.answer, v.expected, 'T9: ' || v.what)
FROM (VALUES
  (1, pg_temp.teacher('ana', $$ 'Izmišljeni A', '2026/2027', 'prohibited', 'nema' $$), 'ZD403: forbidden', 'a student'),
  (2, pg_temp.teacher('nina', $$ 'Izmišljeni A', '2026/2027', 'prohibited', 'nema' $$), 'ZD403: forbidden',
   'an unconfirmed teacher'),
  (3, pg_temp.teacher('iva', $$ 'Izmišljeni A', '2026/2027', 'prohibited', 'nema' $$), 'ZD403: forbidden',
   'an administrator on the teacher''s path'),
  (4, pg_temp.teacher('anon', $$ 'Izmišljeni A', '2026/2027', 'prohibited', 'nema' $$), 'ZD401: not authenticated',
   'no session'),
  (5, pg_temp.opening('ana', $$ 'Izmišljeni A', '2026/2027', 'prohibited', 'nema' $$), 'ZD403: forbidden',
   'a student opening a course'),
  (6, pg_temp.admin('vesna', $$ 'Izmišljeni A', '2026/2027', 'prohibited', {marko}, 'nema' $$), 'ZD403: forbidden',
   'a teacher on the administrator''s path')
) v (n, answer, expected, what) ORDER BY v.n;

-- T3: without a level, as before, with the old number of arguments too.
SELECT ok(pg_temp.teacher('vesna', $$ 'Bez razine T', '2026/2027', 'prohibited' $$) ~ '^[0-9a-f-]{36}$',
  'T3: create_course with three arguments');
SELECT ok(pg_temp.teacher('vesna', $$ 'Bez razine T2', '2026/2027', 'encouraged', NULL $$) ~ '^[0-9a-f-]{36}$',
  'T3: create_course with a NULL level');
SELECT ok(pg_temp.opening('marko', $$ 'Bez razine O', '2026/2027', 'encouraged' $$) ~ '^created ',
  'T3: teacher_open_course with three arguments');
SELECT ok(pg_temp.admin('iva', $$ 'Bez razine A', '2026/2027', 'partially_allowed', {marko} $$) ~ '^[0-9a-f-]{36}$',
  'T3: admin_create_course with four arguments');
SELECT is(pg_temp.level_of(n), p || ' -', 'T3: ' || n || ' keeps only its policy')
FROM (VALUES ('Bez razine T', 'prohibited'), ('Bez razine T2', 'encouraged'), ('Bez razine O', 'encouraged'),
             ('Bez razine A', 'partially_allowed')) v (n, p);

-- T4: a template key while the institution stores no level.
SELECT ok(pg_temp.teacher('vesna', $$ 'Predložak T', '2026/2027', 'partially_allowed', 'partially_allowed' $$) ~ '^[0-9a-f-]{36}$',
  'T4: create_course with a template key');
SELECT ok(pg_temp.opening('marko', $$ 'Predložak O', '2026/2027', 'prohibited', 'prohibited' $$) ~ '^created ',
  'T4: teacher_open_course with a template key');
SELECT ok(pg_temp.admin('iva', $$ 'Predložak A', '2026/2027', 'encouraged', {marko}, 'encouraged' $$) ~ '^[0-9a-f-]{36}$',
  'T4: admin_create_course with a template key');
SELECT is(pg_temp.level_of(n), k || ' ' || k, 'T4: ' || n || ' stores the template key')
FROM (VALUES ('Predložak T', 'partially_allowed'), ('Predložak O', 'prohibited'), ('Predložak A', 'encouraged')) v (n, k);
SELECT is((SELECT count(*) FROM institution.ai_level WHERE institution_id = pg_temp.id('fak_a')), 0::bigint,
  'T4: choosing a template level stores no level');

-- T12: the choice holds the administrators' lock, shared, until the end of the transaction.
SELECT ok(EXISTS (SELECT 1 FROM pg_locks l
                   CROSS JOIN LATERAL (SELECT hashtextextended('ai_level:' || pg_temp.id('fak_a')::text, 0) AS k) h
                   WHERE l.locktype = 'advisory' AND l.mode = 'ShareLock' AND l.granted AND l.pid = pg_backend_pid()
                     AND l.objsubid = 1 AND l.classid::text::bigint = (h.k >> 32) & 4294967295
                     AND l.objid::text::bigint = h.k & 4294967295),
  'T12: the shared advisory lock ai_level:<institution> is held');

-- Fak-b stores a level of its own, which fak-a can never name.
SELECT is(pg_temp.ask('lea', $$ SELECT app.ai_level_create('tudja', 'Tuđa razina', 'Other level', 'Opis.', 'Text.',
                                'prohibited', NULL, true, false, true)::text $$), 'true', 'fak-b adds a level');

-- T5, T6: unknown, malformed, another institution's level, and a policy that is not the level's.
SELECT is(v.answer, 'ZD422: invalid input', 'T5/T6: ' || v.what)
FROM (VALUES
  (pg_temp.teacher('vesna', $$ 'Krivo T1', '2026/2027', 'prohibited', 'nepostojeca' $$), 'create_course, an unknown key'),
  (pg_temp.teacher('vesna', $$ 'Krivo T2', '2026/2027', 'prohibited', 'Prohibited' $$), 'create_course, a key of the wrong form'),
  (pg_temp.teacher('vesna', $$ 'Krivo T3', '2026/2027', 'prohibited', 'tudja' $$), 'create_course, a level of fak-b'),
  (pg_temp.teacher('vesna', $$ 'Krivo T4', '2026/2027', 'encouraged', 'prohibited' $$), 'create_course, another policy'),
  (pg_temp.opening('marko', $$ 'Krivo O1', '2026/2027', 'prohibited', 'nepostojeca' $$), 'teacher_open_course, an unknown key'),
  (pg_temp.opening('marko', $$ 'Krivo O2', '2026/2027', 'prohibited', 'tudja' $$), 'teacher_open_course, a level of fak-b'),
  (pg_temp.opening('marko', $$ 'Krivo O3', '2026/2027', 'prohibited', 'encouraged' $$), 'teacher_open_course, another policy'),
  (pg_temp.admin('iva', $$ 'Krivo A1', '2026/2027', 'prohibited', {marko}, 'nepostojeca' $$), 'admin_create_course, an unknown key'),
  (pg_temp.admin('iva', $$ 'Krivo A2', '2026/2027', 'prohibited', {marko}, 'tudja' $$), 'admin_create_course, a level of fak-b'),
  (pg_temp.admin('iva', $$ 'Krivo A3', '2026/2027', 'encouraged', {marko}, 'prohibited' $$), 'admin_create_course, another policy')
) v (answer, what);
SELECT is(pg_temp.courses(), (SELECT n FROM before_count) + 7, 'T5/T6: the refusals created no course');

-- T7: once the administrator stores levels, an active one is usable, a retired one is not.
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_create('obvezna', 'Uz obveznu izjavu', 'With a declaration', 'Opis.',
                               'Text.', 'partially_allowed', ARRAY['proofreading'], true, false, true)::text $$),
  'true', 'iva adds a level that requires a declaration');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_create('stara', 'Stara razina', 'Old level', 'Opis.', 'Text.',
                               'encouraged', NULL, true, true, false)::text $$), 'true', 'and one she will retire');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('stara')::text || app.ai_level_retire('prohibited')::text $$),
  'truetrue', 'she retires it and the template level prohibited');
SELECT ok(pg_temp.teacher('vesna', $$ 'Obvezna T', '2026/2027', 'partially_allowed', 'obvezna' $$) ~ '^[0-9a-f-]{36}$',
  'T7: create_course with an active level of the institution');
SELECT ok(pg_temp.opening('marko', $$ 'Obvezna O', '2026/2027', 'partially_allowed', 'obvezna' $$) ~ '^created ',
  'T7: teacher_open_course with it');
SELECT ok(pg_temp.admin('iva', $$ 'Obvezna A', '2026/2027', 'partially_allowed', {marko}, 'obvezna' $$) ~ '^[0-9a-f-]{36}$',
  'T7: admin_create_course with it');
SELECT ok(pg_temp.teacher('vesna', $$ 'Predložak T7', '2026/2027', 'encouraged', 'encouraged' $$) ~ '^[0-9a-f-]{36}$',
  'T7: a template key not retired is still usable, now a stored level');
SELECT is(v.answer, 'ZD422: invalid input', 'T7: ' || v.what)
FROM (VALUES
  (pg_temp.teacher('vesna', $$ 'Stara T', '2026/2027', 'encouraged', 'stara' $$), 'create_course, a retired level'),
  (pg_temp.teacher('vesna', $$ 'Stara T2', '2026/2027', 'prohibited', 'prohibited' $$), 'create_course, a retired template key'),
  (pg_temp.opening('marko', $$ 'Stara O', '2026/2027', 'encouraged', 'stara' $$), 'teacher_open_course, a retired level'),
  (pg_temp.admin('iva', $$ 'Stara A', '2026/2027', 'encouraged', {marko}, 'stara' $$), 'admin_create_course, a retired level')
) v (answer, what);
SELECT is(pg_temp.level_of('Obvezna T') || ' | ' || pg_temp.level_of('Obvezna O') || ' | ' || pg_temp.level_of('Obvezna A'),
  'partially_allowed obvezna | partially_allowed obvezna | partially_allowed obvezna', 'T7: each course stores the level');

-- T8: the same course sent again.
SELECT is(pg_temp.teacher('vesna', $$ 'Obvezna T', '2026/2027', 'partially_allowed', 'obvezna' $$),
  (SELECT id::text FROM institution.course WHERE name = 'Obvezna T'), 'T8: the same level answers the same course');
SELECT is(pg_temp.teacher('vesna', $$ 'Obvezna T', '2026/2027', 'partially_allowed' $$), 'ZD409: conflict',
  'T8: the same course without its level is a conflict');
SELECT is(pg_temp.teacher('vesna', $$ 'Obvezna T', '2026/2027', 'partially_allowed', 'partially_allowed' $$), 'ZD409: conflict',
  'T8: the same course with the template level is a conflict');
SELECT is(pg_temp.teacher('vesna', $$ 'Bez razine T2', '2026/2027', 'encouraged', 'encouraged' $$),
  (SELECT id::text FROM institution.course WHERE name = 'Bez razine T2'),
  'T8: a course without a level and the template key of its policy are the same course');
SELECT is(pg_temp.teacher('vesna', $$ 'Predložak T7', '2026/2027', 'encouraged' $$),
  (SELECT id::text FROM institution.course WHERE name = 'Predložak T7'), 'T8: and the other way round');
SELECT is(pg_temp.admin('iva', $$ 'Obvezna A', '2026/2027', 'partially_allowed', {marko}, 'obvezna' $$),
  (SELECT id::text FROM institution.course WHERE name = 'Obvezna A'), 'T8: admin_create_course, the same level');
SELECT is(pg_temp.admin('iva', $$ 'Obvezna A', '2026/2027', 'partially_allowed', {marko} $$), 'ZD409: conflict',
  'T8: admin_create_course, the same course without its level');
SELECT is(pg_temp.admin('iva', $$ 'Bez razine A', '2026/2027', 'partially_allowed', {marko}, 'obvezna' $$), 'ZD409: conflict',
  'T8: admin_create_course, a level for a course created without one');
SELECT is(pg_temp.opening('vesna', $$ 'Obvezna O', '2026/2027', 'encouraged', 'encouraged' $$),
  'existing ' || (SELECT id::text FROM institution.course WHERE name = 'Obvezna O'),
  'T8: teacher_open_course offers the existing course, whatever the level');
SELECT is(pg_temp.level_of('Obvezna O'), 'partially_allowed obvezna', 'T8: and changes nothing of it');
SELECT is(pg_temp.teacher('vesna', $$ 'Obvezna T', '2026/2027', 'encouraged', 'encouraged' $$), 'ZD409: conflict',
  'T8: another policy and level is a conflict');

-- T10: the trigger keeps a course's policy that of its level, whoever writes it.
SELECT throws_ok($$ INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, ai_level_key, created_by)
                    VALUES (pg_temp.id('fak_a'), 'Izravno 1', '2026/2027', 'encouraged', 'obvezna', pg_temp.id('vesna')) $$,
  '23514', 'a course has the policy of its AI level', 'T10: a row whose policy is not the level''s');
SELECT throws_ok($$ INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, ai_level_key, created_by)
                    VALUES (pg_temp.id('fak_a'), 'Izravno 2', '2026/2027', 'prohibited', 'tudja', pg_temp.id('vesna')) $$,
  '23514', 'a course has the policy of its AI level', 'T10: a row whose level is not of its institution');
SELECT throws_ok($$ UPDATE institution.course SET ai_policy = 'encouraged' WHERE name = 'Obvezna T' $$,
  '23514', 'a course has the policy of its AI level', 'T10: a policy changed away from the level');
SELECT lives_ok($$ UPDATE institution.course SET ai_level_key = 'stara', ai_policy = 'encouraged' WHERE name = 'Bez razine T2' $$,
  'T10: a retired level still names a known level (an existing course keeps it)');

-- T11: the default declaration of a new assignment (D2).
-- The teacher of the course creates an assignment; its switch, or the refusal.
CREATE FUNCTION pg_temp.assignment_in(p_course text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_answer text := pg_temp.ask(CASE WHEN p_course LIKE '% O' OR p_course LIKE '% A' THEN 'marko' ELSE 'vesna' END,
    format($q$ SELECT institution.create_assignment(%L::uuid, 'Izmišljeni zadatak', 'Upute.', 'essay',
                 '2026-11-02 08:00+01', '2026-12-01 23:59+01', 'prohibited', '{}', 'basic', false, NULL, NULL)::text $q$,
           (SELECT id FROM institution.course WHERE name = p_course)));
BEGIN
  RETURN coalesce((SELECT a.declaration_required::text FROM institution.assignment a WHERE a.id::text = v_answer), v_answer);
END
$$;
SELECT is(pg_temp.assignment_in(v.course), v.required, 'T11: a new assignment of ' || v.course || ': ' || v.what)
FROM (VALUES
  (1, 'Obvezna T', 'true', 'its level requires a declaration'),
  (2, 'Obvezna O', 'true', 'the same, a course a teacher opened'),
  (3, 'Obvezna A', 'true', 'the same, an administrator''s course'),
  (4, 'Bez razine T', 'false', 'no level: the column default'),
  (5, 'Predložak T', 'false', 'a template level requires none'),
  (6, 'Predložak T7', 'false', 'a stored template level requires none')
) v (n, course, required, what) ORDER BY v.n;
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('obvezna')::text $$), 'true', 'iva retires the level');
SELECT is(pg_temp.assignment_in('Obvezna T'), 'true', 'T11: a level retired after the course was created still applies');
SELECT is((SELECT count(*) FROM audit.declaration_required_event e JOIN institution.assignment a ON a.id = e.assignment_id
            JOIN institution.course c ON c.id = a.course_id WHERE c.name LIKE 'Obvezna%'), 0::bigint,
  'T11: the default is no change of the switch, so the trail has no row');
SELECT is((SELECT a.declaration_required FROM institution.assignment a WHERE a.id = pg_temp.id('z1')), false,
  'T11: an existing assignment is untouched');

SELECT * FROM finish();
ROLLBACK;
