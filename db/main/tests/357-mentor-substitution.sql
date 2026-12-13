-- NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute (app.propose_mentor_substitute,
-- app.decide_mentor_substitution, app.end_mentor_substitution, app.mentor_substitutions,
-- institution.list_mentor_substitute_notifications) and the substitute's rights on the work through
-- institution.can, actor_mentorship_role, actor_assignment_ids, work_relation, mentorship_read and
-- assignment_rubric_role.
-- Personas of institution.inc and mentorship.inc, all invented: Marko mentors Ana's master thesis
-- (ms1, work zm1); Vesna is the substitute; Iva administers fak-a, Lea fak-b; Nina's teacher role
-- is not confirmed; Petra teaches in fak-b; Dora is a student of fak-a with no part in ms1.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Privileges.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['app.propose_mentor_substitute(uuid,uuid,timestamptz,timestamptz)',
                    'app.decide_mentor_substitution(uuid,boolean)', 'app.end_mentor_substitution(uuid)',
                    'app.mentor_substitutions()', 'institution.list_mentor_substitute_notifications(uuid)',
                    'institution.actor_substitute_mentorship_ids()']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE') AND NOT has_function_privilege('public', f, 'EXECUTE'),
  'only the web role calls ' || f)
  FROM unnest(ARRAY['app.propose_mentor_substitute(uuid,uuid,timestamptz,timestamptz)',
                    'app.decide_mentor_substitution(uuid,boolean)', 'app.end_mentor_substitution(uuid)',
                    'app.mentor_substitutions()', 'institution.list_mentor_substitute_notifications(uuid)',
                    'institution.actor_substitute_mentorship_ids()']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.live_substitute(uuid,uuid)',
                          'institution.mentor_substitution_status(text,timestamptz,timestamptz,timestamptz,boolean)',
                          'institution.refuse_mentor_substitution_change()']) f;
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity'
          AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'mentor_substitution: forced RLS, owned by the identity owner, no privilege for the web role')
  FROM pg_class c WHERE c.oid = 'institution.mentor_substitution'::regclass;
SELECT is((institution.notification_kind_order())[20], 'mentor_substitute',
          'the new kind follows retention_warning (institution_announcement, 20261223640000, comes after it)');

-- Names, Ana's work and Marko's private note on ms1.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Izmišljenić'),
       (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljanić');
CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
INSERT INTO institution.mentor_note (mentorship_id, institution_id, mentor_id, body)
VALUES (pg_temp.id('ms1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'Izmišljena bilješka mentora.');

-- What Vesna may do with Ana's work, as one line.
CREATE FUNCTION pg_temp.vesna_rights() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ',
    pg_temp.ask('vesna', format('SELECT institution.can(''read'', %L)::text', pg_temp.mdoc())),
    pg_temp.ask('vesna', format('SELECT institution.can(''comment'', %L)::text', pg_temp.mdoc())),
    pg_temp.ask('vesna', format('SELECT institution.can(''write'', %L)::text', pg_temp.mdoc())),
    pg_temp.ask('vesna', 'SELECT coalesce(institution.actor_mentorship_role({ms1}), ''none'')'),
    pg_temp.ask('vesna', 'SELECT coalesce(institution.actor_assignment_role({zm1}), ''none'')'),
    pg_temp.ask('vesna', 'SELECT ({zm1}::uuid = ANY (institution.actor_assignment_ids(ARRAY[''teacher''])))::text'),
    pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'),
    coalesce(institution.work_relation(pg_temp.id('vesna'), pg_temp.id('zm1')), 'none'))
$$;
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'before anything Vesna has no part in the work');
-- The rubric of Ana's work as Vesna reads it: '<version>' (or 'none' with no rubric yet), or the refusal.
CREATE FUNCTION pg_temp.vesna_rubric() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', 'SELECT coalesce(max(version)::text, ''none'') FROM app.read_assignment_rubric_teacher({zm1})')
$$;
SELECT is(pg_temp.vesna_rubric(), 'ZD404: not found', 'nor does she read its rubric');

-- 2. Who proposes.
CREATE FUNCTION pg_temp.propose(p_actor text, p_substitute text, p_from text, p_to text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT status FROM app.propose_mentor_substitute({ms1}, %s, (%s)::timestamptz, (%s)::timestamptz)',
    p_substitute, p_from, p_to))
