-- ARH-S9d: what an administrator does through a route shared with teachers and mentors joins the
-- administrators' action log (20261227370000_shared_admin_actions.sql): the row is written with the
-- action, only when the database confirms the person acted as an administrator, and it names no key,
-- value, group or person acted on.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(61);

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity',
  'the trail: forced RLS, owned by the identity owner')
  FROM pg_class c WHERE c.oid = 'audit.shared_admin_action'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_evidence', 'ductus_test_stranger', 'public']) r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r, 'audit.shared_admin_action', p) $$,
  'no runtime role reads or writes the trail');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy
      WHERE polrelid = 'audit.shared_admin_action'::regclass $$,
  $$ VALUES ('shared_admin_action_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT columns_are('audit', 'shared_admin_action',
  ARRAY['id', 'institution_id', 'actor_id', 'action', 'course_id', 'occurred_at'],
  'a row says who, what, in which course and when, nothing else');
SELECT is_empty(
  $$ SELECT s FROM unnest(ARRAY['audit', 'app', 'institution', 'settings']) s
      WHERE has_schema_privilege('ductus_identity', s, 'CREATE') $$,
  'the identity owner keeps no CREATE after the migration');

CREATE FUNCTION pg_temp.trail() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(s.action, ',' ORDER BY s.occurred_at, s.action), '') FROM audit.shared_admin_action s $$;
CREATE FUNCTION pg_temp.logged(p_actor text, p_action text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.admin_action_log() l WHERE l.action = %L', p_action)) $$;

-- 2. A group and its teacher: the course's own teacher leaves no row, the administrator one.
CREATE TEMP TABLE made (name text PRIMARY KEY, id text) ON COMMIT DROP;
INSERT INTO made VALUES ('vesna', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'S9d nastavnica')::text $$));
SELECT is(pg_temp.ask('vesna', format('SELECT ''done'' FROM (SELECT institution.assign_group_teacher(%L, {vesna})) x',
  (SELECT id FROM made WHERE name = 'vesna'))), 'done', 'the teacher assigns herself to her group');
SELECT is(pg_temp.trail(), '', 'the teacher''s group and assignment are not an administrator''s action');
INSERT INTO made VALUES ('iva', pg_temp.ask('iva', $$ SELECT institution.create_seminar_group({k1}, 'S9d administratorica')::text $$));
SELECT matches((SELECT id FROM made WHERE name = 'iva'), '^[0-9a-f-]{36}$', 'the administrator creates a group');
SELECT is(pg_temp.trail(), 'course_group_created', 'and it is recorded once');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.create_seminar_group({k1}, 'S9d administratorica')::text $$) IS NOT NULL
          AND pg_temp.trail() = 'course_group_created', true, 'a repeated or refused creation adds no row');
SELECT is(pg_temp.ask('iva', format('SELECT ''done'' FROM (SELECT institution.assign_group_teacher(%L, {vesna})) x',
  (SELECT id FROM made WHERE name = 'iva'))), 'done', 'the administrator assigns the group''s teacher');
SELECT is((SELECT count(*) FROM audit.shared_admin_action s WHERE s.action = 'course_group_teacher_assigned'
            AND s.actor_id = pg_temp.id('iva') AND s.institution_id = pg_temp.id('fak_a')
            AND s.course_id = pg_temp.id('k1')), 1::bigint, 'recorded with the actor, the institution and the course');
SELECT is(pg_temp.ask('lea', $$ SELECT institution.create_seminar_group({k1}, 'S9d tuđa')::text $$) ~ '^ZD40[34]', true,
  'another institution''s administrator is refused');
SELECT is((SELECT count(*) FROM audit.shared_admin_action), 2::bigint, 'and leaves no row');

-- 3. A course setting: the administrator's, not the teacher's.
SELECT matches(pg_temp.ask('vesna', $$ SELECT settings.set_value('course', {k1}, 's9d.size', '16')::text $$), '^[0-9]+$',
  'the teacher sets a course setting');
SELECT is((SELECT count(*) FROM audit.shared_admin_action WHERE action = 'course_setting_changed'), 0::bigint, 'no row for it');
SELECT matches(pg_temp.ask('iva', $$ SELECT settings.set_value('course', {k1}, 's9d.size', '18')::text $$), '^[0-9]+$',
  'the administrator sets it');
SELECT is(pg_temp.ask('iva', $$ SELECT coalesce(settings.set_value('course', {k1}, 's9d.size', '18')::text, 'none') $$), 'none',
  'the same value again changes nothing');
