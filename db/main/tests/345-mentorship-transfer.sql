-- NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's mentorships and committee places by
-- the administrator (app.mentorship_transfer_preview, app.transfer_mentorships,
-- institution.list_mentor_change_notifications). Personas of institution.inc and mentorship.inc, all
-- invented: Marko mentors Ana's master thesis (ms1, work zm1) and chairs its committee; Vesna has
-- only an ended mentorship (ms2); Iva administers fak-a, Lea fak-b; Nina's teacher role is not
-- confirmed; Petra teaches in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Privileges.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['app.mentorship_transfer_preview(uuid)', 'app.transfer_mentorships(uuid,uuid)',
                    'institution.list_mentor_change_notifications(uuid)']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE') AND NOT has_function_privilege('public', f, 'EXECUTE'),
  'only the web role calls ' || f)
  FROM unnest(ARRAY['app.mentorship_transfer_preview(uuid)', 'app.transfer_mentorships(uuid,uuid)',
                    'institution.list_mentor_change_notifications(uuid)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.require_transfer_admin()', 'institution.committee_places_of(uuid)',
                          'institution.transfer_instant(timestamptz)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['app.mentorship_transfer_preview(uuid)', 'app.transfer_mentorships(uuid,uuid)',
                          'institution.list_mentor_change_notifications(uuid)']) f;
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity'
          AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  c.relname || ': forced RLS, owned by the identity owner, no privilege for the web role')
  FROM pg_class c WHERE c.oid IN ('institution.mentorship_transfer'::regclass, 'institution.mentorship_transfer_item'::regclass);
-- NF-N-PRIGOVOR-SRV (20261223190000) appends assessment_objection after it, so the kind keeps its
-- place right after course_announcement instead of ending the order.
SELECT is((institution.notification_kind_order())[15:16], ARRAY['course_announcement', 'mentor_changed'],
  'the new kind follows course_announcement in the order');

-- 2. Who.
SELECT is(pg_temp.ask(c.actor, format('SELECT found::text FROM app.mentorship_transfer_preview({%s})', c.target)), c.result,
  format('preview of %s by %s: %s', c.target, c.actor, c.result))
FROM (VALUES
  ('iva', 'marko', 'true'), ('iva', 'vesna', 'true'), ('iva', 'nobody', 'false'), ('lea', 'marko', 'false'),
  ('iva', 'petra', 'false'),
  ('vesna', 'marko', 'ZD403: forbidden'), ('marko', 'marko', 'ZD403: forbidden'), ('ana', 'marko', 'ZD403: forbidden'),
  ('anon', 'marko', 'ZD401: not authenticated'), ('closed', 'marko', 'ZD401: not authenticated'),
  ('expired', 'marko', 'ZD401: not authenticated')
) AS c (actor, target, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT transfer_id::text FROM app.transfer_mentorships({marko}, {vesna})'), c.result,
  format('%s transfers: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
  ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(pg_temp.ask('lea', 'SELECT transfer_id::text FROM app.transfer_mentorships({marko}, {petra})'),
  'ZD404: not found', 'another institution''s administrator finds nobody to move');
SELECT is(pg_temp.ask('iva', 'SELECT transfer_id::text FROM app.transfer_mentorships({nobody}, {vesna})'),
  'ZD404: not found', 'a person who does not exist');

-- 3. Validation.
SELECT is(pg_temp.ask('iva', format('SELECT transfer_id::text FROM app.transfer_mentorships(%s, %s)', a, b)), r, w)
FROM (VALUES
  ('{marko}', '{marko}', 'ZD422: invalid input', 'to the same person'),
  ('{marko}', '{iva}', 'ZD422: invalid input', 'to the administrator themself'),
  ('{marko}', '{nina}', 'ZD404: not found', 'to a teacher nobody confirmed'),
  ('{marko}', '{petra}', 'ZD404: not found', 'to a teacher of another institution'),
  ('{marko}', '{ana}', 'ZD404: not found', 'to a student'),
  ('{marko}', '{nobody}', 'ZD404: not found', 'to nobody'),
  ('{marko}', 'NULL', 'ZD422: invalid input', 'to null'),
  ('NULL', '{vesna}', 'ZD422: invalid input', 'from null')
) AS x (a, b, r, w);
SELECT is(pg_temp.ask('iva', 'SELECT concat_ws('' '', transfer_id::text, mentorships, committees) FROM app.transfer_mentorships({vesna}, {marko})'),
  '0 0', 'nothing to move: no transfer, 0, 0');
SELECT is((SELECT count(*)::int FROM institution.mentorship_transfer) + (SELECT count(*)::int FROM institution.mentorship_transfer_item),
  0, 'nothing written by the refusals and the empty transfer');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'mentor_changed'), 0, 'no notice either');