$$;
SELECT is(pg_temp.propose(c.actor, '{vesna}', 'now() - interval ''1 hour''', 'now() + interval ''30 days'''), c.result,
  format('%s proposes: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404: not found'), ('ana', 'ZD404: not found'), ('iva', 'ZD404: not found'),
             ('lea', 'ZD404: not found'), ('nina', 'ZD404: not found'), ('anon', 'ZD401: not authenticated'),
             ('expired', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.ask('nina', 'SELECT status FROM app.propose_mentor_substitute({ms3}, {vesna}, now(), now() + interval ''1 day'')'),
  'ZD404: not found', 'a mentor without the confirmed role proposes nothing');
SELECT is(pg_temp.ask('vesna', 'SELECT status FROM app.propose_mentor_substitute({ms2}, {marko}, now(), now() + interval ''1 day'')'),
  'ZD404: not found', 'an ended mentorship takes no substitute');

-- 3. Validation.
SELECT is(pg_temp.propose('marko', s, a, b), r, w)
FROM (VALUES
  ('{marko}', 'now()', 'now() + interval ''1 day''', 'ZD422: invalid input', 'the mentor themself'),
  ('{ana}', 'now()', 'now() + interval ''1 day''', 'ZD422: invalid input', 'the student of the work'),
  ('NULL', 'now()', 'now() + interval ''1 day''', 'ZD422: invalid input', 'nobody named'),
  ('{nina}', 'now()', 'now() + interval ''1 day''', 'ZD404: not found', 'a teacher nobody confirmed'),
  ('{petra}', 'now()', 'now() + interval ''1 day''', 'ZD404: not found', 'a teacher of another institution'),
  ('{dora}', 'now()', 'now() + interval ''1 day''', 'ZD404: not found', 'a student who is no teacher'),
  ('{nobody}', 'now()', 'now() + interval ''1 day''', 'ZD404: not found', 'a person who does not exist'),
  ('{vesna}', 'now() + interval ''1 day''', 'now()', 'ZD422: invalid input', 'an end before the start'),
  ('{vesna}', 'now()', 'now()', 'ZD422: invalid input', 'an empty period'),
  ('{vesna}', 'now() - interval ''3 days''', 'now() - interval ''1 day''', 'ZD422: invalid input', 'a period already over'),
  ('{vesna}', 'now()', 'now() + interval ''367 days''', 'ZD422: invalid input', 'longer than 366 days'),
  ('{vesna}', 'now() + interval ''400 days''', 'now() + interval ''401 days''', 'ZD422: invalid input', 'starting more than 366 days ahead'),
  ('{vesna}', '''-infinity''', 'now() + interval ''1 day''', 'ZD422: invalid input', 'an infinite start'),
  ('{vesna}', 'now()', 'NULL', 'ZD422: invalid input', 'no end')
) AS x (s, a, b, r, w);
SELECT is((SELECT count(*)::int FROM institution.mentor_substitution), 0, 'no refusal writes a proposal');

-- 4. A proposal opens nothing until an administrator confirms it.
SELECT is(pg_temp.propose('marko', '{vesna}', 'now() - interval ''1 hour''', 'now() + interval ''30 days'''),
  'pending', 'Marko proposes Vesna for a month');
CREATE FUNCTION pg_temp.sid() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM institution.mentor_substitution ORDER BY proposed_at DESC, id DESC LIMIT 1
$$;
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'a pending proposal gives Vesna nothing');
SELECT is(pg_temp.propose('marko', '{vesna}', 'now() + interval ''10 days''', 'now() + interval ''40 days'''),
  'ZD409: conflict', 'an overlapping second proposal is a conflict');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.list_mentor_substitute_notifications(NULL)'), '0',
  'Ana is told nothing yet');

