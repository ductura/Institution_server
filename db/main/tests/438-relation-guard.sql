-- ARH-S8d: every function the application role can execute, and that takes or
-- returns data about a work, a student on an assignment or a team, asks for the
-- caller's relation to the work (Constitution C-23). It either reaches one of the
-- three shared roots of the relation:
--   institution.user_course_work   the course teacher and the work
--   institution.user_group_work    the group teacher and the work
--   institution.work_teachers      the teachers of a work
-- (through actor_course_work, audit.reader_role, collaboration.actor_role and
-- alike), or it is on the list of exceptions in section 3 with its reason.
--
-- A new function is found by itself: it asks for the relation or gets a reason
-- here. Section 4 calls all of them as each person of one invented setting and
-- compares the answer about a work with the answer about Tena, who sits in the
-- same group and in a team of the same shape but has no work: whoever has no
-- relation to a work learns no more about it than that. Each function is called
-- without its optional arguments and with those that say whose work it is. A call
-- that is refused before it reaches the relation, for its invented arguments,
-- shows nothing in the matrix; for those functions section 3 is the guard. All
-- names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

-- 1. The people and the works.
CREATE TEMP TABLE newcomer AS
SELECT * FROM (VALUES ('karlo', 1, 'k'), ('lena', 2, 'l'), ('tena', 3, 'p'), ('gita', 4, 'g'), ('filip', 5, 'f'),
                      ('zlata', 6, 'z'), ('goran', 7, 'o'), ('hana', 8, 'h'), ('olga', 9, 'q')) AS n (name, n, letter);