-- 4. The effect. Names; a committee in force chaired by Marko; Marko's own note on ms1.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Izmišljenić'),
       (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljanić');
CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
SELECT is(pg_temp.ask('iva', format($q$ SELECT count(*)::text FROM app.set_work_thesis_committee(%L, %L::jsonb) $q$,
  pg_temp.mdoc(), jsonb_build_array(jsonb_build_object('userId', pg_temp.id('marko')::text, 'role', 'chair'))::text)),
  '1', 'Iva names Marko chair of the committee');
INSERT INTO institution.mentor_note (mentorship_id, institution_id, mentor_id, body)
VALUES (pg_temp.id('ms1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'Izmišljena bilješka mentora.');
-- Dora's work of the ended ms2 also has a committee naming Marko: written while ms2 was still
-- open, then ms2 ends again. An ended work's committee is history: neither listed nor moved.
UPDATE institution.mentorship SET ended_at = NULL WHERE id = pg_temp.id('ms2');
CREATE FUNCTION pg_temp.ddoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('dora') AND p.assignment_id = pg_temp.id('zm2')
$$;
SELECT is(substr(pg_temp.ask('dora', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm2'))), 1, 8),
  'opened', 'Dora opens her work while ms2 is open');
SELECT is(pg_temp.ask('iva', format($q$ SELECT count(*)::text FROM app.set_work_thesis_committee(%L, %L::jsonb) $q$,
  pg_temp.ddoc(), jsonb_build_array(jsonb_build_object('userId', pg_temp.id('marko')::text, 'role', 'member'))::text)),
  '1', 'Iva names Marko a member of the committee of Dora''s work');
UPDATE institution.mentorship SET ended_at = now() - interval '1 day' WHERE id = pg_temp.id('ms2');

SELECT is(pg_temp.ask('iva', 'SELECT jsonb_array_length(mentorships)::text || jsonb_array_length(committees)::text FROM app.mentorship_transfer_preview({marko})'),
  '11', 'the preview shows one mentorship and one committee place');
SELECT is(pg_temp.ask('iva', 'SELECT mentorships -> 0 ->> ''workType'' FROM app.mentorship_transfer_preview({marko})'),
  'master_thesis', 'with the kind of the work');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'), '1', 'Marko reads ms1');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.mentor_note'), '1', 'and his note');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'), '0', 'Vesna does not read ms1 yet');

SELECT is(pg_temp.ask('iva', 'SELECT concat_ws('' '', transfer_id IS NOT NULL, mentorships, committees) FROM app.transfer_mentorships({marko}, {vesna})'),
  't 1 1', 'Iva transfers Marko''s work to Vesna');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'), '1', 'Vesna now reads ms1');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.actor_mentorship_role({ms1})'), 'teacher', 'as its mentor');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.mentorship WHERE id = {ms1}'), '0', 'Marko no longer does');
SELECT is(pg_temp.ask('marko', 'SELECT coalesce(institution.actor_mentorship_role({ms1}), ''none'')'), 'none', 'he has no role in it');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.mentor_note'), '0',
  'Marko''s working note does not pass to Vesna (D-130)');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.mentor_note'), '0', 'nor does Marko read it any more');
SELECT is((SELECT count(*)::int FROM institution.mentor_note), 1, 'the note itself is kept');
SELECT is((SELECT count(*)::int FROM institution.mentorship WHERE id = pg_temp.id('ms1') AND mentor_id = pg_temp.id('vesna')
            AND ended_at IS NULL), 1, 'the mentorship is the same row, still open');