-- 5. Who decides.
SELECT is(pg_temp.ask(c.actor, format('SELECT status FROM app.decide_mentor_substitution(%L, true)', pg_temp.sid())), c.result,
  format('%s confirms: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
             ('lea', 'ZD404: not found'), ('anon', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.ask('iva', 'SELECT status FROM app.decide_mentor_substitution({nobody}, true)'), 'ZD404: not found',
  'a proposal that does not exist');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, NULL)', pg_temp.sid())),
  'ZD422: invalid input', 'a decision that is neither');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, true)', pg_temp.sid())),
  'active', 'Iva confirms: the substitution is active');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, false)', pg_temp.sid())),
  'ZD409: conflict', 'a decided proposal is not decided again');

-- 6. The substitute holds the mentor's rights on the work, never the mentor's notes.
SELECT is(pg_temp.vesna_rights(), 'true true false teacher teacher true 1 teacher',
  'Vesna reads and comments on the work as its teacher; writing stays the student''s');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentor_note'), '0',
  'Marko''s private note is not Vesna''s (D-130)');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.mentor_note'), '1', 'Marko still reads it');
SELECT is(pg_temp.ask('marko', 'SELECT institution.actor_mentorship_role({ms1})'), 'teacher', 'and keeps his own rights');
SELECT is(pg_temp.vesna_rubric(), 'none', 'Vesna reads the rubric of the work as its mentor does (none yet)');
SELECT is(pg_temp.ask('vesna', format('SELECT version::text FROM app.publish_assignment_rubric({zm1}, 0, %L::jsonb)',
  jsonb_build_array(jsonb_build_object('id', 'k1', 'title', 'Izmišljeni kriterij', 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Treba doraditi', 'descriptor', ''), jsonb_build_object('label', 'Dobro', 'descriptor', ''),
    jsonb_build_object('label', 'Vrlo dobro', 'descriptor', '')))))),
  '1', 'she publishes its first version');
SELECT is(pg_temp.vesna_rubric(), '1', 'and reads back the version she published, to edit it further');
SELECT is(pg_temp.ask('marko', 'SELECT max(version)::text FROM app.read_assignment_rubric_teacher({zm1})'), '1',
  'Marko reads the same rubric');
SELECT is(pg_temp.ask('dora', 'SELECT max(version)::text FROM app.read_assignment_rubric_teacher({zm1})'), 'ZD404: not found',
  'nobody else reads it');
SELECT is(pg_temp.ask('marko', format('SELECT institution.can(''read'', %L)::text', pg_temp.mdoc())), 'true', 'on the work too');
SELECT ok(pg_temp.id('vesna') IN (SELECT t.user_id FROM institution.work_teachers(pg_temp.id('zm1'), pg_temp.id('ana'), NULL) t),
  'Vesna is told as a teacher of the work');
SELECT is(pg_temp.ask('dora', format('SELECT institution.can(''read'', %L)::text', pg_temp.mdoc())), 'false',
  'nobody else gains anything');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'), '0',
  'nor another institution');

-- 7. Who sees it: the student is told who and from when.
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.list_mentor_substitute_notifications(NULL)'), '1', 'Ana is told once');
SELECT is(pg_temp.ask('ana', 'SELECT concat_ws('' '', kind, target_id = {ms1}, work_type, given_name, family_name, status, starts_at < now()) FROM institution.list_mentor_substitute_notifications(NULL)'),
  'mentor_substitute t master_thesis Vesna Izmišljanić active t', 'with the substitute''s name, the start and the state');
SELECT is(pg_temp.ask('dora', format('SELECT count(*)::text FROM institution.list_mentor_substitute_notifications(%L)',
  (SELECT id FROM institution.notification WHERE kind = 'mentor_substitute'))),
  'ZD403: forbidden', 'another person''s notice is no cursor');
