-- migrate:up
-- PRAVO-IZVOZ-USTANOVA, plan M10.6-P02 (F-04, D-274 MQ12, Ductus DAN-416):
-- the state of an institution's exit and the one narrow reader of all data of
-- one institution, for the platform operator only. Owner decision 12. 12.
-- 2026 (Ductus#2071 c.7641121757): "a new table of the exit state and one
-- narrow SECURITY DEFINER reader per institution, operator only, behind step
-- 8 (second factor). Nothing wider." The contract of the package is
-- server/contracts/institution-exit (SRV-1810, docs/adr/institution-exit.md).
--
--   identity.institution_exit  one exit: requested on the institution's
--       written request (its registry number, never the letter), running,
--       ready (with the SHA-256 of its manifest) or failed (with a closed
--       code). handed_over is the state of P03 and no function here reaches
--       it. Nothing is deleted, for the owner too. Forced RLS, the owner's
--       policy alone, no privilege for any other role.
--
--   app.operator_institution_exit_request(institution, ref, recipient)
--       the operator records the written request. One open exit (requested
--       or running) per institution (ZD409).
--   app.operator_institution_exits(limit)  the exits, newest first.
--   app.operator_institution_exit_start(exit)  requested or failed, or a
--       running exit started more than 6 hours ago, becomes running.
--   app.operator_institution_exit_finish(exit, started_at, manifest_sha256, failure)
--       a running exit becomes ready (with the hash) or failed (with a code),
--       only for the run that started at started_at: a run left behind and
--       taken over by a new start can no longer finish the exit.
--   app.operator_institution_exit_rows(exit, source, after, limit)  THE
--       READER: one page of the rows of one source table of the institution
--       of a running exit, each as JSON, in the order of the table's key.
--       Only while the exit runs, only sources of the closed list, only rows
--       whose institution_id is the exit's.
--
-- Operator: an account with a row in identity.platform_operator in force
-- (identity.infrastructure_operator(), 20261221910000), reached over
-- /api/v1/ops behind steps 3 and 8 of the pipeline (network, operator list,
-- second factor). No other account reaches any function (ZD403), and an
-- administrator, a teacher or a student has no route to them.
--
-- The reader grants nothing new on any table: it reads as the owner of the
-- source table, through the owner's own policy. A source owned by
-- ductus_identity is read inside the operator function itself; one owned by
-- ductus_evidence through app.institution_exit_evidence_rows, a SECURITY
-- DEFINER function of that owner that only ductus_identity may execute (the
-- pattern of app.retention_evidence_candidates, 20261210130400). Both run the
-- same SECURITY INVOKER query, app.institution_exit_query, which no other
-- role may execute. The export only reads: every function of the reader is
-- STABLE, so PostgreSQL itself refuses a write inside it.
--
-- The source list (app.institution_exit_sources) names each table of the
-- institution's data with its class of Ductus docs/privacy/06-klase-podataka.md
-- §2 and the columns that never leave: hashes of session, link and code
-- tokens, the write token of the live view and the endpoint and keys of a
-- push subscription, which are keys, not data.
-- Every table with an institution_id column is either a source or on the
-- list of exclusions with its reason in 345-institution-exit.sql, so a new
-- table fails that test until it is placed.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator, ZD404 no
-- such exit or institution, ZD409 the exit is in another state or another
-- exit of the institution is open, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- No foreign key to identity.institution: the request function checks that
-- the institution exists, and an exit record never blocks anything.
CREATE TABLE identity.institution_exit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  written_request_ref text NOT NULL CHECK (
    char_length(written_request_ref) BETWEEN 1 AND 120
    AND written_request_ref !~ '[\u0000-\u001F\u007F-\u009F  ‪-‮⁦-⁩]'
    AND written_request_ref ~ '[^   -‍  　﻿]'),
  recipient_label text NOT NULL CHECK (
    char_length(recipient_label) BETWEEN 1 AND 120
    AND recipient_label !~ '[\u0000-\u001F\u007F-\u009F  ‪-‮⁦-⁩]'
    AND recipient_label ~ '[^   -‍  　﻿]'),
  state text NOT NULL DEFAULT 'requested'
    CHECK (state IN ('requested', 'running', 'ready', 'handed_over', 'failed')),
  requested_by uuid NOT NULL,
  -- Milliseconds, as the start: a start in the same millisecond is not before it.
  requested_at timestamptz NOT NULL DEFAULT pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()),
  started_by uuid,
  started_at timestamptz,
  finished_at timestamptz,
  manifest_sha256 text CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  failure_code text CHECK (failure_code IN ('read_failed', 'storage_failed', 'manifest_invalid')),
  CHECK ((started_by IS NULL) = (started_at IS NULL)),
  CHECK (started_at >= requested_at AND finished_at >= started_at),
  CHECK (CASE state
    WHEN 'requested' THEN started_at IS NULL AND finished_at IS NULL
                          AND manifest_sha256 IS NULL AND failure_code IS NULL
    WHEN 'running' THEN started_at IS NOT NULL AND finished_at IS NULL
                        AND manifest_sha256 IS NULL AND failure_code IS NULL
    WHEN 'ready' THEN finished_at IS NOT NULL AND manifest_sha256 IS NOT NULL AND failure_code IS NULL
    WHEN 'handed_over' THEN finished_at IS NOT NULL AND manifest_sha256 IS NOT NULL AND failure_code IS NULL
    WHEN 'failed' THEN finished_at IS NOT NULL AND manifest_sha256 IS NULL AND failure_code IS NOT NULL
  END)
);
-- One open exit per institution.
CREATE UNIQUE INDEX institution_exit_open
  ON identity.institution_exit (institution_id) WHERE state IN ('requested', 'running');