SELECT is((SELECT count(*)::int FROM institution.mentorship_transfer
            WHERE from_teacher_id = pg_temp.id('marko') AND to_teacher_id = pg_temp.id('vesna') AND actor_id = pg_temp.id('iva')), 1,
  'one transfer recorded with its administrator');
SELECT is((SELECT string_agg(part, ',' ORDER BY part) FROM institution.mentorship_transfer_item), 'committee,mentor', 'and its two items');

-- Notices: Ana once, Dora nothing.
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.list_mentor_change_notifications(NULL)'), '1', 'Ana is told once');
SELECT is(pg_temp.ask('ana', 'SELECT concat_ws('' '', kind, target_id = {ms1}, work_type, given_name, family_name) FROM institution.list_mentor_change_notifications(NULL)'),
  'mentor_changed t master_thesis Vesna Izmišljanić', 'with the new mentor''s name');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM institution.list_mentor_change_notifications(NULL)'), '0', 'Dora is told nothing');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'mentor_changed'), 1, 'one notice in all');
SELECT is(pg_temp.ask('dora', format('SELECT count(*)::text FROM institution.list_mentor_change_notifications(%L)',
  (SELECT id FROM institution.notification WHERE kind = 'mentor_changed'))),
  'ZD403: forbidden', 'another person''s notice is no cursor');

-- The committee names the new teacher as chair.
SELECT is(pg_temp.ask('ana', format($q$ SELECT string_agg(m ->> 'role' || ':' || (m -> 'name' ->> 'familyName'), ',')
  FROM app.read_work_thesis_committee(%L), jsonb_array_elements(members) m $q$, pg_temp.mdoc())),
  'chair:Izmišljanić', 'the committee in force names Vesna as chair instead of Marko');
SELECT is((SELECT count(*)::int FROM institution.work_thesis_committee_change), 3,
  'one new change, the two old ones kept');
SELECT is(pg_temp.ask('iva', format($q$ SELECT string_agg(m ->> 'role' || ':' || (m -> 'name' ->> 'familyName'), ',')
  FROM app.read_work_thesis_committee(%L), jsonb_array_elements(members) m $q$, pg_temp.ddoc())),
  'member:Izmišljenić', 'the committee of the ended work still names Marko: history is not rewritten');
SELECT is((SELECT count(*)::int FROM institution.mentorship_transfer_item WHERE document_id = pg_temp.ddoc()), 0,
  'and no item names that work');

-- The log of the administrator.
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.admin_action_log() WHERE action = ''mentorship_transferred'''), '1',
  'one transfer in the log');
SELECT is(pg_temp.ask('iva', 'SELECT subject_role || '' '' || actor_role FROM app.admin_action_log() WHERE action = ''mentorship_transferred'''),
  'teacher institution_admin', 'about a teacher, by the administrator');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.admin_action_log() WHERE action = ''mentorship_transferred'''), '0',
  'fak-b sees nothing of it');

-- The same call again finds nothing.
SELECT is(pg_temp.ask('iva', 'SELECT concat_ws('' '', transfer_id::text, mentorships, committees) FROM app.transfer_mentorships({marko}, {vesna})'),
  '0 0', 'a second identical call moves nothing');
SELECT is((SELECT count(*)::int FROM institution.mentorship_transfer), 1, 'and writes nothing');
SELECT is(pg_temp.ask('iva', 'SELECT jsonb_array_length(mentorships)::text || jsonb_array_length(committees)::text FROM app.mentorship_transfer_preview({marko})'),
  '00', 'the preview of Marko is empty now');

-- Every record is only ever added, for the owner too.
SELECT is(pg_temp.ask_as('ductus_identity', 'iva', format(stmt, tbl)), 'ZD409: conflict', format(what, tbl))
  FROM unnest(ARRAY['mentorship_transfer', 'mentorship_transfer_item']) AS tbl
  CROSS JOIN (VALUES ('UPDATE institution.%I SET institution_id = institution_id', '%s cannot be updated'),
                     ('DELETE FROM institution.%I', '%s cannot be deleted')) AS t(stmt, what);

SELECT * FROM finish();
ROLLBACK;