SELECT is(pg_temp.ask(c.actor, 'SELECT string_agg(concat_ws('' '', part, status, student_id IS NOT NULL, assignment_id IS NOT NULL, substitute_family_name), '','') FROM app.mentor_substitutions()'),
  c.result, format('%s lists: %s', c.actor, c.result))
FROM (VALUES ('marko', 'mentor active t t Izmišljanić'), ('vesna', 'substitute active t t Izmišljanić'),
             ('ana', 'student active t t Izmišljanić'), ('iva', 'admin active f f Izmišljanić'),
             ('dora', NULL), ('lea', NULL), ('anon', 'ZD401: not authenticated')) AS c (actor, result);

-- 8. An early end: from then on Vesna has nothing.
SELECT is(pg_temp.ask(c.actor, format('SELECT status FROM app.end_mentor_substitution(%L)', pg_temp.sid())), c.result,
  format('%s ends it: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404: not found'), ('ana', 'ZD404: not found'), ('lea', 'ZD404: not found'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.ask('marko', format('SELECT status FROM app.end_mentor_substitution(%L)', pg_temp.sid())), 'ended',
  'Marko ends it early');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'Vesna''s rights are gone');
SELECT is(pg_temp.vesna_rubric(), 'ZD404: not found', 'the rubric with them');
SELECT is(pg_temp.ask('marko', format('SELECT status FROM app.end_mentor_substitution(%L)', pg_temp.sid())),
  'ZD409: conflict', 'an ended one is not ended again');
SELECT is(pg_temp.ask('ana', 'SELECT status FROM institution.list_mentor_substitute_notifications(NULL)'), 'ended',
  'Ana''s notice shows it ended');

-- 9. A declined proposal opens nothing; an administrator may end a pending one.
SELECT is(pg_temp.propose('marko', '{vesna}', 'now()', 'now() + interval ''7 days'''), 'pending', 'a new proposal');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, false)', pg_temp.sid())),
  'declined', 'Iva declines it');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'a declined proposal gives nothing');
SELECT is(pg_temp.propose('marko', '{vesna}', 'now()', 'now() + interval ''7 days'''), 'pending',
  'the same period may be proposed again after a decline');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.end_mentor_substitution(%L)', pg_temp.sid())), 'ended',
  'Iva withdraws the pending one');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'mentor_substitute'), 1,
  'only a confirmation tells the student');

-- 10. The period decides by itself: a confirmed substitution in the future and one already over
-- (written directly, as the time cannot be moved in a test) give nothing.
INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at,
                                             proposed_at, decision, decided_at, decided_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() + interval '5 days', now() + interval '9 days', now() - interval '2 days', 'confirmed', now(), pg_temp.id('iva')),
       (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() - interval '9 days', now() - interval '1 second', now() - interval '3 days', 'confirmed', now(), pg_temp.id('iva'));
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'before its start and after its end Vesna has nothing');
SELECT is(pg_temp.vesna_rubric(), 'ZD404: not found', 'not even the rubric');
SELECT is(pg_temp.ask('marko', 'SELECT string_agg(status, '','' ORDER BY proposed_at) FROM app.mentor_substitutions()'),
  'expired,scheduled,ended,declined,ended', 'the states as Marko lists them');
SELECT is(pg_temp.propose('marko', '{vesna}', 'now() + interval ''6 days''', 'now() + interval ''7 days'''),
  'ZD409: conflict', 'a proposal overlapping a scheduled substitution is a conflict');

-- A live substitution ends with the mentorship's mentor: a transfer to someone else closes it.
INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at,
                                             decision, decided_at, decided_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() - interval '1 hour', now() + interval '2 days', 'confirmed', now(), pg_temp.id('iva'));
SELECT is(pg_temp.vesna_rights(), 'true true false teacher teacher true 1 teacher', 'a live substitution again');