SELECT is((SELECT count(*) FROM audit.shared_admin_action WHERE action = 'course_setting_changed'
            AND actor_id = pg_temp.id('iva') AND course_id = pg_temp.id('k1')), 1::bigint, 'one row for the one change');
SELECT matches(pg_temp.ask('iva', $$ SELECT settings.set_value('personal', NULL, 's9d.size', '18')::text $$), '^[0-9]+$',
  'her personal setting');
SELECT matches(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 's9d.size', '18')::text $$), '^[0-9]+$',
  'and the institution''s');
SELECT is((SELECT count(*) FROM audit.shared_admin_action), 3::bigint, 'write no second trail beside settings.change');
SELECT is(pg_temp.logged('iva', 'institution_setting_changed'), '1', 'the log reads the institution''s change from settings.change');

-- 4. The end of a substitution: the administrator's, not the mentor's own.
CREATE FUNCTION pg_temp.substitution() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('marko', 'SELECT substitution_id::text FROM app.propose_mentor_substitute({ms1}, {vesna},
                                 now() - interval ''1 hour'', now() + interval ''30 days'')') $$;
INSERT INTO made VALUES ('sub1', pg_temp.substitution());
SELECT isnt(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, true)',
  (SELECT id FROM made WHERE name = 'sub1'))), NULL, 'a substitution is approved');
SELECT is(pg_temp.ask('marko', format('SELECT status FROM app.end_mentor_substitution(%L)',
  (SELECT id FROM made WHERE name = 'sub1'))), 'ended', 'the mentor ends it');
SELECT is((SELECT count(*) FROM audit.shared_admin_action WHERE action = 'mentor_substitution_ended'), 0::bigint, 'no row for it');
INSERT INTO made VALUES ('sub2', pg_temp.substitution());
SELECT isnt(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, true)',
  (SELECT id FROM made WHERE name = 'sub2'))), NULL, 'another is approved');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.end_mentor_substitution(%L)',
  (SELECT id FROM made WHERE name = 'sub2'))), 'ended', 'the administrator ends it');
SELECT is((SELECT count(*) FROM audit.shared_admin_action WHERE action = 'mentor_substitution_ended'
            AND actor_id = pg_temp.id('iva') AND course_id IS NULL), 1::bigint, 'one row, without the student or the mentor');

-- 5. Trails that already tell the parts apart: only the administrator's rows are read.
INSERT INTO institution.work_thesis_stage_event (seq, institution_id, document_id, stage, actor_id, actor_part) OVERRIDING SYSTEM VALUE
VALUES (9001, pg_temp.id('fak_a'), 's9d-rad', 'submitted_to_office', pg_temp.id('iva'), 'faculty'),
       (9002, pg_temp.id('fak_a'), 's9d-rad', 'none', pg_temp.id('marko'), 'mentor');
INSERT INTO institution.thesis_form (institution_id, code, version, title, work_types, active, created_by)
VALUES (pg_temp.id('fak_a'), 's9d-obrazac', 1, 'Obrazac', ARRAY['bachelor_thesis'], true, pg_temp.id('iva'));
INSERT INTO institution.work_thesis_form_event (seq, institution_id, document_id, form_code, form_version, state, actor_id, actor_part) OVERRIDING SYSTEM VALUE
VALUES (9001, pg_temp.id('fak_a'), 's9d-rad', 's9d-obrazac', 1, 'accepted', pg_temp.id('iva'), 'faculty'),
       (9002, pg_temp.id('fak_a'), 's9d-rad', 's9d-obrazac', 1, 'accepted', pg_temp.id('marko'), 'mentor'),
       (9003, pg_temp.id('fak_a'), 's9d-rad', 's9d-obrazac', 1, 'submitted', pg_temp.id('ana'), 'student');
WITH r AS (
  INSERT INTO identity.problem_report (reference, institution_id, user_id, category, description, app_version, browser_family)
  VALUES ('PR-0123456789', pg_temp.id('fak_a'), pg_temp.id('ana'), 'technical', 'Ne radi.', '1.0.0', 'other') RETURNING id)
INSERT INTO identity.problem_report_status_event (institution_id, report_id, status, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), r.id, v.status, pg_temp.id(v.actor), v.role
  FROM r, (VALUES ('received', 'iva', 'institution_admin'), ('resolved', 'boris', 'network_engineer')) v(status, actor, role);

SELECT is(pg_temp.logged('iva', a.action), '1', 'the log shows the administrator''s ' || a.action)
  FROM unnest(ARRAY['thesis_stage_changed', 'thesis_form_changed', 'problem_report_status_changed', 'course_group_created',
                    'course_group_teacher_assigned', 'mentor_substitution_ended', 'course_setting_changed']) a(action);