CREATE INDEX institution_exit_time_idx ON identity.institution_exit (requested_at DESC, id);

-- What an exit records never changes, only its state moves forward (requested
-- or failed -> running, running -> running for a stale run, running -> ready
-- or failed); nothing is deleted or truncated. handed_over belongs to P03.
CREATE FUNCTION identity.institution_exit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id
     AND NEW.written_request_ref = OLD.written_request_ref
     AND NEW.recipient_label = OLD.recipient_label
     AND NEW.requested_by = OLD.requested_by AND NEW.requested_at = OLD.requested_at
     AND ((OLD.state IN ('requested', 'failed') AND NEW.state = 'running')
          OR (OLD.state = 'running' AND NEW.state = 'running' AND NEW.started_at > OLD.started_at)
          OR (OLD.state = 'running' AND NEW.state IN ('ready', 'failed')
              AND NEW.started_by = OLD.started_by AND NEW.started_at = OLD.started_at)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER institution_exit_guard BEFORE UPDATE OR DELETE ON identity.institution_exit
  FOR EACH ROW EXECUTE FUNCTION identity.institution_exit_guard();
CREATE TRIGGER institution_exit_no_truncate BEFORE TRUNCATE ON identity.institution_exit
  FOR EACH STATEMENT EXECUTE FUNCTION identity.institution_exit_guard();

ALTER TABLE identity.institution_exit ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.institution_exit FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_exit_owner ON identity.institution_exit
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.institution_exit FROM PUBLIC, ductus_app;

-- The closed list of sources: every table of the institution's data, its
-- data class (1..30) and the columns that never leave the database.
CREATE FUNCTION app.institution_exit_sources()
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

-- One page of one source of one institution, as the role that calls it: the
-- rows whose institution_id is p_institution, after the key p_after (a JSON
-- array of the key's values, NULL for the first page), in the order of the
-- primary key, or of the first unique index over NOT NULL columns for a table
-- without one. row_key is the key of the row, row_data the row as JSON
-- without the redacted columns.
CREATE FUNCTION app.institution_exit_query(p_institution uuid, p_source regclass, p_redact text[],
                                           p_after jsonb, p_limit integer)
RETURNS TABLE (row_key jsonb, row_data jsonb)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_index oid;
  v_cols text[];
  v_types text[];
  v_cond text := '';
BEGIN
  SELECT i.indexrelid INTO v_index
    FROM pg_catalog.pg_index i
   WHERE i.indrelid = p_source AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                      WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
                        AND NOT a.attnotnull)
   ORDER BY i.indisprimary DESC, i.indexrelid
   LIMIT 1;
  IF v_index IS NULL THEN
    RAISE EXCEPTION 'no key' USING ERRCODE = 'XX000';
  END IF;
  SELECT pg_catalog.array_agg(pg_catalog.format('t.%I', a.attname) ORDER BY k.ord),
         pg_catalog.array_agg(pg_catalog.format_type(a.atttypid, a.atttypmod) ORDER BY k.ord)
    INTO v_cols, v_types
    FROM pg_catalog.pg_index i
   CROSS JOIN LATERAL pg_catalog.unnest(i.indkey::int2[]) WITH ORDINALITY AS k (attnum, ord)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
   WHERE i.indexrelid = v_index;
  IF p_after IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_after) <> 'array'
       OR pg_catalog.jsonb_array_length(p_after) <> pg_catalog.cardinality(v_cols) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    SELECT pg_catalog.format(' AND (%s) > (%s)', pg_catalog.array_to_string(v_cols, ', '),
             pg_catalog.string_agg(pg_catalog.format('($2 ->> %s)::%s', n - 1, v_types[n]), ', ' ORDER BY n))
      INTO v_cond
      FROM pg_catalog.generate_series(1, pg_catalog.cardinality(v_cols)) AS n;
  END IF;
  RETURN QUERY EXECUTE pg_catalog.format(
    'SELECT pg_catalog.jsonb_build_array(%1$s), pg_catalog.to_jsonb(t) OPERATOR(pg_catalog.-) $3'
    ' FROM %2$s AS t WHERE t.institution_id OPERATOR(pg_catalog.=) $1%3$s ORDER BY %1$s LIMIT $4',
    pg_catalog.array_to_string(v_cols, ', '), p_source, v_cond)
  USING p_institution, p_after, coalesce(p_redact, '{}'::text[]), p_limit;
