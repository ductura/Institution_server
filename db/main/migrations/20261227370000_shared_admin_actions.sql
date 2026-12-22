-- ARH-S9d, second part (plan ARHITEKTURA-ULOGA, 21. 12. 2026.): what an administrator does through a
-- route shared with teachers and mentors joins the administrators' action log (app.admin_action_log).
--
-- Where a trail already tells the administrator's part apart (the thesis stages and forms, the problem
-- reports, the institution's settings), the log reads that trail and nothing is written twice. Where
-- nothing did (course groups, their teachers, the end of a substitution, a course's setting), the
-- function that does the action writes audit.shared_admin_action in the same transaction, and only when
-- the database finds the caller acting as the administrator and not as the teacher or the mentor.
--
-- Bodies: app.admin_action_log() as 20261224330000, institution.create_seminar_group as 20261119170000,
-- app.end_mentor_substitution as 20261223600000, settings.set_value as 20261226330000 and
-- institution.assign_group_teacher as 20261227300000 (ARH-S8b), with its refusal of an assistant whose
-- place ended and the second look at the caller under the group lock. The source list of an
-- institution's exit, app.institution_exit_sources() as 20261227203000, gains the new table: it is the
-- institution's own record.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA audit, app, institution, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Who, what and in which course; never a name, a value or the person the action concerned.
CREATE TABLE audit.shared_admin_action (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('course_group_created', 'course_group_teacher_assigned',
                                         'mentor_substitution_ended', 'course_setting_changed')),
  course_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((action = 'mentor_substitution_ended') = (course_id IS NULL)),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX shared_admin_action_institution_idx ON audit.shared_admin_action (institution_id, occurred_at);
CREATE INDEX shared_admin_action_actor_idx ON audit.shared_admin_action (actor_id, institution_id);

CREATE TRIGGER shared_admin_action_append_only BEFORE UPDATE OR DELETE ON audit.shared_admin_action
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER shared_admin_action_no_truncate BEFORE TRUNCATE ON audit.shared_admin_action
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.shared_admin_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.shared_admin_action FORCE ROW LEVEL SECURITY;
CREATE POLICY shared_admin_action_owner ON audit.shared_admin_action
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.shared_admin_action FROM PUBLIC, ductus_app;

-- 20261227203000 with one more line, audit.shared_admin_action.
CREATE OR REPLACE FUNCTION app.institution_exit_sources()
RETURNS TABLE (source text, data_class integer, redact text[])
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  VALUES
    ('app.institution_config', 10, '{}'::text[]),
    ('app.my_data_export', 20, '{token_hash}'::text[]),
    ('app.registry_clerk', 5, '{}'::text[]),
    ('app.student_data_export', 20, '{self_token_hash,token_hash}'::text[]),
    ('assistant.ai_transfer', 24, '{}'::text[]),
    ('assistant.assignment_tool_setting', 9, '{}'::text[]),
    ('assistant.budget_counter', 24, '{}'::text[]),
    ('assistant.conversation', 24, '{}'::text[]),
    ('assistant.cost_config_version', 10, '{}'::text[]),
    ('assistant.cost_ledger', 24, '{}'::text[]),
    ('assistant.interview_suggestion_request', 24, '{}'::text[]),
    ('assistant.message', 24, '{}'::text[]),
    ('assistant.request', 24, '{}'::text[]),
    ('assistant.tool_loop_reservation', 24, '{}'::text[]),
    ('assistant.tool_step', 24, '{}'::text[]),
    ('audit.access_log', 25, '{}'::text[]),
    ('audit.ai_level_event', 26, '{}'::text[]),
    ('audit.assessment_objection_event', 26, '{}'::text[]),
    ('audit.assistant_cost_config_event', 26, '{}'::text[]),
    ('audit.assistant_course_switch_event', 26, '{}'::text[]),
    ('audit.assistant_practice_feedback_event', 26, '{}'::text[]),
    ('audit.assistant_tool_setting_event', 26, '{}'::text[]),
    ('audit.course_handover', 26, '{}'::text[]),
    ('audit.course_member_event', 26, '{}'::text[]),
    ('audit.deadline_request_event', 26, '{}'::text[]),
    ('audit.declaration_question_event', 26, '{}'::text[]),
    ('audit.declaration_required_event', 26, '{}'::text[]),
    ('audit.enrollment_code_event', 26, '{}'::text[]),
    ('audit.faculty_rule_event', 26, '{}'::text[]),
    ('audit.infrastructure_permission_event', 26, '{}'::text[]),
    ('audit.input_rhythm_course_switch_event', 26, '{}'::text[]),
    ('audit.input_rhythm_switch_event', 26, '{}'::text[]),
    ('audit.institution_admin_event', 26, '{}'::text[]),
    ('audit.institution_config_event', 26, '{}'::text[]),
    ('audit.institution_onboarding_event', 26, '{}'::text[]),
    ('audit.institution_report_export', 26, '{}'::text[]),
    ('audit.institution_role_expiry_event', 26, '{}'::text[]),
    ('audit.isvu_grade_export_event', 26, '{}'::text[]),
    ('audit.late_submission_exception_event', 26, '{}'::text[]),
    ('audit.lti_score_event', 26, '{}'::text[]),
    ('audit.mentorship_event', 26, '{}'::text[]),
    ('audit.network_engineer_event', 26, '{}'::text[]),
    ('audit.notification_state_event', 26, '{}'::text[]),
    ('audit.origin_threshold_event', 26, '{}'::text[]),
    ('audit.profile_tools_event', 26, '{}'::text[]),
    ('audit.shared_admin_action', 26, '{}'::text[]),
    ('audit.source_proof_removal_event', 26, '{}'::text[]),
    ('audit.status_export_event', 26, '{}'::text[]),
    ('audit.teacher_course_event', 26, '{}'::text[]),
    ('audit.teacher_role_event', 26, '{}'::text[]),
    ('audit.work_interview_event', 26, '{}'::text[]),
    ('collaboration.anonymous_grading_event', 16, '{}'::text[]),
    ('collaboration.assessment_objection', 18, '{}'::text[]),
    ('collaboration.assessment_objection_answer', 18, '{}'::text[]),
    ('collaboration.assessment_publication', 16, '{}'::text[]),
    ('collaboration.comment', 18, '{}'::text[]),
    ('collaboration.comment_template', 18, '{}'::text[]),
    ('collaboration.comment_template_use', 18, '{}'::text[]),
    ('collaboration.comment_thread', 18, '{}'::text[]),
    ('collaboration.comment_thread_place', 18, '{}'::text[]),
    ('collaboration.consultation_addition', 18, '{}'::text[]),
    ('collaboration.consultation_confirmation', 18, '{}'::text[]),
    ('collaboration.consultation_record', 18, '{}'::text[]),
    ('collaboration.consultation_task', 18, '{}'::text[]),
    ('collaboration.consultation_task_detail', 18, '{}'::text[]),
    ('collaboration.consultation_task_mark', 18, '{}'::text[]),
    ('collaboration.consultation_teacher_confirmation', 18, '{}'::text[]),
    ('collaboration.direct_edit_setting', 10, '{}'::text[]),
    ('collaboration.direct_edit_setting_change', 26, '{}'::text[]),
    ('collaboration.exercise_rubric_publication', 9, '{}'::text[]),
    ('collaboration.group_guide', 18, '{}'::text[]),
    ('collaboration.group_guide_mark', 18, '{}'::text[]),
    ('collaboration.import_confirmation', 13, '{}'::text[]),
    ('collaboration.import_event', 13, '{}'::text[]),
    ('collaboration.import_file_facts_setting', 10, '{}'::text[]),
    ('collaboration.live_state', 15, '{write_token}'::text[]),
    ('collaboration.milestone_file_facts', 11, '{}'::text[]),
    ('collaboration.milestone_version', 13, '{}'::text[]),
    ('collaboration.milestone_version_cloud_source', 13, '{}'::text[]),
    ('collaboration.milestone_version_confirmation', 13, '{}'::text[]),
    ('collaboration.milestone_version_share', 5, '{}'::text[]),
    ('collaboration.reading_note', 18, '{}'::text[]),
    ('collaboration.revision_plan', 19, '{}'::text[]),
    ('collaboration.revision_plan_item', 19, '{}'::text[]),
    ('collaboration.revision_plan_mark', 19, '{}'::text[]),
    ('collaboration.revision_plan_review', 19, '{}'::text[]),
    ('collaboration.revision_plan_step', 19, '{}'::text[]),
    ('collaboration.revision_request', 19, '{}'::text[]),
    ('collaboration.revision_request_version', 19, '{}'::text[]),
    ('collaboration.revision_response', 19, '{}'::text[]),
    ('collaboration.revision_send', 19, '{}'::text[]),
    ('collaboration.studio_assessment', 18, '{}'::text[]),
    ('collaboration.studio_exchange', 18, '{}'::text[]),
    ('collaboration.studio_import', 13, '{}'::text[]),
    ('collaboration.studio_import_block', 13, '{}'::text[]),
    ('collaboration.suggestion', 18, '{}'::text[]),
    ('collaboration.suggestion_application', 18, '{}'::text[]),
    ('collaboration.teacher_defence_question', 18, '{}'::text[]),
    ('collaboration.teacher_edit', 18, '{}'::text[]),
    ('collaboration.teacher_note', 18, '{}'::text[]),
    ('collaboration.teacher_private_note', 18, '{}'::text[]),
    ('collaboration.teacher_reading_progress', 18, '{}'::text[]),
    ('collaboration.teacher_studio', 18, '{}'::text[]),
    ('collaboration.teacher_text_note', 18, '{}'::text[]),
    ('collaboration.teacher_version_reading_progress', 18, '{}'::text[]),
    ('collaboration.teacher_working_criterion', 18, '{}'::text[]),
    ('collaboration.two_mentor_event', 18, '{}'::text[]),
    ('collaboration.voice_comment', 18, '{}'::text[]),
    ('collaboration.work_agreement', 18, '{}'::text[]),
    ('collaboration.work_conclusion_draft', 16, '{}'::text[]),
    ('collaboration.work_conclusion_publication', 16, '{}'::text[]),
    ('collaboration.work_defence_event', 18, '{}'::text[]),
    ('collaboration.work_grade', 16, '{}'::text[]),
    ('collaboration.work_item_seen', 25, '{}'::text[]),
    ('collaboration.work_message', 18, '{}'::text[]),
    ('collaboration.work_plan', 11, '{}'::text[]),
    ('collaboration.work_plan_version', 11, '{}'::text[]),
    ('collaboration.work_prep_event', 18, '{}'::text[]),
    ('collaboration.work_review', 18, '{}'::text[]),
    ('collaboration.work_rubric_aid', 18, '{}'::text[]),
    ('collaboration.work_rubric_level', 18, '{}'::text[]),
    ('declaration.conversation_attachment', 17, '{}'::text[]),
    ('declaration.external_attachment', 17, '{}'::text[]),
    ('declaration.mandatory_attachment_setting', 10, '{}'::text[]),
    ('declaration.mismatch_explanation', 17, '{}'::text[]),
    ('declaration.question_answer', 17, '{}'::text[]),
    ('declaration.reflection', 17, '{}'::text[]),
    ('declaration.statement', 17, '{}'::text[]),
    ('evidence.assistant_match_attachment', 24, '{}'::text[]),
    ('evidence.assistant_match_explanation', 24, '{}'::text[]),
    ('evidence.assistant_match_finding', 24, '{}'::text[]),
    ('evidence.assistant_match_setting', 10, '{}'::text[]),
    ('evidence.document', 11, '{}'::text[]),
    ('evidence.document_checkpoint', 14, '{}'::text[]),
    ('evidence.document_revision', 13, '{}'::text[]),
    ('evidence.docx_v4_import_revision_link', 13, '{}'::text[]),
    ('evidence.draft_trash', 28, '{}'::text[]),
    ('evidence.erasure', 28, '{}'::text[]),
    ('evidence.event_dispute', 21, '{}'::text[]),
    ('evidence.event_explanation', 21, '{}'::text[]),
    ('evidence.fast_path_window', 25, '{}'::text[]),
    ('evidence.input_rhythm', 22, '{}'::text[]),
    ('evidence.input_rhythm_assignment_setting', 9, '{}'::text[]),
    ('evidence.input_rhythm_course_setting', 10, '{}'::text[]),
    ('evidence.input_rhythm_setting', 10, '{}'::text[]),
    ('evidence.legal_hold', 28, '{}'::text[]),
    ('evidence.lekta_edit', 21, '{}'::text[]),
    ('evidence.origin_change', 22, '{}'::text[]),
    ('evidence.origin_segment', 21, '{}'::text[]),
    ('evidence.package', 21, '{}'::text[]),
    ('evidence.project', 11, '{}'::text[]),
    ('evidence.receipt', 27, '{}'::text[]),
    ('evidence.reconstruction_checkpoint', 14, '{}'::text[]),
    ('evidence.report_exclusion', 21, '{}'::text[]),
    ('evidence.report_exclusion_restore', 21, '{}'::text[]),
    ('evidence.revision_point', 13, '{}'::text[]),
    ('evidence.revision_resolution', 13, '{}'::text[]),
    ('evidence.revision_restore', 13, '{}'::text[]),
    ('evidence.segment', 21, '{}'::text[]),
    ('evidence.segment_ai_transfer', 24, '{}'::text[]),
    ('evidence.segment_author', 21, '{}'::text[]),
    ('evidence.signing_key', 27, '{}'::text[]),
    ('evidence.submission', 16, '{}'::text[]),
    ('evidence.submission_acceptance', 16, '{}'::text[]),
    ('evidence.submission_confirmation_code', 16, '{}'::text[]),
    ('evidence.submission_note', 16, '{}'::text[]),
    ('evidence.submission_receipt', 27, '{}'::text[]),
    ('evidence.submission_receipt_issuance', 27, '{}'::text[]),
    ('evidence.submission_reconstruction', 16, '{}'::text[]),
    ('evidence.submission_request', 16, '{}'::text[]),
    ('evidence.submission_request_message', 16, '{}'::text[]),
    ('evidence.submission_return', 16, '{}'::text[]),
    ('evidence.submission_withdrawal', 16, '{}'::text[]),
    ('evidence.submission_withdrawal_receipt', 27, '{}'::text[]),
    ('evidence.team_document', 11, '{}'::text[]),
    ('evidence.team_submission', 16, '{}'::text[]),
    ('evidence.team_submission_member', 16, '{}'::text[]),
    ('evidence.team_submission_request', 16, '{}'::text[]),
    ('evidence.team_submission_withdrawal', 16, '{}'::text[]),
    ('evidence.work_deletion_event', 28, '{}'::text[]),
    ('evidence.work_deletion_request', 28, '{}'::text[]),
    ('evidence.work_drawing_record', 21, '{}'::text[]),
    ('identity.infrastructure_permission', 5, '{}'::text[]),
    ('identity.institution_seat', 5, '{}'::text[]),
    ('identity.network_engineer_appointment', 5, '{}'::text[]),
    ('identity.network_tool_run', 25, '{}'::text[]),
    ('identity.person_name', 2, '{}'::text[]),
    ('identity.session', 3, '{oidc_sid_hash,token_hash}'::text[]),
    ('identity.session_device', 3, '{}'::text[]),
    ('identity.staff_affiliation', 5, '{}'::text[]),
    ('identity.student_affiliation', 4, '{}'::text[]),
    ('identity.student_study_status', 4, '{}'::text[]),
    ('identity.teacher_eligibility', 5, '{}'::text[]),
    ('identity.teacher_second_factor_event', 26, '{}'::text[]),
    ('identity.teacher_second_factor_setting', 10, '{}'::text[]),
    ('identity.user_account', 1, '{}'::text[]),
    ('identity.user_away', 1, '{}'::text[]),
    ('identity.user_preference', 1, '{}'::text[]),
    ('institution.addin_link', 11, '{code_hash,token_hash}'::text[]),
    ('institution.addin_record', 11, '{}'::text[]),
    ('institution.ai_level', 10, '{}'::text[]),
    ('institution.assignment', 9, '{}'::text[]),
    ('institution.assignment_code_tests', 9, '{}'::text[]),
    ('institution.assignment_group', 9, '{}'::text[]),
    ('institution.assignment_rubric_change', 9, '{}'::text[]),
    ('institution.assignment_rubric_version', 9, '{}'::text[]),
    ('institution.assignment_team_setting', 9, '{}'::text[]),
    ('institution.assignment_template_pin', 9, '{}'::text[]),
    ('institution.assignment_version', 9, '{}'::text[]),
    ('institution.branding', 10, '{}'::text[]),
    ('institution.consultation_slot', 4, '{}'::text[]),
    ('institution.conversation', 18, '{}'::text[]),
    ('institution.conversation_away_notice', 18, '{}'::text[]),
    ('institution.conversation_member', 18, '{}'::text[]),
    ('institution.conversation_member_setting', 18, '{}'::text[]),
    ('institution.conversation_message', 18, '{}'::text[]),
    ('institution.conversation_read', 18, '{}'::text[]),
    ('institution.course', 4, '{}'::text[]),
    ('institution.course_announcement', 6, '{}'::text[]),
    ('institution.course_assessment', 4, '{}'::text[]),
    ('institution.course_assessment_element', 4, '{}'::text[]),
    ('institution.course_assistant', 5, '{}'::text[]),
    ('institution.course_assistant_setting', 10, '{}'::text[]),
    ('institution.course_copy_request', 4, '{}'::text[]),
    ('institution.course_ductura_rollout', 4, '{}'::text[]),
    ('institution.course_editor', 4, '{}'::text[]),
    ('institution.course_enrollment_code', 4, '{code_hash}'::text[]),
    ('institution.course_grade_band', 4, '{}'::text[]),
    ('institution.course_holder', 4, '{}'::text[]),
    ('institution.course_member', 4, '{}'::text[]),
    ('institution.course_profile', 4, '{}'::text[]),
    ('institution.course_required_source', 4, '{}'::text[]),
    ('institution.course_syllabus', 4, '{}'::text[]),
    ('institution.course_teaching_hours', 4, '{}'::text[]),
    ('institution.course_week', 4, '{}'::text[]),
    ('institution.course_week_assignment', 4, '{}'::text[]),
    ('institution.course_week_material', 4, '{}'::text[]),
    ('institution.deadline_extension', 9, '{}'::text[]),
    ('institution.deadline_request', 9, '{}'::text[]),
    ('institution.faculty_exam_term', 10, '{}'::text[]),
    ('institution.faculty_exam_term_proposal', 10, '{}'::text[]),
    ('institution.faculty_rule_version', 10, '{}'::text[]),
    ('institution.faculty_work_rule', 10, '{}'::text[]),
    ('institution.feedback_snippet', 18, '{}'::text[]),
    ('institution.institution_announcement', 6, '{}'::text[]),
    ('institution.institution_role', 5, '{}'::text[]),
    ('institution.institution_settings', 10, '{}'::text[]),
    ('institution.isvu_grade_export', 16, '{}'::text[]),
    ('institution.late_submission_exception', 16, '{}'::text[]),
    ('institution.lekta_editor_repair', 10, '{}'::text[]),
    ('institution.lti_account_link', 1, '{}'::text[]),
    ('institution.lti_resource_link', 9, '{}'::text[]),
    ('institution.mentor_note', 5, '{}'::text[]),
    ('institution.mentor_substitution', 5, '{}'::text[]),
    ('institution.mentor_working_style', 5, '{}'::text[]),
    ('institution.mentorship', 5, '{}'::text[]),
    ('institution.mentorship_opening', 5, '{}'::text[]),
    ('institution.mentorship_request', 5, '{}'::text[]),
    ('institution.mentorship_transfer', 5, '{}'::text[]),
    ('institution.mentorship_transfer_item', 5, '{}'::text[]),
    ('institution.merlin_package', 20, '{}'::text[]),
    ('institution.merlin_package_download', 25, '{}'::text[]),
    ('institution.milestone_template_version', 9, '{}'::text[]),
    ('institution.notice_acknowledgment', 7, '{}'::text[]),
    ('institution.notice_read', 7, '{}'::text[]),
    ('institution.notification', 6, '{}'::text[]),
    ('institution.notification_digest', 6, '{}'::text[]),
    ('institution.notification_muted_kinds', 6, '{}'::text[]),
    ('institution.origin_threshold', 10, '{}'::text[]),
    ('institution.peer_review', 18, '{}'::text[]),
    ('institution.peer_review_allocation', 18, '{}'::text[]),
    ('institution.peer_review_attempt', 18, '{}'::text[]),
    ('institution.peer_review_calibration_rating', 18, '{}'::text[]),
    ('institution.peer_review_calibration_sample', 18, '{}'::text[]),
    ('institution.peer_review_decision', 18, '{}'::text[]),
    ('institution.peer_review_response', 18, '{}'::text[]),
    ('institution.peer_review_round', 18, '{}'::text[]),
    ('institution.peer_review_usefulness', 18, '{}'::text[]),
    ('institution.peer_review_withdrawal', 18, '{}'::text[]),
    ('institution.person_offboarding', 26, '{}'::text[]),
    ('institution.practice_entry', 11, '{}'::text[]),
    ('institution.practice_placement', 11, '{}'::text[]),
    ('institution.practice_signoff', 11, '{}'::text[]),
    ('institution.push_delivery', 6, '{}'::text[]),
    ('institution.push_preference', 6, '{}'::text[]),
    ('institution.push_subscription', 6, '{auth,endpoint,p256dh}'::text[]),
    ('institution.qual_code', 11, '{}'::text[]),
    ('institution.qual_material', 11, '{}'::text[]),
    ('institution.qual_segment', 11, '{}'::text[]),
    ('institution.questionnaire', 8, '{}'::text[]),
    ('institution.questionnaire_answer', 8, '{}'::text[]),
    ('institution.questionnaire_participation', 8, '{}'::text[]),
    ('institution.questionnaire_question', 8, '{}'::text[]),
    ('institution.questionnaire_response', 8, '{}'::text[]),
    ('institution.research_attachment', 11, '{}'::text[]),
    ('institution.research_attachment_version', 11, '{}'::text[]),
    ('institution.roster_import', 4, '{}'::text[]),
    ('institution.roster_import_entry', 4, '{}'::text[]),
    ('institution.seminar_group', 4, '{}'::text[]),
    ('institution.seminar_group_member', 4, '{}'::text[]),
    ('institution.seminar_group_teacher', 4, '{}'::text[]),
    ('institution.source_annotation', 11, '{}'::text[]),
    ('institution.source_note', 11, '{}'::text[]),
    ('institution.source_proof', 11, '{}'::text[]),
    ('institution.source_proof_request', 11, '{}'::text[]),
    ('institution.student_calendar_feed', 6, '{token_sha256}'::text[]),
    ('institution.submission_withdrawal_setting', 10, '{}'::text[]),
    ('institution.teacher_candidate', 4, '{}'::text[]),
    ('institution.teacher_import', 4, '{}'::text[]),
    ('institution.teacher_import_entry', 4, '{}'::text[]),
    ('institution.team_deadline_grant', 9, '{}'::text[]),
    ('institution.team_substitution', 5, '{}'::text[]),
    ('institution.thesis_form', 11, '{}'::text[]),
    ('institution.thesis_setting', 10, '{}'::text[]),
    ('institution.work_accommodation', 10, '{}'::text[]),
    ('institution.work_attachment', 11, '{}'::text[]),
    ('institution.work_drawing', 11, '{}'::text[]),
    ('institution.work_drawing_version', 11, '{}'::text[]),
    ('institution.work_grant', 5, '{}'::text[]),
    ('institution.work_interview', 18, '{}'::text[]),
    ('institution.work_interview_explanation', 18, '{}'::text[]),
    ('institution.work_interview_note', 18, '{}'::text[]),
    ('institution.work_interview_question', 18, '{}'::text[]),
    ('institution.work_language_override', 10, '{}'::text[]),
    ('institution.work_literature_seen', 25, '{}'::text[]),
    ('institution.work_mentor_consent_event', 26, '{}'::text[]),
    ('institution.work_milestone', 11, '{}'::text[]),
    ('institution.work_milestone_deadline', 11, '{}'::text[]),
    ('institution.work_milestone_event', 26, '{}'::text[]),
    ('institution.work_milestone_progress', 11, '{}'::text[]),
    ('institution.work_profile', 11, '{}'::text[]),
    ('institution.work_rules_choice', 10, '{}'::text[]),
    ('institution.work_source', 11, '{}'::text[]),
    ('institution.work_team', 4, '{}'::text[]),
    ('institution.work_team_document', 11, '{}'::text[]),
    ('institution.work_team_document_change', 13, '{}'::text[]),
    ('institution.work_team_member_event', 26, '{}'::text[]),
    ('institution.work_template_version', 9, '{}'::text[]),
    ('institution.work_thesis_committee_change', 26, '{}'::text[]),
    ('institution.work_thesis_committee_member', 5, '{}'::text[]),
    ('institution.work_thesis_form_event', 26, '{}'::text[]),
    ('institution.work_thesis_stage_event', 26, '{}'::text[]),
    ('institution.work_thesis_topic_decision', 11, '{}'::text[]),
    ('institution.work_thesis_topic_version', 11, '{}'::text[]),
    ('settings.change', 26, '{}'::text[]),
    ('settings.value', 10, '{}'::text[])
$$;

CREATE OR REPLACE FUNCTION institution.create_seminar_group(p_course_id uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_group uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_group_manager(p_course_id, true);
  IF NOT coalesce(institution.is_plain_label(p_name), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.seminar_group (course_id, institution_id, name, created_by)
  VALUES (p_course_id, actor.institution_id, p_name, actor.user_id)
  ON CONFLICT (course_id, name) DO NOTHING
  RETURNING id INTO v_group;
  IF v_group IS NULL THEN
    SELECT g.id INTO STRICT v_group FROM institution.seminar_group g WHERE g.course_id = p_course_id AND g.name = p_name;
  ELSIF institution.actor_group_access(p_course_id) = 'admin' THEN
    INSERT INTO audit.shared_admin_action (institution_id, actor_id, action, course_id)
    VALUES (actor.institution_id, actor.user_id, 'course_group_created', p_course_id);
  END IF;
  RETURN v_group;
END
$$;

CREATE OR REPLACE FUNCTION institution.assign_group_teacher(p_group_id uuid, p_teacher_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_students uuid[];
  v_last timestamptz;
  v_from timestamptz;
  v_assigned boolean;
BEGIN
  SELECT g.course_id INTO v_course FROM institution.seminar_group g WHERE g.id = p_group_id;
  SELECT * INTO actor FROM institution.require_group_manager(v_course, false);
  IF NOT institution.is_confirmed_teacher(p_teacher_id, v_course) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || v_course, 0));
  -- Again as it is now: a handover holds this lock until it commits.
  SELECT * INTO actor FROM institution.require_group_manager(v_course, false);
  PERFORM 1 FROM institution.seminar_group g WHERE g.id = p_group_id FOR NO KEY UPDATE;
  PERFORM 1
     FROM (SELECT m.id
             FROM institution.course_member m
             JOIN institution.seminar_group_member s ON s.course_id = m.course_id AND s.user_id = m.user_id
            WHERE s.group_id = p_group_id AND s.valid_to IS NULL
              AND m.course_id = v_course AND m.role = 'student' AND m.member_to IS NULL
            ORDER BY m.id
              FOR UPDATE OF m) l;
  -- A place in a group opens nothing to an assistant whose place in the team
  -- ended. The holder, who alone names the assistants, takes them back with it,
  -- as institution.replace_course_assistants does; anyone else is refused. The
  -- lock above also covers the holder and the assistants.
  IF EXISTS (SELECT 1 FROM institution.course_assistant x
              WHERE x.course_id = v_course AND x.user_id = p_teacher_id AND x.revoked_at IS NOT NULL)
     AND NOT institution.open_course_teacher(p_teacher_id, v_course) THEN
    IF NOT EXISTS (SELECT 1 FROM institution.course_holder h
                    WHERE h.course_id = v_course AND h.user_id = actor.user_id AND h.valid_to IS NULL) THEN
      RAISE EXCEPTION 'the assistant place has ended' USING ERRCODE = 'ZD422',
        HINT = 'Only the holder of the course can restore it.';
    END IF;
    UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
     WHERE t.course_id = v_course AND t.user_id = p_teacher_id AND t.valid_to IS NULL;
    UPDATE institution.course_assistant x SET revoked_at = NULL
     WHERE x.course_id = v_course AND x.user_id = p_teacher_id;
  END IF;
  -- The boundary covers every open place of the group, also of a student
  -- removed from the course after this transaction began: a work started
  -- before that removal stays theirs when they return (Codex, #1372).
  v_students := ARRAY(SELECT s.user_id FROM institution.seminar_group_member s
                       WHERE s.group_id = p_group_id AND s.valid_to IS NULL);
  v_last := collaboration.works_started_last(
              actor.institution_id,
              ARRAY(SELECT a.id FROM institution.assignment a
                     WHERE a.course_id = v_course AND a.institution_id = actor.institution_id),
              v_students);
  v_from := CASE WHEN v_last > now() THEN v_last + interval '1 microsecond' ELSE now() END;
  INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_group_id, v_course, actor.institution_id, p_teacher_id, actor.user_id, v_from)
  ON CONFLICT (group_id, user_id) WHERE valid_to IS NULL DO NOTHING;
  -- The course's group lock above makes this the answer for the committed state.
  v_assigned := FOUND;
  IF v_assigned AND institution.actor_group_access(v_course) = 'admin' THEN
    INSERT INTO audit.shared_admin_action (institution_id, actor_id, action, course_id)
    VALUES (actor.institution_id, actor.user_id, 'course_group_teacher_assigned', v_course);
  END IF;
  RETURN v_assigned;
END
$$;

CREATE OR REPLACE FUNCTION app.end_mentor_substitution(p_substitution_id uuid)
RETURNS TABLE (substitution_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_row institution.mentor_substitution%ROWTYPE;
  v_mentorship institution.mentorship%ROWTYPE;
  v_admin boolean;
  v_mentor boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_substitution_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  v_admin := institution.actor_has_role('admin');
  SELECT s.* INTO v_row FROM institution.mentor_substitution s
   WHERE s.id = p_substitution_id AND s.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT m.* INTO v_mentorship FROM institution.mentorship m
   WHERE m.id = v_row.mentorship_id AND m.institution_id = v_row.institution_id FOR UPDATE;
  SELECT s.* INTO v_row FROM institution.mentor_substitution s WHERE s.id = v_row.id FOR UPDATE;
  -- Anyone else, the substitute and the student included, finds nothing to end.
  v_mentor := coalesce(v_row.mentor_id = v_actor.user_id AND v_mentorship.mentor_id = v_actor.user_id
                       AND v_mentorship.ended_at IS NULL AND institution.actor_has_role('teacher'), false);
  IF NOT v_admin AND NOT v_mentor THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF institution.mentor_substitution_status(v_row.decision, v_row.ended_at, v_row.starts_at, v_row.ends_at,
       v_mentorship.ended_at IS NULL AND v_mentorship.mentor_id = v_row.mentor_id)
     NOT IN ('pending', 'scheduled', 'active') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.mentor_substitution s
     SET ended_at = statement_timestamp(), ended_by = v_actor.user_id
   WHERE s.id = v_row.id;
  -- An administrator who is also the mentor ends it as the mentor.
  IF NOT v_mentor THEN
    INSERT INTO audit.shared_admin_action (institution_id, actor_id, action, course_id)
    VALUES (v_actor.institution_id, v_actor.user_id, 'mentor_substitution_ended', NULL);
  END IF;
  RETURN QUERY SELECT v_row.id, 'ended'::text;
END
$$;

CREATE OR REPLACE FUNCTION settings.set_value(
  p_level text, p_course uuid, p_key text, p_value jsonb, p_bound jsonb DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_actor_institution uuid;
  v_institution uuid;
  v_allowed boolean;
  v_old settings.value;
  v_low settings.value;
  v_change bigint;
BEGIN
  -- The advisory lock below orders writes of a key only if every statement
  -- takes a fresh snapshot; under REPEATABLE READ a bound and a lower write
  -- could miss each other.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_actor_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  IF p_level IS NULL OR p_level NOT IN ('personal', 'course', 'institution', 'system', 'network_security')
     OR (p_level = 'course') <> (p_course IS NOT NULL)
     OR (p_level = 'network_security' AND p_key NOT LIKE 'network.%')
     OR p_key IS NULL OR length(p_key) > 64 OR p_key !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'
     OR octet_length(p_value::text) > 8192
     OR (p_bound IS NOT NULL AND (p_level NOT IN ('institution', 'system', 'network_security')
                                  OR NOT settings.is_bound(p_bound)))
     OR NOT (coalesce(p_bound ? 'locked', false) OR settings.fits(p_value, p_bound)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    -- ARH-S5 (O2): the application-wide level has one writer, the application
    -- administrator; an institution's administrator sets network keys of its
    -- own institution at the institution level, inside this level's bound.
    WHEN 'network_security' THEN identity.app_admin_actor() IS NOT NULL
    -- APP-ADMIN-PRIJAVA: the system level has a writer, the application administrator.
    WHEN 'system' THEN identity.app_admin_actor() IS NOT NULL
    ELSE false
  END;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  v_institution := CASE WHEN p_level IN ('personal', 'course', 'institution') THEN v_actor_institution END;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('settings.value:' || p_key, 0));

  -- Removing is always allowed; setting must stay inside every higher bound.
  IF (p_value IS NOT NULL OR p_bound IS NOT NULL) AND EXISTS (
    SELECT 1 FROM settings.value h
     WHERE h.key = p_key AND h.bound IS NOT NULL
       AND ((h.level IN ('system', 'network_security') AND p_level IN ('personal', 'course', 'institution'))
            OR (h.level = 'institution' AND p_level IN ('personal', 'course') AND h.institution_id = v_institution))
       AND NOT (settings.fits(p_value, h.bound) AND settings.bound_within(p_bound, h.bound))) THEN
    RAISE EXCEPTION 'crosses a higher bound' USING ERRCODE = 'ZD409';
  END IF;

  SELECT * INTO v_old FROM settings.value v
   WHERE v.level = p_level AND v.key = p_key
     AND v.user_id IS NOT DISTINCT FROM CASE WHEN p_level = 'personal' THEN v_user END
     AND v.course_id IS NOT DISTINCT FROM p_course
     AND v.institution_id IS NOT DISTINCT FROM v_institution
     FOR UPDATE;
  IF v_old.value IS NOT DISTINCT FROM p_value AND v_old.bound IS NOT DISTINCT FROM p_bound THEN
    RETURN NULL;
  END IF;

  IF p_value IS NULL AND p_bound IS NULL THEN
    DELETE FROM settings.value v WHERE v.id = v_old.id;
  ELSIF v_old.id IS NULL THEN
    INSERT INTO settings.value (level, institution_id, user_id, course_id, key, value, bound)
    VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key, p_value, p_bound);
  ELSE
    UPDATE settings.value v SET value = p_value, bound = p_bound, updated_at = pg_catalog.statement_timestamp()
     WHERE v.id = v_old.id;
  END IF;
  INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, new_value,
                               old_bound, new_bound, cause, changed_by, changed_by_institution)
  VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key,
          v_old.value, p_value, v_old.bound, p_bound, 'set', v_user, v_actor_institution)
  RETURNING id INTO v_change;
  -- The course's own teacher sets it as the teacher; only the others are administrators here.
  IF p_level = 'course' AND institution.actor_course_role(p_course) IS DISTINCT FROM 'teacher' THEN
    INSERT INTO audit.shared_admin_action (institution_id, actor_id, action, course_id)
    VALUES (v_actor_institution, v_user, 'course_setting_changed', p_course);
  END IF;

  -- A new or narrower bound deletes the lower rows in its scope that break it.
  IF p_bound IS NOT NULL THEN
    FOR v_low IN
      DELETE FROM settings.value l
       WHERE l.key = p_key
         AND ((p_level IN ('system', 'network_security') AND l.level IN ('personal', 'course', 'institution'))
              OR (p_level = 'institution' AND l.level IN ('personal', 'course') AND l.institution_id = v_institution))
         AND NOT (settings.fits(l.value, p_bound) AND settings.bound_within(l.bound, p_bound))
      RETURNING l.*
    LOOP
      INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, old_bound,
                                   cause, changed_by, changed_by_institution)
      VALUES (v_low.level, v_low.institution_id, v_low.user_id, v_low.course_id, v_low.key, v_low.value,
              v_low.bound, 'bound', v_user, v_actor_institution);
    END LOOP;
  END IF;
  RETURN v_change;