-- 6. Whose log.
SELECT is(pg_temp.logged('lea', a.action), '0', 'another institution does not see ' || a.action)
  FROM unnest(ARRAY['thesis_stage_changed', 'thesis_form_changed', 'problem_report_status_changed', 'course_group_created',
                    'course_group_teacher_assigned', 'mentor_substitution_ended', 'course_setting_changed',
                    'institution_setting_changed']) a(action);
SELECT is(pg_temp.logged(a.name, 'course_group_created'), 'ZD403: forbidden', a.name || ' does not read the log')
  FROM unnest(ARRAY['vesna', 'marko', 'ana']) a(name);

-- 7. Append-only, also for the owner.
SELECT throws_ok($$ UPDATE audit.shared_admin_action SET action = 'course_group_created' $$, NULL, NULL, 'a row is never changed');
SELECT throws_ok($$ DELETE FROM audit.shared_admin_action $$, NULL, NULL, 'nor deleted');
SELECT throws_ok($$ TRUNCATE audit.shared_admin_action $$, NULL, NULL, 'nor truncated');

-- 8. Without the row there is no action.
INSERT INTO made VALUES ('sub3', pg_temp.substitution());
SELECT isnt(pg_temp.ask('iva', format('SELECT status FROM app.decide_mentor_substitution(%L, true)',
  (SELECT id FROM made WHERE name = 'sub3'))), NULL, 'a third is approved');
CREATE FUNCTION pg_temp.refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'no row' USING ERRCODE = 'ZD503'; END $$;
GRANT EXECUTE ON FUNCTION pg_temp.refuse_row() TO PUBLIC;
CREATE TRIGGER s9d_refuse BEFORE INSERT ON audit.shared_admin_action FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_row();
SELECT is(pg_temp.ask('iva', $$ SELECT institution.create_seminar_group({k1}, 'S9d bez traga')::text $$), 'ZD503: no row',
  'a group without its row fails');
SELECT is((SELECT count(*) FROM institution.seminar_group WHERE name = 'S9d bez traga'), 0::bigint, 'and is not created');
SELECT is(pg_temp.ask('iva', format('SELECT ''done'' FROM (SELECT institution.assign_group_teacher(%L, {vesna})) x',
  (SELECT id FROM made WHERE name = 'vesna'))), 'done',
  'an assignment already in force changes nothing and needs no row');
SELECT is(pg_temp.ask('iva', $$ SELECT settings.set_value('course', {k1}, 's9d.size', '20')::text $$), 'ZD503: no row',
  'a course setting without its row fails');
SELECT is((SELECT v.value::text FROM settings.value v WHERE v.level = 'course' AND v.key = 's9d.size'), '18', 'and stays as it was');
SELECT is(pg_temp.ask('iva', format('SELECT status FROM app.end_mentor_substitution(%L)',
  (SELECT id FROM made WHERE name = 'sub3'))), 'ZD503: no row', 'an end of a substitution without its row fails');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'S9d nastavnica 2')::text $$), '^[0-9a-f-]{36}$',
  'the teacher''s own work does not depend on the trail');