END
$$;
REVOKE ALL ON FUNCTION app.institution_exit_sources() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.institution_exit_query(uuid, regclass, text[], jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_exit_sources() TO ductus_app, ductus_evidence;
GRANT EXECUTE ON FUNCTION app.institution_exit_query(uuid, regclass, text[], jsonb, integer) TO ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- The evidence side of the reader: only sources of the list that
-- ductus_evidence owns, only for ductus_identity (the operator function).
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.institution_exit_evidence_rows(p_institution uuid, p_source text, p_after jsonb,
                                                   p_limit integer)
RETURNS TABLE (row_key jsonb, row_data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_source regclass;
  v_redact text[];
BEGIN
  SELECT pg_catalog.to_regclass(s.source), s.redact INTO v_source, v_redact
    FROM app.institution_exit_sources() s WHERE s.source = p_source;
  IF p_institution IS NULL OR v_source IS NULL
     OR (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = v_source)
        IS DISTINCT FROM 'ductus_evidence'::pg_catalog.regrole THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY SELECT q.row_key, q.row_data
    FROM app.institution_exit_query(p_institution, v_source, v_redact, p_after, p_limit) q;
END
$$;
REVOKE ALL ON FUNCTION app.institution_exit_evidence_rows(uuid, text, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_exit_evidence_rows(uuid, text, jsonb, integer) TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.operator_institution_exit_request(p_institution_id uuid, p_written_request_ref text,
                                                      p_recipient_label text)
RETURNS SETOF identity.institution_exit
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_institution_id IS NULL OR p_written_request_ref IS NULL OR p_recipient_label IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.institution i WHERE i.id = p_institution_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  BEGIN
    RETURN QUERY
    INSERT INTO identity.institution_exit (institution_id, written_request_ref, recipient_label, requested_by)
    VALUES (p_institution_id, p_written_request_ref, p_recipient_label, v_operator)
    RETURNING *;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    WHEN check_violation THEN RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
END
$$;

CREATE FUNCTION app.operator_institution_exits(p_limit integer)
RETURNS SETOF identity.institution_exit
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY SELECT * FROM identity.institution_exit e
                ORDER BY e.requested_at DESC, e.id LIMIT p_limit;
END
$$;

-- ZD404 for an unknown exit, ZD409 for one in another state.
CREATE FUNCTION identity.institution_exit_refuse(p_exit_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity.institution_exit e WHERE e.id = p_exit_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
END
$$;
REVOKE ALL ON FUNCTION identity.institution_exit_refuse(uuid) FROM PUBLIC;

CREATE FUNCTION app.operator_institution_exit_start(p_exit_id uuid)
RETURNS SETOF identity.institution_exit
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_exit identity.institution_exit;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_exit_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    UPDATE identity.institution_exit e
       SET state = 'running', started_by = v_operator,
           -- Milliseconds, as the server reads it back: the run names itself by it.
           started_at = pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()),
           finished_at = NULL, failure_code = NULL
     WHERE e.id = p_exit_id
       AND (e.state IN ('requested', 'failed')
            OR (e.state = 'running' AND e.started_at < pg_catalog.clock_timestamp() - interval '6 hours'))
    RETURNING * INTO v_exit;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  -- A new run of a failed exit clears its time and code.
  IF v_exit.id IS NULL THEN
    PERFORM identity.institution_exit_refuse(p_exit_id);
  END IF;
  RETURN NEXT v_exit;
END
$$;

CREATE FUNCTION app.operator_institution_exit_finish(p_exit_id uuid, p_started_at timestamptz,
                                                     p_manifest_sha256 text, p_failure_code text)
RETURNS SETOF identity.institution_exit
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_exit identity.institution_exit;
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_exit_id IS NULL OR p_started_at IS NULL OR (p_manifest_sha256 IS NULL) = (p_failure_code IS NULL)
     OR p_manifest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_failure_code NOT IN ('read_failed', 'storage_failed', 'manifest_invalid') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE identity.institution_exit e
     SET state = CASE WHEN p_manifest_sha256 IS NULL THEN 'failed' ELSE 'ready' END,
         finished_at = pg_catalog.clock_timestamp(),
         manifest_sha256 = p_manifest_sha256, failure_code = p_failure_code
   WHERE e.id = p_exit_id AND e.state = 'running' AND e.started_at = p_started_at
  RETURNING * INTO v_exit;
  IF v_exit.id IS NULL THEN
    PERFORM identity.institution_exit_refuse(p_exit_id);
  END IF;
  RETURN NEXT v_exit;
END
$$;

-- THE READER (see the header): one page of one source of the running exit's
-- institution, for the operator only.
CREATE FUNCTION app.operator_institution_exit_rows(p_exit_id uuid, p_source text, p_after jsonb,
                                                   p_limit integer)
RETURNS TABLE (row_key jsonb, row_data jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_source regclass;
  v_redact text[];
  v_owner oid;
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_exit_id IS NULL OR p_source IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT e.institution_id INTO v_institution
    FROM identity.institution_exit e WHERE e.id = p_exit_id AND e.state = 'running';
  IF v_institution IS NULL THEN
    PERFORM identity.institution_exit_refuse(p_exit_id);
  END IF;
  -- The owner is found by name: the identity owner has no USAGE on the
  -- evidence schema, so it never resolves an evidence table itself.
  SELECT c.relowner, s.redact INTO v_owner, v_redact
    FROM app.institution_exit_sources() s
    JOIN pg_catalog.pg_namespace n ON n.nspname = pg_catalog.split_part(s.source, '.', 1)
    JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = pg_catalog.split_part(s.source, '.', 2)
   WHERE s.source = p_source;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_owner = 'ductus_identity'::pg_catalog.regrole THEN
    v_source := pg_catalog.to_regclass(p_source);
    RETURN QUERY SELECT q.row_key, q.row_data
      FROM app.institution_exit_query(v_institution, v_source, v_redact, p_after, p_limit) q;
  ELSIF v_owner = 'ductus_evidence'::pg_catalog.regrole THEN
    RETURN QUERY SELECT q.row_key, q.row_data
      FROM app.institution_exit_evidence_rows(v_institution, p_source, p_after, p_limit) q;
  ELSE
    RAISE EXCEPTION 'source owner' USING ERRCODE = 'XX000';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION
  app.operator_institution_exit_request(uuid, text, text),
  app.operator_institution_exits(integer),
  app.operator_institution_exit_start(uuid),
  app.operator_institution_exit_finish(uuid, timestamptz, text, text),
  app.operator_institution_exit_rows(uuid, text, jsonb, integer),
  identity.institution_exit_guard()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_institution_exit_request(uuid, text, text),
  app.operator_institution_exits(integer),
  app.operator_institution_exit_start(uuid),
  app.operator_institution_exit_finish(uuid, timestamptz, text, text),
  app.operator_institution_exit_rows(uuid, text, jsonb, integer)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.operator_institution_exit_rows(uuid, text, jsonb, integer);
DROP FUNCTION app.operator_institution_exit_finish(uuid, timestamptz, text, text);
DROP FUNCTION app.operator_institution_exit_start(uuid);
DROP FUNCTION identity.institution_exit_refuse(uuid);
DROP FUNCTION app.operator_institution_exits(integer);
DROP FUNCTION app.operator_institution_exit_request(uuid, text, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.institution_exit_evidence_rows(uuid, text, jsonb, integer);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_exit_query(uuid, regclass, text[], jsonb, integer);
DROP FUNCTION app.institution_exit_sources();
DROP TABLE identity.institution_exit;
DROP FUNCTION identity.institution_exit_guard();
RESET ROLE;