END
$$;

CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text, recipient_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END,
         l.recipient_count
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count, NULL::integer AS recipient_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                  AND x.kind = 'appointed'
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          -- PRISTUP-ODLAZAK-SRV: at most one 'revoked' event per role row (UNIQUE (role_id, kind)).
          SELECT r.revoked_at,
                 CASE WHEN rv.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_revoked', 'institution_admin', rv.actor_id
            FROM institution.institution_role r
            LEFT JOIN audit.institution_admin_event rv
              ON rv.role_id = r.id AND rv.institution_id = r.institution_id AND rv.kind = 'revoked'
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
             -- PRISTUP-ROK-SRV: a lapsed row closed when the role is given again is
             -- no revocation by the operator.
             AND r.revoked_at IS DISTINCT FROM r.expires_at
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
          UNION ALL
          -- OP-PRAVA-ALATI: a completed repair by the administrator of the time.
          SELECT t.finished_at, 'institution_admin', 'tool_repair_completed', NULL, t.user_id
            FROM identity.network_tool_run t
           WHERE t.institution_id = v_actor.institution_id AND t.tool = 'cache_clear'
             AND t.outcome = 'completed'
             AND EXISTS (SELECT 1 FROM institution.institution_role a
                          WHERE a.institution_id = t.institution_id AND a.user_id = t.user_id
                            AND a.role = 'admin' AND a.confirmed_at <= t.started_at
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at)
                            AND (a.expires_at IS NULL OR a.expires_at > t.started_at))
          UNION ALL
          -- NF-A-MENTOR-PRIJENOS-SRV: a transfer of mentorships and committee places.
          SELECT x.occurred_at, 'institution_admin', 'mentorship_transferred', 'teacher', x.actor_id
            FROM institution.mentorship_transfer x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          -- PRISTUP-ODLAZAK-SRV: an offboarding; never the reason nor the person.
          SELECT x.occurred_at, 'institution_admin', 'person_offboarded', NULL, x.actor_id
            FROM institution.person_offboarding x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          -- PRISTUP-ROK-SRV: an end date of a role given or taken away; never the date nor the reason.
          SELECT e.occurred_at, 'institution_admin', 'role_expiry_' || e.kind,
                 CASE e.role WHEN 'admin' THEN 'institution_admin' ELSE 'teacher' END, e.actor_id
            FROM audit.institution_role_expiry_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          -- ARH-S9d: the study office's part in a thesis; the mentor's own changes stay out.
          SELECT e.occurred_at, 'institution_admin', 'thesis_stage_changed', NULL, e.actor_id
            FROM institution.work_thesis_stage_event e
           WHERE e.institution_id = v_actor.institution_id AND e.actor_part = 'faculty'
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'thesis_form_changed', NULL, e.actor_id
            FROM institution.work_thesis_form_event e
           WHERE e.institution_id = v_actor.institution_id AND e.actor_part = 'faculty'
          UNION ALL
          -- ARH-S9d: a problem report handled; never the report.
          SELECT e.occurred_at, 'institution_admin', 'problem_report_status_changed', NULL, e.actor_id
            FROM identity.problem_report_status_event e
           WHERE e.institution_id = v_actor.institution_id AND e.actor_role = 'institution_admin'
          UNION ALL
          -- ARH-S9d: a setting of the institution; never the key nor the value.
          SELECT c.changed_at, 'institution_admin', 'institution_setting_changed', NULL, c.changed_by
            FROM settings.change c
           WHERE c.level = 'institution' AND c.cause = 'set' AND c.institution_id = v_actor.institution_id
             AND c.changed_by_institution = v_actor.institution_id
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count, NULL::integer
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-UVOZ-NASTAVNIKA-SRV: a confirmed import of teacher candidates.
      SELECT i.confirmed_at, 'institution_admin'::text, 'teacher_import_confirmed'::text, 'teacher'::text,
             i.confirmed_by, NULL::uuid, i.imported_count, i.already_count, 0, NULL::integer
        FROM institution.teacher_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-OBAVIJEST-SRV: an announcement to the institution and how many accounts were told;
      -- the course of a course audience, never the title or the text.
      SELECT x.created_at, 'institution_admin'::text, 'institution_announcement_sent'::text, NULL::text,
             x.author_id, x.course_id, NULL::integer, NULL::integer, NULL::integer, x.recipient_count
        FROM institution.institution_announcement x
       WHERE x.institution_id = v_actor.institution_id
      UNION ALL
      -- ARH-S9d: what an administrator did through a route shared with teachers and mentors.
      SELECT s.occurred_at, 'institution_admin'::text, s.action, NULL::text, s.actor_id, s.course_id,
             NULL::integer, NULL::integer, NULL::integer, NULL::integer
        FROM audit.shared_admin_action s
       WHERE s.institution_id = v_actor.institution_id
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA audit, app, institution, settings FROM ductus_identity;
RESET ROLE;

-- migrate:down

-- Forward only. Staging and production only go forward (docs/BACKEND.md §6), and the trail is
-- append-only. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'ARH-S9d (20261227370000) does not go down; recreate the local database';
END
$$;