-- 9. The guard: every function the server may call that names the administrator (itself or through a function it
--    calls) and writes is classified here. A new one fails this test until its author decides: 'recorded' is a shared
--    route whose action the administrators' log holds (server/http/admin-trail.ts, SHARED_ADMIN_RECORDED), 'admin' is
--    an administrator's own route (ADMIN_TRAIL_ACTIONS there), 'operator' an operator's (OPERATOR_RECORDED), 'not_admin'
--    refuses the administrator or gives that role nothing the caller does not have anyway, 'no_route' has no caller in
--    the server: whoever adds the route moves it. This looks at the text of a function, so it is a net, not a proof.
CREATE TEMP TABLE classified ON COMMIT DROP AS
SELECT c.kind, regexp_split_to_table(btrim(c.names, E' \n'), '\s+') AS name FROM (VALUES
  ('recorded', '
    app.end_mentor_substitution app.network_tool_begin app.network_tool_finish app.set_work_thesis_form_state
    app.set_work_thesis_stage identity.set_problem_report_status institution.assign_group_teacher
    institution.create_seminar_group settings.set_value'),
  ('operator', '
    app.operator_action_record app.operator_appoint_first_admin app.operator_aps_code_issue
    app.operator_infrastructure_grant app.put_institution_branding app.set_app_state'),
  -- my_journal_key initializes only the caller's own account, with no administrator privilege.
  -- The put_work_grade functions name the administrator only through the caller's own second factor (OC-85), which
  -- can refuse a grade and never allows one; the administrator without a relation to the work is refused as before.
  ('not_admin', '
    collaboration.put_work_grade_for_rubric collaboration.put_work_grade_for_submission
    collaboration.put_work_grade_with_key
    app.approve_mentorship_request_with_work app.consume_my_data_export app.decide_work_thesis_topic
    app.input_rhythm_course_switch app.input_rhythm_record app.input_rhythm_record_with_key
    app.input_rhythm_switch app.input_rhythm_switch_clear app.my_journal_key
    app.open_mentorship app.request_student_data_export app.save_repository_details app.set_work_mentor_consent
    app.set_work_thesis_topic
    identity.submit_course_problem_report identity.submit_problem_report institution.create_course
    institution.post_course_announcement institution.post_course_announcement_with_key
    institution.replace_teaching_group_members institution.save_work_profile institution.start_conversation
    institution.start_conversation_with_key institution.submit_lekta_faculty_request
    institution.submit_lekta_faculty_request_with_key institution.teacher_open_course'),
  ('no_route', '
    institution.admin_set_retention_rule institution.admin_clear_retention_rule
    institution.end_group_assignment'),
  ('admin', '
    app.ai_level_create app.ai_level_rename app.ai_level_retire app.approve_work_deletion
    app.reject_work_deletion institution.hand_over_course
    institution.admin_publish_faculty_ai_record institution.admin_check_faculty_ai_record
    app.approve_student_data_export app.decide_mentor_substitution app.escalate_problem_report
    app.institution_report_activity app.institution_report_mentor_workload app.institution_report_totals
    app.offboard_person app.origin_threshold_clear app.origin_threshold_put app.publish_institution_config
    app.place_legal_hold_with_key app.record_withheld_item app.publish_milestone_template app.publish_thesis_form app.publish_thesis_form_with_key
    app.publish_work_template app.publish_styled_work_template app.set_role_expiry app.confirm_study_status
    app.set_student_unit_study
    app.set_thesis_setting app.set_work_thesis_committee app.teacher_second_factor_put
    app.transfer_mentorships identity.appoint_network_engineer identity.revoke_network_engineer
    institution.add_faculty_exam_term institution.add_faculty_exam_term_v2 institution.admin_appoint_admin
    institution.admin_carry_course_unit institution.admin_create_course institution.admin_resolve_teacher_course
    institution.admin_set_course_unit institution.admin_switch_rhythm_unit
    institution.admin_year_opening_preview institution.clear_course_rollout
    institution.confirm_faculty_exam_term_proposal institution.confirm_roster_import
    institution.confirm_teacher_import institution.confirm_teacher_role
    institution.load_faculty_exam_term_proposals institution.post_institution_announcement
    institution.post_institution_announcement_with_key institution.preview_roster_import
    institution.record_institution_announcement_emails
    institution.preview_teacher_import institution.publish_faculty_rule_version
    institution.reject_faculty_exam_term_proposal institution.revoke_teacher_role
    institution.set_course_rollout institution.set_lekta_editor_repair institution.withdraw_faculty_exam_term')) c(kind, names);
CREATE TEMP TABLE reachable ON COMMIT DROP AS
WITH RECURSIVE f AS (
  SELECT p.oid, n.oid AS nsp, n.nspname || '.' || p.proname AS name, p.prosrc, p.provolatile
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('app', 'institution', 'identity', 'settings', 'evidence', 'audit', 'projection', 'collaboration', 'auth')
     AND p.prorettype <> 'pg_catalog.trigger'::pg_catalog.regtype),
adm AS (
  SELECT f.name FROM f WHERE f.prosrc ~* '(admin|faculty)'
  UNION
  SELECT f.name FROM adm JOIN f ON strpos(f.prosrc, adm.name || '(') > 0)
SELECT DISTINCT f.name FROM f
 WHERE f.name IN (SELECT adm.name FROM adm) AND f.provolatile = 'v'
   AND has_function_privilege('ductus_app', f.oid, 'EXECUTE') AND has_schema_privilege('ductus_app', f.nsp, 'USAGE')
   AND f.prosrc ~* '(insert into|update |delete from|perform )';
SELECT is(ARRAY(SELECT r.name FROM reachable r EXCEPT SELECT c.name FROM classified c ORDER BY 1), ARRAY[]::text[],
  'every function that may let an administrator write is classified');
SELECT is(ARRAY(SELECT c.name FROM classified c EXCEPT SELECT r.name FROM reachable r ORDER BY 1), ARRAY[]::text[],
  'and the list names none that is gone');
SELECT is((SELECT count(*) - count(DISTINCT c.name) FROM classified c), 0::bigint, 'none twice');

SELECT * FROM finish();
ROLLBACK;
