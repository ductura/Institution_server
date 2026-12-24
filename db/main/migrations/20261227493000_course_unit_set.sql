-- FAK-15-SRV, part 2: an administrator says which faculty (unit, "sastavnica") runs a course, or that
-- the university runs it itself, and corrects a wrong one. Decisions O3, O4 and O6:
-- ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md; attack plan: Ductus#2080.
--
-- Where it comes from: the plan of teaching, which lists the courses, is adopted before the academic
-- year (University of Rijeka and University of Osijek, rules on studying) and changes during it only
-- as an exception and in public (University of Zagreb, rules on studying, article 3). So this is a
-- correction and not a setting: until the first submission in the course, and always with a trace. In
-- Rijeka 17 of the 146 shared courses of summer 2025/2026 are run by the university itself.
--
--   institution.course.run_by_university   the university runs the course; it then has no unit. A
--                                          course with neither is one nobody has decided about yet
--   audit.course_unit_event                who changed it, from what to what; never changed or deleted
--   institution.admin_set_course_unit      sets or corrects it. ZD403 not an administrator, ZD404 no
--                                          such course here, ZD422 not a unit of this institution (or
--                                          the university, where it is one faculty), ZD409 a known one
--                                          after the first submission, withdrawn ones included
--   institution.admin_carry_course_unit    a course opened for a new academic year takes what its
--                                          source has, unless it already has its own
--
-- app.institution_exit_sources() is the body of 20261227462000 with one more line,
-- audit.course_unit_event: the trace is the institution's own record.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit, app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- Whether any of these assignments was ever submitted; a withdrawn submission was one too.
CREATE FUNCTION app.any_assignment_submitted(p_assignment_ids uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM evidence.submission s WHERE s.assignment_id = ANY (p_assignment_ids)) $$;
REVOKE ALL ON FUNCTION app.any_assignment_submitted(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.any_assignment_submitted(uuid[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.course ADD COLUMN run_by_university boolean NOT NULL DEFAULT false;

-- 20261227490000 with the course that the university runs.
CREATE OR REPLACE FUNCTION institution.course_unit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.run_by_university THEN
    IF NEW.unit_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM identity.institution i
        JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND u.shares_home_org
       WHERE i.id = NEW.institution_id
    ) THEN
      RAISE EXCEPTION 'only a university of several units runs a course, and then without a unit'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.unit_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM identity.institution i
        JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org
       WHERE i.id = NEW.institution_id AND u.id = NEW.unit_id
    ) THEN
      RAISE EXCEPTION 'a course has a unit of its own institution' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.unit_id := (
      SELECT u.id FROM identity.institution i
        JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
       WHERE i.id = NEW.institution_id
    );
  ELSIF OLD.unit_id IS NOT NULL OR OLD.run_by_university THEN
    RAISE EXCEPTION 'the unit of a course is never emptied' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER course_unit BEFORE INSERT OR UPDATE OF institution_id, unit_id, run_by_university
  ON institution.course FOR EACH ROW EXECUTE FUNCTION institution.course_unit();

CREATE TABLE audit.course_unit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  from_unit_id text REFERENCES institution.faculty_unit (id),
  from_university boolean NOT NULL,
  to_unit_id text REFERENCES institution.faculty_unit (id),
  to_university boolean NOT NULL,
  -- The course of the year before, when a new academic year brought it.
  source_course_id uuid,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (from_unit_id IS NULL OR NOT from_university),
  CHECK ((to_unit_id IS NULL) = to_university),
  CHECK ((from_unit_id, from_university) IS DISTINCT FROM (to_unit_id, to_university)),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (source_course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX course_unit_event_course_idx ON audit.course_unit_event (course_id, occurred_at);
CREATE INDEX course_unit_event_institution_idx ON audit.course_unit_event (institution_id, occurred_at);

CREATE TRIGGER course_unit_event_append_only BEFORE UPDATE OR DELETE ON audit.course_unit_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER course_unit_event_no_truncate BEFORE TRUNCATE ON audit.course_unit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.course_unit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.course_unit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY course_unit_event_owner ON audit.course_unit_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.course_unit_event FROM PUBLIC, ductus_app;

-- The one write of both functions below, whose caller holds the administrator role and the course row.
CREATE FUNCTION institution.write_course_unit(
  p_course institution.course, p_unit_id text, p_by_university boolean, p_source_course_id uuid, p_actor_id uuid
) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE institution.course c SET unit_id = p_unit_id, run_by_university = p_by_university
     WHERE c.id = p_course.id;
  EXCEPTION WHEN check_violation THEN
    -- The trigger course_unit: it alone says what an institution may have.
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  INSERT INTO audit.course_unit_event (institution_id, course_id, from_unit_id, from_university,
                                       to_unit_id, to_university, source_course_id, actor_id)
  VALUES (p_course.institution_id, p_course.id, p_course.unit_id, p_course.run_by_university,
          p_unit_id, p_by_university, p_source_course_id, p_actor_id);
END
$$;

-- p_unit_id: a unit of the institution; NULL with p_by_university: the university runs the course.
CREATE FUNCTION institution.admin_set_course_unit(p_course_id uuid, p_unit_id text, p_by_university boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course institution.course;
  v_assignments uuid[];
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF p_by_university IS NULL OR (p_unit_id IS NULL) <> p_by_university THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_course FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_course.unit_id IS NOT DISTINCT FROM p_unit_id AND v_course.run_by_university = p_by_university THEN
    RETURN;
  END IF;
  -- A known one is corrected only until the first submission. An unknown one is set at any time (O3).
  IF v_course.unit_id IS NOT NULL OR v_course.run_by_university THEN
    -- A submission holds its assignment FOR KEY SHARE and a new assignment its course: with both rows
    -- locked, every submission is either committed and seen below, or waits for this transaction.
    SELECT array_agg(a.id) INTO v_assignments
      FROM (SELECT x.id FROM institution.assignment x WHERE x.course_id = p_course_id ORDER BY x.id FOR UPDATE) a;
    IF app.any_assignment_submitted(v_assignments) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  PERFORM institution.write_course_unit(v_course, p_unit_id, p_by_university, NULL, actor.user_id);
END
$$;

CREATE FUNCTION institution.admin_carry_course_unit(p_source_course_id uuid, p_target_course_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_source institution.course;
  v_target institution.course;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  SELECT * INTO v_source FROM institution.course c
   WHERE c.id = p_source_course_id AND c.institution_id = actor.institution_id;
  SELECT * INTO v_target FROM institution.course c
   WHERE c.id = p_target_course_id AND c.institution_id = actor.institution_id
   FOR UPDATE;
  IF v_source.id IS NULL OR v_target.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_target.unit_id IS NOT NULL OR v_target.run_by_university
     OR (v_source.unit_id IS NULL AND NOT v_source.run_by_university) THEN
    RETURN;
  END IF;
  PERFORM institution.write_course_unit(v_target, v_source.unit_id, v_source.run_by_university,
                                        v_source.id, actor.user_id);
END
$$;

REVOKE ALL ON FUNCTION institution.write_course_unit(institution.course, text, boolean, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.admin_set_course_unit(uuid, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.admin_carry_course_unit(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_set_course_unit(uuid, text, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.admin_carry_course_unit(uuid, uuid) TO ductus_app;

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
    ('audit.course_unit_event', 26, '{}'::text[]),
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
    ('institution.assignment_template_pin_change', 9, '{}'::text[]),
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;

-- migrate:down

-- Forward only. Staging and production only go forward (docs/BACKEND.md §6), and the trace is
-- append-only. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'FAK-15-SRV, part 2 (20261227493000) does not go down; recreate the local database';
END
$$;