-- The substitute's own working notes: written and read back by her only; Marko's stay his.
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.create_mentor_note({ms1}, ''Izmišljena bilješka zamjenice.'')'),
  '1', 'Vesna writes a note of her own while substituting');
SELECT is(pg_temp.ask('vesna', 'SELECT string_agg(body, '','') FROM institution.mentor_note'), 'Izmišljena bilješka zamjenice.',
  'she reads her own note back, and only it');
SELECT is(pg_temp.ask('marko', 'SELECT string_agg(body, '','') FROM institution.mentor_note'), 'Izmišljena bilješka mentora.',
  'Marko reads only his own');

UPDATE institution.mentorship SET mentor_id = pg_temp.id('nina') WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'another mentor: the substitution is over');
SELECT is((SELECT count(*)::int FROM institution.mentor_substitution
            WHERE mentorship_id = pg_temp.id('ms1') AND ended_at IS NULL AND decision IS DISTINCT FROM 'declined'), 0,
  'the change of mentor closed every open substitution for good');
UPDATE institution.mentorship SET mentor_id = pg_temp.id('marko') WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none',
  'moved back to Marko, the old substitution does not come back');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentor_note'), '0',
  'nor do her notes once she is no longer the substitute');

-- Without the confirmed teacher role the substitute has nothing either.
INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at,
                                             decision, decided_at, decided_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() - interval '1 hour', now() + interval '2 days', 'confirmed', now(), pg_temp.id('iva'));
SELECT is(pg_temp.vesna_rights(), 'true true false teacher teacher true 1 teacher', 'a new live substitution');
-- The same through the administrator's transfer (app.transfer_mentorships): moved to Vesna and back
-- to Marko, the substitution confirmed before does not come back; only a new proposal and a new
-- confirmation open the work again.
SELECT is(pg_temp.ask('iva', 'SELECT mentorships::text FROM app.transfer_mentorships({marko}, {vesna})'), '1',
  'Iva transfers Marko''s mentorship to Vesna');
SELECT is(pg_temp.ask('iva', 'SELECT mentorships::text FROM app.transfer_mentorships({vesna}, {marko})'), '1',
  'and back to Marko');
SELECT is(pg_temp.ask('marko', 'SELECT institution.actor_mentorship_role({ms1})'), 'teacher', 'Marko mentors the work again');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none',
  'the substitution from before the transfers stays closed');
SELECT is((SELECT count(*)::int FROM institution.mentor_substitution
            WHERE mentorship_id = pg_temp.id('ms1') AND ended_at IS NULL AND decision IS DISTINCT FROM 'declined'), 0,
  'the transfers closed every open substitution');
SELECT is(pg_temp.propose('marko', '{vesna}', 'now()', 'now() + interval ''2 days'''), 'pending',
  'Marko may propose Vesna again');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, true)', pg_temp.sid())),
  'active', 'and Iva confirms the new one');
SELECT is(pg_temp.vesna_rights(), 'true true false teacher teacher true 1 teacher', 'only the new confirmation opens the work');
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher' AND institution_id = pg_temp.id('fak_a');
SELECT is(pg_temp.vesna_rights(), 'false false false none none false 0 none', 'a revoked role closes it');

-- 11. A proposal changes only by its decision and its end, for the owner too.
SELECT is(pg_temp.ask_as('ductus_identity', 'iva', s), 'ZD409: conflict', w)
FROM (VALUES
  ('UPDATE institution.mentor_substitution SET ends_at = ends_at + interval ''1 day''', 'the period is fixed'),
  ('UPDATE institution.mentor_substitution SET substitute_id = mentor_id', 'the substitute is fixed'),
  ('UPDATE institution.mentor_substitution SET decision = ''declined'' WHERE decision = ''confirmed''', 'a decision is final'),
  ('DELETE FROM institution.mentor_substitution', 'a proposal is never deleted'),
  ('TRUNCATE institution.mentor_substitution', 'nor truncated')
) AS x (s, w);

SELECT * FROM finish();
