-- migrate:up

-- ARH-E5, step 1b: a work template may name the citation style, one of the six
-- the setting citation.style knows, or leave it to the institution. A style the
-- template names goes in front of the setting for every assignment pinned to
-- that version (app.citation_style_of, 20261227380600).
--
-- The column citation_style of the versions stays 'fpzg' as it was: nobody
-- chose it, it was the only value the CHECK allowed, and versions are
-- immutable. What an administrator chose goes to a new column, where NULL says
-- "the institution's style". So every version stored so far inherits, and the
-- first read and publish of a template keep answering as they did.
--
-- One source of truth: of the two columns only chosen_citation_style is read for
-- the style of a work.
-- No style is resolved from citation_style: it only fills the field of the first
-- routes (app.read_work_template, app.publish_work_template and
-- app.read_assignment_template), which can say nothing but 'fpzg'. The column
-- goes, in a migration of its own, once the web uses the second routes and the
-- first ones are retired.
--
--   institution.work_template_version.chosen_citation_style  the style chosen, NULL inherits
--   institution.assignment_template_pin_change               when an assignment got or lost its
--                                                            template; append only
--   app.read_styled_work_template, app.publish_styled_work_template
--                                                            the administrator's read and publish
--                                                            with the chosen style
--
-- A submitted work keeps the style of its submission (D-332), so the template
-- pinned at that moment has to be known after the pin is gone: every pin and
-- every removal from here on leaves a row. Of a pin removed before this
-- migration nothing is known and nothing is lost, because no version of that
-- time named a style. Versions are immutable, so they need no history.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.work_template_version
  ADD COLUMN chosen_citation_style text
    CHECK (chosen_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote'));

-- 1. When an assignment got or lost its template, append only.
CREATE TABLE institution.assignment_template_pin_change (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  work_type text NOT NULL,
  -- NULL: the template was removed from the assignment.
  template_version integer CHECK (template_version >= 1),
  -- The clock, not the start of the transaction: a pin that waited for a
  -- removal to commit has to come after it.
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assignment_template_pin_change_assignment
  ON institution.assignment_template_pin_change (assignment_id, id DESC);

ALTER TABLE institution.assignment_template_pin_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_template_pin_change FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_template_pin_change_owner ON institution.assignment_template_pin_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_template_pin_change FROM PUBLIC, ductus_app;

-- Append only. No TRUNCATE guard, for the reason the pin has none (20261219250000).
CREATE FUNCTION institution.reject_assignment_template_pin_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment template history is append only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_template_pin_change_immutable
  BEFORE UPDATE OR DELETE ON institution.assignment_template_pin_change
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_template_pin_change();

INSERT INTO institution.assignment_template_pin_change
  (assignment_id, institution_id, work_type, template_version, changed_at)
SELECT p.assignment_id, p.institution_id, p.work_type, p.template_version, p.pinned_at
  FROM institution.assignment_template_pin p;

CREATE FUNCTION institution.record_assignment_template_pin() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO institution.assignment_template_pin_change
      (assignment_id, institution_id, work_type, template_version)
    VALUES (NEW.assignment_id, NEW.institution_id, NEW.work_type, NEW.template_version);
  ELSE
    INSERT INTO institution.assignment_template_pin_change
      (assignment_id, institution_id, work_type, template_version)
    VALUES (OLD.assignment_id, OLD.institution_id, OLD.work_type, NULL);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER assignment_template_pin_recorded AFTER INSERT OR DELETE ON institution.assignment_template_pin
  FOR EACH ROW EXECUTE FUNCTION institution.record_assignment_template_pin();

-- The style the assignment's template named at a moment, or now if p_at is
-- null. Null: no template then, or one that leaves the style to the institution.
CREATE FUNCTION institution.assignment_template_style(
  p_institution_id uuid, p_assignment_id uuid, p_at timestamptz
) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.chosen_citation_style
    FROM (
      SELECT c.institution_id, c.work_type, c.template_version
        FROM institution.assignment_template_pin_change c
       WHERE c.assignment_id = p_assignment_id AND c.institution_id = p_institution_id
         AND (p_at IS NULL OR c.changed_at <= p_at)
       ORDER BY c.id DESC
       LIMIT 1
    ) pinned
    JOIN institution.work_template_version t
      ON t.institution_id = pinned.institution_id AND t.work_type = pinned.work_type
     AND t.version = pinned.template_version
$$;

-- The template first, then the institution's setting, which ends in 'fpzg'.
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(
    institution.assignment_template_style(p_institution_id, p_assignment_id, NULL),
    settings.institution_citation_style(p_institution_id))
$$;

-- The style a work keeps from its submission (20261227380700, D-332): both the
-- template and the setting as they stood at that moment, or now without one.
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(
    institution.assignment_template_style(p_institution_id, p_assignment_id, submitted.at),
    settings.institution_citation_style(p_institution_id, submitted.at))
    FROM (SELECT app.live_submission_requested_at(p_institution_id, p_assignment_id, p_principal_id) AS at) submitted
$$;

-- 2. The administrator adds the next version of one work type. The checks both
-- publishes share: who asks, the input, and that nobody published in between.
-- The institution row is locked, so versions are numbered without gaps. Each
-- publish writes its own row, so the guard over administrators' writes (429)
-- reads the write in the function the server calls.
CREATE FUNCTION institution.check_next_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_style_allowed boolean
) RETURNS TABLE (by_user uuid, for_institution uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO by_user, for_institution FROM app.current_actor() a;
  IF by_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_style_allowed IS NOT TRUE
     OR NOT institution.is_work_template_title_page(p_title_page)
     OR NOT institution.is_work_template_sections(p_sections) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.institution i WHERE i.id = for_institution FOR UPDATE;
  IF p_expected_version <> (SELECT coalesce(max(t.version), 0)
                              FROM institution.work_template_version t
                             WHERE t.institution_id = for_institution AND t.work_type = p_work_type) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEXT;
END
$$;

-- The first publish takes the style over from the version before, so a client
-- that knows only this one does not drop a style chosen through the second.
CREATE OR REPLACE FUNCTION app.publish_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_next record;
BEGIN
  SELECT n.by_user, n.for_institution INTO STRICT v_next
    FROM institution.check_next_work_template(
      p_work_type, p_expected_version, p_title_page, p_sections, p_citation_style IS NOT DISTINCT FROM 'fpzg') n;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, chosen_citation_style, created_by)
  VALUES (v_next.for_institution, p_work_type, p_expected_version + 1, p_title_page, p_sections, 'fpzg',
          (SELECT t.chosen_citation_style
             FROM institution.work_template_version t
            WHERE t.institution_id = v_next.for_institution AND t.work_type = p_work_type
              AND t.version = p_expected_version),
          v_next.by_user);
  RETURN p_expected_version + 1;
END
$$;

CREATE FUNCTION app.publish_styled_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_next record;
BEGIN
  SELECT n.by_user, n.for_institution INTO STRICT v_next
    FROM institution.check_next_work_template(
      p_work_type, p_expected_version, p_title_page, p_sections,
      p_citation_style IS NULL
        OR p_citation_style IN ('fpzg', 'apa', 'chicago', 'ieee', 'vancouver', 'fusnote')) n;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, chosen_citation_style, created_by)
  VALUES (v_next.for_institution, p_work_type, p_expected_version + 1, p_title_page, p_sections, 'fpzg',
          p_citation_style, v_next.by_user);
  RETURN p_expected_version + 1;