INSERT INTO person (name, id, institution_id, faculty)
SELECT name, ('00000000-0000-4000-8000-0000000004' || lpad(n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'fak-a' FROM newcomer;
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example' FROM person p JOIN newcomer USING (name);
INSERT INTO tok SELECT name, repeat(letter, 43) FROM newcomer;
INSERT INTO ref SELECT p.name, p.id::text FROM person p JOIN newcomer USING (name);
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN newcomer USING (name) JOIN tok t USING (name);
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('olga'), pg_temp.id('fak_a'));
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher', pg_temp.id('iva'), now()
  FROM (VALUES ('gita'), ('filip'), ('zlata')) AS t (who);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(m.who), m.role
  FROM (VALUES ('filip', 'teacher'), ('karlo', 'student'), ('lena', 'student'), ('boris', 'student'), ('tena', 'student'),
               ('goran', 'student'), ('hana', 'student')) AS m (who, role);
-- Gita teaches the group Dora and Tena are in, from before the works.
INSERT INTO ref VALUES ('group', gen_random_uuid()::text);
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa 1', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('gita'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
SELECT pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(m.who), pg_temp.id('vesna')
  FROM (VALUES ('dora'), ('tena')) AS m (who);

INSERT INTO ref
SELECT 'doc_' || d.who, '00000000-0000-4000-8000-0000000d0e0' || d.n
  FROM (VALUES ('ana', 1), ('dora', 2), ('karlo', 3), ('goran', 4), ('thesis', 5)) AS d (who, n);
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
-- A work started now, on Z1 unless the assignment is named.
CREATE FUNCTION pg_temp.add_work(p_owner text, p_assignment text DEFAULT 'z1', p_doc text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_id text := pg_temp.val('doc_' || coalesce(p_doc, p_owner));
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id('fak_a'), pg_temp.id(p_assignment), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 'project-' || v_id, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 0, pg_temp.id(p_owner), pg_temp.text_hash());
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.team_event(p_team text, p_who text, p_action text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(p_team), pg_temp.id(p_who), p_action, pg_temp.id('vesna'), 'teacher')
$$;
CREATE FUNCTION pg_temp.add_team(p_members text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_name text := 'team_' || p_members[1];
BEGIN
  INSERT INTO ref VALUES (v_name, gen_random_uuid()::text);
  INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
  VALUES (pg_temp.id(v_name), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
  PERFORM pg_temp.team_event(v_name, m, 'join') FROM unnest(p_members) m;
END $$;
-- The team's shared document, held by the member the team is named after.
CREATE FUNCTION pg_temp.share(p_holder text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
  VALUES (pg_temp.val('doc_' || p_holder), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team_' || p_holder), pg_temp.id(p_holder));
  RESET ROLE;
END $$;
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
SELECT pg_temp.add_team(ARRAY['ana', 'lena']);
SELECT pg_temp.add_team(ARRAY['dora', 'boris']);
SELECT pg_temp.add_team(ARRAY['goran', 'hana']);
SELECT pg_temp.add_team(ARRAY['tena']);
SELECT pg_temp.add_work(w.who) FROM (VALUES ('dora'), ('karlo'), ('goran')) AS w (who);
SELECT pg_temp.share(w.who) FROM (VALUES ('dora'), ('goran')) AS w (who);
SELECT pg_temp.add_work('ana', 'zm1', 'thesis');

-- Lena and Goran leave their teams and Filip the course; Karlo and Lena stop
-- being students. With Nina they teach K1 from now on; Ana starts after that.
SELECT pg_temp.team_event('team_ana', 'lena', 'leave'), pg_temp.team_event('team_goran', 'goran', 'leave');
SELECT pg_temp.tick();
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id IN (pg_temp.id('karlo'), pg_temp.id('lena'), pg_temp.id('filip'));
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher', pg_temp.id('iva'), now() FROM (VALUES ('karlo'), ('lena')) AS t (who);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(t.who), 'teacher' FROM (VALUES ('nina'), ('karlo'), ('lena')) AS t (who);
SELECT pg_temp.tick();
SELECT pg_temp.add_work('ana');
SELECT pg_temp.share('ana');
-- What the students, and Hana as a member of the team without a work of her own,
-- wrote beside the works.
INSERT INTO evidence.submission_note (institution_id, assignment_id, student_id, text)
SELECT pg_temp.id('fak_a'), pg_temp.id(w.a), pg_temp.id(w.who), 'note'
  FROM (VALUES ('dora', 'z1'), ('ana', 'z1'), ('goran', 'z1'), ('hana', 'z1'), ('ana', 'zm1')) AS w (who, a);
INSERT INTO evidence.event_dispute (institution_id, assignment_id, student_id, kind, event_id, text)
SELECT pg_temp.id('fak_a'), pg_temp.id(w.a), pg_temp.id(w.who), 'dispute', 'pastes/0', 'dispute'
  FROM (VALUES ('dora', 'z1'), ('ana', 'z1'), ('goran', 'z1'), ('hana', 'z1'), ('ana', 'zm1')) AS w (who, a);
-- Zlata stands in for Marko, the mentor of Ana's thesis.
SELECT is(pg_temp.ask('marko', $$ SELECT status FROM app.propose_mentor_substitute({ms1}, {zlata}, now(), now() + interval '30 days') $$),
          'pending', 'Marko proposes Zlata as a substitute');
SELECT is(pg_temp.ask('iva', $$ SELECT status FROM app.decide_mentor_substitution((SELECT id FROM app.mentor_substitutions() LIMIT 1), true) $$),
          'active', 'and the administrator approves it');
SELECT pg_temp.tick();

-- 2. Every function of the application role and what its body reaches.
CREATE TEMP TABLE own_fn AS
SELECT p.oid, n.nspname || '.' || p.proname AS name, pg_get_function_identity_arguments(p.oid) || ' ' || pg_get_function_result(p.oid) AS signature,
       regexp_replace(regexp_replace(coalesce(p.prosrc, '') || coalesce(pg_get_function_sqlbody(p.oid), ''), '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g') AS body,
       has_function_privilege('ductus_app', p.oid, 'EXECUTE') AND has_schema_privilege('ductus_app', n.oid, 'USAGE') AS app
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_temp%'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');
CREATE TEMP TABLE reached AS
WITH RECURSIVE call AS (
  SELECT DISTINCT f.oid AS caller, t.oid AS callee
    FROM own_fn f CROSS JOIN LATERAL regexp_matches(f.body, '\m([a-z_]+\.[a-z_0-9]+)\s*\(', 'g') m JOIN own_fn t ON t.name = m[1]
), r (oid, callee) AS (SELECT oid, oid FROM own_fn UNION SELECT r.oid, c.callee FROM r JOIN call c ON c.caller = r.callee)
SELECT * FROM r;
CREATE TEMP TABLE work_table AS
SELECT DISTINCT n.nspname || '.' || c.relname AS name
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('evidence', 'institution', 'collaboration', 'declaration', 'assistant', 'audit')
   AND a.attname IN ('student_id', 'document_id', 'submission_id', 'team_id', 'owner_id', 'project_id', 'interview_id', 'review_id',
                     'round_id', 'thread_id', 'principal_id', 'holder_id');
CREATE TEMP TABLE subject AS
WITH touching AS (
  SELECT DISTINCT f.oid FROM own_fn f CROSS JOIN LATERAL regexp_matches(f.body, '\m([a-z_]+\.[a-z_0-9]+)', 'g') m JOIN work_table t ON t.name = m[1]
), asking AS (
  SELECT oid FROM own_fn WHERE name IN ('institution.user_course_work', 'institution.user_group_work', 'institution.work_teachers')
)
SELECT f.oid, f.name, f.signature, EXISTS (SELECT 1 FROM reached r JOIN asking a ON a.oid = r.callee WHERE r.oid = f.oid) AS asks
  FROM own_fn f
 WHERE f.app AND (f.signature ~ '(student|document|team|work|submission|owner|thread|review|interview|project)'
                  OR EXISTS (SELECT 1 FROM reached r JOIN touching t ON t.oid = r.callee WHERE r.oid = f.oid));

-- 3. A function asks for the relation or has a reason not to. "name*2" is a name
-- with two overloads, so a new overload needs a look of its own.
CREATE TEMP TABLE exception AS
SELECT x.reason, e[1] AS name, coalesce(e[2]::int, 1) AS overloads FROM (VALUES
  ('only the caller''s own recorded request or a team confirmation at the click with current membership through app.shared_document_team_of (355)',
    $$ app.recorded_submission_for_receipt $$),
  ('the caller''s own work, requests, notes or notices', $$
    app.my_assistant_available app.my_assistant_requests app.my_lekta_profile app.my_practice_feedback_available app.my_session_actor
    app.student_assignment_analytics
    app.my_submission_reconstruction app.my_team_submission_confirmations app.my_team_submission_members app.my_work_deletion_requests app.work_submitted
    app.work_document_in_assignment app.read_my_access_log app.open_student_work app.student_workspace app.student_effective_due_at
    app.student_late_exception_until app.student_withdrawal_terms app.request_work_deletion app.read_assignment_rubric_student
    app.read_assignment_title_page app.trash_draft app.trashed_drafts app.restore_draft
    app.evidence_visible_keys app.evidence_commit_context app.record_refused_transition app.commit_evidence_segment*5 app.read_own_reconstruction_checkpoint
    app.request_submission*2 app.record_submission app.record_requested_submission app.withdraw_submission app.prepare_submission_receipt app.attach_receipt_signature
    app.attach_submission_receipt app.attach_withdrawal_receipt app.read_submission_receipt app.read_submission_record
    app.read_submission_word_source app.read_own_reuse_sources app.addin_link_create app.addin_link_current app.addin_link_revoke app.addin_records app.addin_record_read
    app.qual_codes app.qual_export_segments app.qual_material app.qual_materials app.qual_segments app.move_qual_code app.update_qual_code
    app.create_qual_code app.create_qual_material app.create_qual_segment app.delete_qual_code app.delete_qual_material app.delete_qual_segment
    app.set_qual_code_parent
    app.lti_launch_claim app.lti_score_outcome
    assistant.begin_request assistant.begin_tool_step assistant.mark_sent assistant.mark_outcome_unknown assistant.complete_request
    assistant.fail_request assistant.finish_tool_step assistant.finish_interview_suggestion assistant.read_conversation
    collaboration.get_self_note_key collaboration.put_self_note_key collaboration.delete_self_note_key
    collaboration.delete_self_note_key_checked collaboration.list_group_guides_student collaboration.mark_group_guide_step
    declaration.list_conversations declaration.read_statement declaration.save_statement declaration.save_statement_answer
    declaration.save_statement_explained declaration.save_statement_reflected declaration.submission_gate
    declaration.submission_gate_for_form declaration.upload_attachment identity.submit_course_problem_report identity.submit_problem_report
    identity.submit_problem_report_with_key identity.submit_support_problem_report_with_key
    institution.acknowledge_notice institution.has_acknowledged_current institution.mark_notice_read
    institution.list_notifications*2 institution.list_mentor_change_notifications institution.list_mentor_substitute_notifications
    institution.list_mentorship_notifications institution.list_retention_warning_notifications institution.list_rubric_change_notifications
    institution.request_deadline_change institution.request_deadline_extension*2 institution.withdraw_deadline_request
    institution.withdraw_deadline_extension_request institution.set_student_task_plan institution.student_task_plan institution.student_task_plan_basis
    institution.student_archive institution.student_assignment_differs_from_faculty_rule institution.student_assignment_progress
    institution.student_assignments institution.student_deadline_extension_requests institution.student_deadline_extension_requests_v2
    institution.student_deadline_history institution.student_deadline_requests institution.student_faculty_exam_terms_v2
    institution.student_faculty_rule_versions institution.student_late_submission_exceptions institution.student_mentored_assignments
    institution.student_nearest_faculty_exam_term institution.student_profile_tools institution.student_writing_pace$$),
  ('the caller''s own team', $$ app.student_team app.team_action app.team_document_record_change app.team_document_not_started
    app.my_team_work_state app.my_workspace_works app.my_hidden_submission_records $$),
  ('the caller''s own part in a peer review', $$
    app.add_peer_review app.add_peer_review_v2 app.peer_review_task_info app.peer_review_tasks app.peer_review_tasks_v2 app.peer_review_work
    app.peer_reviews_received app.peer_reviews_received_v2 app.peer_review_usefulness_received app.rate_peer_review_usefulness
    app.respond_peer_review app.peer_review_calibration_samples app.rate_peer_review_calibration $$),
  ('a one-time or public token instead of a session', $$
    app.addin_pair app.addin_record_add app.addin_record_add_with_key app.consume_my_data_export app.consume_student_data_export institution.calendar_feed_events
    app.public_receipt_verification app.public_receipt_verification_by_code $$),
  ('settings, form or rubric of an assignment or course, no student named', $$
    app.assignment_institution_config app.assignment_rubric_stats app.assignment_team_document_mode app.assignment_team_setting
    app.assignment_similarity_settings app.set_assignment_similarity_settings app.course_analytics_switch
    app.set_assignment_team_setting*2 app.get_assignment_code_tests app.set_assignment_code_tests app.list_assignment_rubric_changes
    app.read_assignment_rubric_teacher app.publish_assignment_rubric app.publish_scaled_assignment_rubric
    app.set_assignment_rubric_language app.save_assignment_rubric_variant app.confirm_assignment_rubric_variant
    app.read_assignment_rubric_variants app.read_assignment_rubric_scale app.read_assignment_milestones app.replace_assignment_milestones
    app.input_rhythm_switch app.input_rhythm_switch_clear app.input_rhythm_switch_read app.lti_deep_link_target app.lti_link_resource
    app.peer_review_round app.peer_review_round_v2 app.set_peer_review_round app.set_peer_review_round_v2 app.allocate_peer_review
    app.add_peer_review_calibration_sample app.add_peer_review_calibration_sample_with_key app.require_declaration_for_form app.teacher_assignment_late_submission
    app.publish_thesis_form app.publish_thesis_form_with_key app.read_thesis_forms assistant.read_assignment_tools assistant.set_assignment_tools
    collaboration.list_group_guides_teacher collaboration.publish_group_guide collaboration.publish_group_guide_with_key
    collaboration.withdraw_group_guide
    institution.assignment_grade_state institution.create_assignment*6 institution.create_assignment_with_groups*2
    institution.publish_assignment_version*2 institution.publish_faculty_rule_version institution.declaration_question_setting
    institution.declaration_required_setting institution.profile_tools_setting institution.submission_withdrawal_setting
    institution.set_assignment_work_language institution.set_declaration_question institution.set_declaration_required
    institution.set_late_submission_allowed institution.set_assignment_late_rule app.teacher_assignment_late_rule institution.set_assignment_source_rule app.teacher_assignment_source_rule institution.set_profile_tools institution.set_submission_withdrawal
    institution.request_merlin_package $$),
  ('the roster, groups and teams of a course, no work', $$
    app.action_log_scope app.lti_members_target app.teacher_course_students app.teacher_create_team app.teacher_create_team_with_key
    institution.allow_student_return
    institution.remove_student institution.assign_group_student institution.assign_group_teacher institution.course_groups
    institution.replace_teaching_group_members institution.list_teacher_courses $$),
  ('the relation of the mentor or the substitute, asked for in the function', $$
    app.add_practice_entry app.add_practice_entry_with_key app.practice_entries app.practice_placements app.practice_signoffs app.sign_practice_entries
    app.open_practice_placement app.open_practice_placement_with_key app.open_mentorship app.propose_mentor_substitute app.end_mentor_substitution app.mentor_substitutions
    app.approve_mentorship_request_once app.approve_mentorship_request_with_work app.teacher_mentorship_requests
    institution.approve_mentorship_request institution.decline_mentorship_request institution.create_mentor_note
    institution.create_mentor_note_with_key $$),
  ('the caller''s own mentorship, as its student', $$
    app.student_mentored_workspace app.student_mentorships app.student_mentorship_requests app.student_mentorship_decline_reason
    institution.request_mentorship institution.withdraw_mentorship_request institution.read_mentor_working_style $$),
  ('the caller''s own relation, asked for by others', $$
    institution.actor_assignment_ids institution.actor_assignment_role institution.actor_mentorship_role
    institution.actor_substitute_mentorship_ids institution.actor_reads_faculty_rules_as_student $$),
  ('the teacher''s own snippets', $$
    institution.feedback_snippets institution.create_feedback_snippet institution.update_feedback_snippet institution.delete_feedback_snippet $$),
  ('the administrator''s duty for the institution, no text of a work', $$
    app.approve_work_deletion app.reject_work_deletion app.pending_work_deletions app.place_legal_hold app.place_legal_hold_with_key app.retention_candidates
    app.decide_mentor_substitution app.mentorship_transfer_preview app.transfer_mentorships app.institution_work_access
    app.work_without_role
    app.institution_live_session_counts app.institution_live_sessions app.institution_mentor_workload app.institution_report_activity
    app.institution_report_mentor_workload app.institution_report_totals app.read_thesis_overview app.read_thesis_report
    app.read_thesis_report_filtered app.read_work_template app.publish_work_template
    app.read_styled_work_template app.publish_styled_work_template app.request_student_data_export
    app.student_data_exports institution.institution_courses institution.institution_overview institution.teacher_roles
    settings.read_institution_values institution.admin_set_course_unit
    institution.admin_course_units institution.admin_retention_rules
    institution.admin_set_retention_rule institution.admin_clear_retention_rule $$),
  ('asks for the role of the institution''s administrator (328 refuses everyone else); its rows say who changed a thesis stage or
    form and when, never the work, the student or the new value', $$ app.admin_action_log $$),
  ('asks institution.actor_assignment_role for the caller as the student of the assignment; returns only the name of a citation style, never a work or a person',
   $$ app.my_citation_style $$),
  ('asks institution.work_relation for the caller as the student of the assignment, and for the present membership of the team whose
    document it is (506 refuses everyone else)', $$ app.team_document_changes_since $$),
  ('the operator''s counts and settings, no person named', $$
    app.institution_exit_sources app.institution_usage app.institution_usage_active app.institution_usage_flows
    app.operator_create_institution app.operator_institution_exit_rows app.operator_institutions app.operator_live_session_counts
    app.operator_live_sessions app.pilot_metrics assistant.publish_cost_config $$),
  ('answers one label with the id of its work, only to a teacher of the assignment (anonymous_grading_relation), and that is wider than a
    teacher of the work: it reads nothing of the work, so whoever calls it asks for the relation to the work after it', $$
    collaboration.anonymous_work_of_label $$),
  ('turns the id a route was called with into the id it works on, before the route asks for the relation to that work or student: it
    answers a stranger with the id they sent or with an id nobody has, and never says whether the work exists', $$
    collaboration.resolve_work_ref collaboration.resolve_student_ref collaboration.resolve_submission_ref $$),
  ('turns ids the caller has already read into the ids it may show, and adds no work and no student to them; the labels of an
    anonymous assignment need the teaching relation to it (anonymous_grading_relation), and without it no row comes back', $$
    collaboration.anonymous_grading_shown_ids collaboration.anonymous_work_shown_ids collaboration.shown_work_refs
    collaboration.shown_student_refs collaboration.shown_submission_refs $$)
) AS x (reason, names) CROSS JOIN LATERAL regexp_matches(x.names, '([a-z_]+\.[a-z_0-9]+)(?:\*(\d+))?', 'g') e;

SELECT is((SELECT count(*)::int FROM own_fn WHERE name IN ('institution.user_course_work', 'institution.user_group_work', 'institution.work_teachers')),
          3, 'the three shared roots of the relation exist');
SELECT cmp_ok((SELECT count(*)::int FROM subject WHERE asks), '>=', 370, 'the functions that ask for the relation are found');
SELECT is((SELECT string_agg(DISTINCT s.name, ' ' ORDER BY s.name) FROM subject s
            WHERE NOT s.asks AND NOT EXISTS (SELECT 1 FROM exception e WHERE e.name = s.name)),
          NULL, 'every function about a work, a student or a team asks for the relation or is an exception with a reason');
SELECT is((SELECT string_agg(e.name || ' ' || e.overloads || ' listed, ' || n.found || ' found', '; ' ORDER BY e.name)
             FROM exception e CROSS JOIN LATERAL (SELECT count(*) AS found FROM subject s WHERE s.name = e.name AND NOT s.asks) n
            WHERE n.found <> e.overloads),
          NULL, 'every exception is still needed, with as many overloads as were looked at');
SELECT is((SELECT count(*) FROM exception), (SELECT count(DISTINCT name) FROM exception), 'and is listed once');

-- Only assignment settings, never a work or a student. Both calls must check
-- the course teacher directly, including before a reset that returns no rows.
-- 534-assignment-similarity-settings.sql exercises the callers and the work reader.
SELECT is((SELECT count(DISTINCT f.name)::int FROM own_fn f
            WHERE f.app AND f.name IN ('app.assignment_similarity_settings', 'app.set_assignment_similarity_settings')
              AND f.body ~ '\minstitution\.require_course_assignment_teacher\s*\(\s*p_assignment_id\s*\)'),
          2, 'both similarity settings functions check the teaching relation to the assignment');

-- 4. The matrix: every person calls every function for every work, and for Tena.
CREATE TEMP TABLE target (name text PRIMARY KEY, student text, assignment text, doc text, team text);
INSERT INTO target VALUES ('dora', 'dora', 'z1', 'doc_dora', 'team_dora'), ('ana', 'ana', 'z1', 'doc_ana', 'team_ana'),
  ('goran', 'goran', 'z1', 'doc_goran', 'team_goran'),
  -- The same shared document, asked for through a member who does not hold it.
  ('hana', 'hana', 'z1', 'doc_goran', 'team_goran'),
  ('thesis', 'ana', 'zm1', 'doc_thesis', 'team_none'),
  ('none', 'tena', 'z1', 'doc_none', 'team_tena'), ('none_thesis', 'tena', 'zm1', 'doc_none', 'team_none');
INSERT INTO ref VALUES ('doc_none', '00000000-0000-4000-8000-0000000d0e09'), ('team_none', '00000000-0000-4000-8000-0000000d0e08');
CREATE FUNCTION pg_temp.arg(p_name text, p_type oid, t target) RETURNS text LANGUAGE sql AS $$
  SELECT CASE
    WHEN p_name IN ('p_assignment_id', 'p_assignment') THEN quote_literal(pg_temp.id(t.assignment)) || '::uuid'
    WHEN p_name = 'p_course_id' THEN quote_literal(pg_temp.id('k1')) || '::uuid'
    WHEN p_name IN ('p_student_id', 'p_user_id', 'p_principal_id', 'p_owner_id', 'p_holder_id') THEN quote_literal(pg_temp.id(t.student)) || '::uuid'
    WHEN p_name = 'p_student_ids' THEN format('ARRAY[%L]::uuid[]', pg_temp.id(t.student))
    WHEN p_name IN ('p_document_id', 'p_document', 'p_doc') THEN format('%L::%s', pg_temp.val(t.doc), p_type::regtype)
    WHEN p_name = 'p_team_id' THEN quote_literal(pg_temp.val(t.team)) || '::uuid'
    WHEN p_name IN ('p_revision', 'p_expected_seq', 'p_from_revision', 'p_requested_revision', 'p_expected_revision') THEN '0'
    WHEN p_name LIKE '%hash%' AND p_type = 'text'::regtype THEN quote_literal(pg_temp.text_hash())
    WHEN p_type = 'text'::regtype THEN '''x'''
    WHEN p_type = 'uuid'::regtype THEN quote_literal(pg_temp.id('nobody')) || '::uuid'
    WHEN p_type = 'jsonb'::regtype THEN '''{}''::jsonb'
    WHEN p_type = 'boolean'::regtype THEN 'true'
    WHEN p_type IN ('integer'::regtype, 'bigint'::regtype, 'smallint'::regtype, 'numeric'::regtype) THEN '1::' || p_type::regtype
    WHEN p_type = 'timestamptz'::regtype THEN 'now() + interval ''1 day'''
    WHEN p_type = 'date'::regtype THEN 'current_date'
    WHEN p_type = 'bytea'::regtype THEN 'sha256(''x'')'
    ELSE 'NULL::' || p_type::regtype END
$$;
-- "whole" also names the optional arguments that say whose work it is.
CREATE FUNCTION pg_temp.call_of(p_oid oid, t target, p_whole boolean) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT string_agg(f::text, ''|'') FROM %I.%I(%s) f', n.nspname, p.proname,
                (SELECT string_agg(CASE WHEN i > p.pronargs - p.pronargdefaults THEN p.proargnames[i] || ' => ' ELSE '' END
                                   || pg_temp.arg(p.proargnames[i], p.proargtypes[i - 1], t), ', ' ORDER BY i)
                   FROM generate_series(1, p.pronargs) i
                  WHERE i <= p.pronargs - p.pronargdefaults
                     OR (p_whole AND p.proargnames[i] ~ '^p_(assignment|student|user|principal|owner|holder|document|doc|team|course)(_ids?)?$')))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.oid = p_oid
$$;
-- The answer to one call; whatever it wrote is undone.
CREATE FUNCTION pg_temp.try(p_actor text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_token text := (SELECT token FROM tok WHERE name = p_actor);
  v_answer text;
  v_done boolean := false;
BEGIN
  BEGIN
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_token, true);
    EXECUTE p_sql INTO v_answer;
    v_done := true;
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZX000';
  EXCEPTION WHEN OTHERS THEN
    IF NOT v_done THEN v_answer := '!' || SQLSTATE || ' ' || SQLERRM; END IF;
  END;
  RESET ROLE;
  RETURN v_answer;
END $$;
CREATE TEMP TABLE call AS
SELECT s.oid, s.name, t.name AS target, whole, pg_temp.call_of(s.oid, t, whole) AS sql
  FROM subject s CROSS JOIN target t CROSS JOIN (VALUES (false), (true)) AS w (whole);

-- "all" is a relation to the work: the answers differ from those about Tena. The
-- number is how many functions tell them apart at least.
CREATE TEMP TABLE expected AS
SELECT e.who, e.role, w.target, w.least FROM (VALUES
  ('vesna', 'teacher from the start',        80, 80, 80, 80, 0),
  ('nina',  'later teacher',                   0, 80,   0, 0, 0),
  ('gita',  'group teacher',                 80,   0,   0, 0, 0),
  ('filip', 'former teacher',                  0,   0,   0, 0, 0),
  ('karlo', 'former student, now teacher',     0, 80,   0, 0, 0),
  ('lena',  'former team member, now teacher', 0,   0,   0, 0, 0),
  ('marko', 'mentor',                          0,   0,   0, 0, 100),
  ('zlata', 'substitute',                      0,   0,   0, 0, 100),
  ('boris', 'team member',                    30,   0,   0, 0, 0),
  ('goran', 'holder who left',                 0,   0,   0, 0, 0),
  ('dora',  'student of the work',            60,   0,   0, 0, 0),
  ('petra', 'teacher at another institution',  0,   0,   0, 0, 0),
  ('olga',  'operator',                        0,   0,   0, 0, 0),
  ('iva',   'administrator',                   0,   0,   0, 0, 0)
) AS e (who, role, dora, ana, goran, hana, thesis)
CROSS JOIN LATERAL (VALUES ('dora', e.dora), ('ana', e.ana), ('goran', e.goran), ('hana', e.hana), ('thesis', e.thesis)) AS w (target, least);
CREATE TEMP TABLE answer AS
SELECT p.who, c.sql, pg_temp.try(p.who, c.sql) AS r FROM (SELECT DISTINCT sql FROM call) c CROSS JOIN (SELECT DISTINCT who FROM expected) p;

-- What the caller may be told without a relation to the work, with the reason.
CREATE TEMP TABLE told AS
SELECT w.who, w.target, f.name, w.reason FROM (VALUES
  ('goran', 'goran', 'the former holder''s own accommodation and language',
   'app.my_session_actor
    institution.work_accommodation institution.work_accommodation_kinds institution.work_language'),
  ('goran', 'dora', 'the ids and sizes of the teams a student may join', 'app.student_team'),
  ('marko', 'ana', 'the mentor''s own substitutions name the mentorship', 'app.mentor_substitutions'),
  ('zlata', 'ana', 'the substitute''s own substitutions name the mentorship', 'app.mentor_substitutions'),
  -- Ductus#2084 §4.5-6, §7.7 and §9: the administrator of this institution
  -- reads the retention rule only. Here none of the works has a submission.
  ('iva', 'ana', 'retention of a work in the institution', 'app.read_work_retention'),
  ('iva', 'dora', 'retention of a work in the institution', 'app.read_work_retention'),
  ('iva', 'goran', 'retention of a work in the institution', 'app.read_work_retention'),
  ('iva', 'hana', 'retention of the same team work', 'app.read_work_retention'),
  ('iva', 'thesis', 'retention of a thesis in the institution', 'app.read_work_retention'),
  ('iva', 'thesis', 'the administrator keeps the topic, stage, committee and consent of a thesis',
   'app.read_work_mentor_consent app.read_work_thesis_committee app.read_work_thesis_stage app.read_work_thesis_topic
    app.set_work_thesis_committee app.set_work_thesis_form_state app.set_work_thesis_stage')
) AS w (who, target, reason, names) CROSS JOIN LATERAL regexp_split_to_table(w.names, '\s+') f (name);

-- Compare every column of every returned row, including nulls. A second row
-- or an extra field (identity, title, time or anything else) must fail.
SELECT is(pg_temp.try(o.who, format('SELECT jsonb_agg(r)::text FROM app.read_work_retention(%L) r', pg_temp.val(t.doc))),
          '[{"outcome":"not_submitted","kind":null,"years":null,"starts":null,"list_name":null,"list_mark":null}]'::jsonb::text,
          format('%s receives only the unsubmitted retention state for %s', o.who, o.target))
  FROM told o JOIN target t ON t.name = o.target
 WHERE o.name = 'app.read_work_retention' ORDER BY o.who, o.target;

-- An answer about a work with the ids of its student, document and team, and
-- those of Tena, written the same way.
CREATE FUNCTION pg_temp.plain(p_answer text, t target) RETURNS text LANGUAGE sql AS $$
  SELECT replace(replace(replace(p_answer, pg_temp.id(t.student)::text, 'S'), pg_temp.val(t.doc), 'D'), pg_temp.val(t.team), 'T')
$$;
-- A row that says no more than another: every field is the same or empty.
CREATE FUNCTION pg_temp.no_more(p_row text, p_control text) RETURNS boolean LANGUAGE sql AS $$
  SELECT p_row = p_control OR (cardinality(a) = cardinality(b)
         AND NOT EXISTS (SELECT 1 FROM unnest(a, b) AS f (x, y) WHERE f.x <> f.y AND f.x NOT IN ('', 'f')))
    FROM (SELECT string_to_array(btrim(p_row, '()'), ',') AS a, string_to_array(btrim(p_control, '()'), ',') AS b) s
$$;
-- True when an answer tells of the work something the answer about Tena does not
-- tell of her. A row that names the work is held against a row that names Tena.
CREATE FUNCTION pg_temp.tells(p_answer text, p_control text, t target, n target) RETURNS boolean LANGUAGE sql AS $$
  SELECT coalesce(p_answer !~ '^!ZD40[134] ' AND EXISTS (
    SELECT 1 FROM string_to_table(p_answer, '|') x (r)
     WHERE x.r <> 'f' AND NOT EXISTS (
       SELECT 1 FROM string_to_table(p_control, '|') y (r)
        WHERE (pg_temp.plain(x.r, t) = x.r OR pg_temp.plain(y.r, n) <> y.r)
          AND pg_temp.no_more(pg_temp.plain(pg_temp.plain(x.r, t), n), pg_temp.plain(pg_temp.plain(y.r, t), n)))), false)
$$;
CREATE TEMP TABLE told_apart AS
SELECT DISTINCT e.who, e.target, c.name, pg_temp.tells(a.r, b.r, t, n) AS tells
  FROM expected e
  JOIN target t ON t.name = e.target
  JOIN target n ON n.name = CASE e.target WHEN 'thesis' THEN 'none_thesis' ELSE 'none' END
  JOIN call c ON c.target = t.name
  JOIN call d ON d.oid = c.oid AND d.whole = c.whole AND d.target = n.name
  JOIN answer a ON a.who = e.who AND a.sql = c.sql
  JOIN answer b ON b.who = e.who AND b.sql = d.sql
 WHERE pg_temp.plain(a.r, t) IS DISTINCT FROM pg_temp.plain(b.r, n) OR pg_temp.plain(a.r, t) <> a.r;

SELECT is((SELECT string_agg(DISTINCT x.name, ' ' ORDER BY x.name) FROM told_apart x
            WHERE x.who = e.who AND x.target = e.target AND x.tells
              AND NOT EXISTS (SELECT 1 FROM told o WHERE o.who = x.who AND o.target = x.target AND x.name = o.name)),
          NULL, format('%s (%s) learns nothing about the work of %s', e.who, e.role, e.target))
  FROM expected e WHERE e.least = 0 ORDER BY e.who, e.target;
SELECT cmp_ok((SELECT count(DISTINCT x.name)::int FROM told_apart x WHERE x.who = e.who AND x.target = e.target AND x.tells), '>=', e.least,
              format('%s (%s) reaches the work of %s', e.who, e.role, e.target))
  FROM expected e WHERE e.least > 0 ORDER BY e.who, e.target;
SELECT is((SELECT string_agg(o.who || ' ' || o.name, ', ' ORDER BY o.who, o.name) FROM told o
            WHERE NOT EXISTS (SELECT 1 FROM told_apart x WHERE x.who = o.who AND x.target = o.target AND x.name = o.name AND x.tells)),
          NULL, 'everything the matrix lets through is still told');
SELECT * FROM finish();
ROLLBACK;