END
$$;

-- 3. The versions of one work type with the style chosen in each, in ascending
-- order, for an administrator of the institution.
CREATE FUNCTION app.read_styled_work_template(p_work_type text)
RETURNS TABLE (
  version integer, title_page jsonb, sections jsonb, citation_style text, created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT t.version, t.title_page, t.sections, t.chosen_citation_style, t.created_at
      FROM institution.work_template_version t
     WHERE t.institution_id = v_institution AND t.work_type = p_work_type
     ORDER BY t.version;
END
$$;

-- 4. The sources of an institution's export, whole from 20261227370000 with the
-- pin history added.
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

REVOKE ALL ON FUNCTION institution.reject_assignment_template_pin_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.record_assignment_template_pin() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.assignment_template_style(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.check_next_work_template(text, integer, jsonb, jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_styled_work_template(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.read_styled_work_template(text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_styled_work_template(text);
DROP FUNCTION app.publish_styled_work_template(text, integer, jsonb, jsonb, text);
CREATE OR REPLACE FUNCTION app.publish_work_template(
  p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_citation_style text
) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_latest integer;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_type IS NULL OR p_work_type NOT IN ('short_paper', 'essay', 'seminar_paper', 'bachelor_thesis',
       'master_thesis', 'specialist_thesis', 'doctoral_thesis')
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_citation_style IS DISTINCT FROM 'fpzg'
     OR NOT institution.is_work_template_title_page(p_title_page)
     OR NOT institution.is_work_template_sections(p_sections) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.institution i WHERE i.id = v_institution FOR UPDATE;
  SELECT coalesce(max(t.version), 0) INTO v_latest
    FROM institution.work_template_version t
   WHERE t.institution_id = v_institution AND t.work_type = p_work_type;
  IF v_latest <> p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_template_version
    (institution_id, work_type, version, title_page, sections, citation_style, created_by)
  VALUES (v_institution, p_work_type, v_latest + 1, p_title_page, p_sections, p_citation_style, v_user);
  RETURN v_latest + 1;
END
$$;
DROP FUNCTION institution.check_next_work_template(text, integer, jsonb, jsonb, boolean);
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(p_institution_id)
$$;
CREATE OR REPLACE FUNCTION app.citation_style_of(p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT settings.institution_citation_style(
    p_institution_id,
    app.live_submission_requested_at(p_institution_id, p_assignment_id, p_principal_id))
$$;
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
DROP FUNCTION institution.assignment_template_style(uuid, uuid, timestamptz);
DROP TRIGGER assignment_template_pin_recorded ON institution.assignment_template_pin;
DROP FUNCTION institution.record_assignment_template_pin();
DROP TABLE institution.assignment_template_pin_change;
DROP FUNCTION institution.reject_assignment_template_pin_change();
ALTER TABLE institution.work_template_version DROP COLUMN chosen_citation_style;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
