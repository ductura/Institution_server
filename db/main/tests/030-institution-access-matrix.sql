-- Access matrix of the institution module (B-7 parts 1 and 2;
-- docs/ARCHITECTURE.md 3 and 7; plan of attack on issue #153, items 1 to 8,
-- 10, 13 and 19). Synthetic fixtures only (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
-- Denials are told apart by their message below, so the language is fixed.
SET LOCAL lc_messages TO 'C';
-- F4S-PRISTUP: section 9 counts which functions of the application this file calls.
SET LOCAL track_functions = 'all';

SELECT plan(12697);

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity
    AND has_table_privilege('ductus_app', c.oid, 'SELECT')
    AND has_table_privilege('ductus_problem_report_reader', c.oid, 'SELECT')
    AND NOT has_database_privilege('ductus_problem_report_reader', current_database(), 'CONNECT')
    AND NOT has_table_privilege('public', c.oid, 'SELECT')
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
        AND r.rolname NOT IN ('ductus_identity', 'ductus_app', 'ductus_problem_report_reader')
        AND has_any_column_privilege(r.oid, c.oid, 'SELECT'))
    AND NOT has_table_privilege('ductus_app', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('ductus_problem_report_reader', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'problem reports have forced RLS and only app and operations read grants outside the owner')
  FROM pg_class c WHERE c.oid = 'identity.problem_report'::regclass;

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'maintenance_window has forced RLS and the operations owner')
  FROM pg_class c WHERE c.oid = 'identity.maintenance_window'::regclass;
SELECT results_eq($$ SELECT policyname::text COLLATE "default", cmd::text, roles = ARRAY['ductus_identity'::name]
  FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'maintenance_window' ORDER BY policyname $$,
  $$ VALUES ('maintenance_read'::text, 'SELECT'::text, true), ('maintenance_record', 'INSERT', true) $$,
  'maintenance_window lets the operator read and append');
SELECT bag_eq($$ SELECT r.rolname::text FROM pg_roles r
  WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
    AND has_function_privilege(r.oid, 'identity.public_maintenance_windows()', 'EXECUTE')
  UNION ALL SELECT 'public' WHERE has_function_privilege('public', 'identity.public_maintenance_windows()', 'EXECUTE') $$,
  ARRAY['ductus_identity', 'ductus_app'], 'only the app and owner execute the maintenance projection');

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'declaration' AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_evidence'::name] AND p.cmd = 'ALL') = ARRAY[t.policy],
  t.relation || ': forced RLS and only the evidence owner has access')
  FROM (VALUES ('declaration.statement', 'statement_owner'),
               ('declaration.external_attachment', 'attachment_owner'),
               ('declaration.conversation_attachment', 'conversation_attachment_owner'),
               -- SRV-IZJAVA-PITANJE: the student's answer to the teacher's question.
               ('declaration.question_answer', 'question_answer_owner'),
               -- F4-PRE-R02-SRV2: the student's explanation of a mismatch with the record.
               ('declaration.mismatch_explanation', 'mismatch_explanation_owner'),
               -- AI-IZJAVA-UVIJEK-SRV: the student's reflection on the use of AI.
               ('declaration.reflection', 'reflection_owner'),
               -- F4-PRE-R02-SRV2: the switch of the mandatory conversations, owner's SQL only.
               ('declaration.mandatory_attachment_setting', 'mandatory_attachment_setting_owner')) t(relation, policy)
  LEFT JOIN pg_class c ON c.oid = to_regclass(t.relation);
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig)
    AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': definer RPC with an empty path, only for the application')
  FROM (VALUES ('declaration.read_statement(uuid)'), ('declaration.save_statement(uuid,jsonb,text)'),
               ('declaration.upload_attachment(uuid,text,bytea)'),
               ('declaration.save_statement_answer(uuid,jsonb,text,jsonb)'),
               ('declaration.list_conversations(uuid)'),
               ('declaration.save_statement_explained(uuid,jsonb,text,jsonb,text)'),
               -- AI-IZJAVA-UVIJEK-SRV: the save with the reflection and the gate with the form.
               ('declaration.save_statement_reflected(uuid,jsonb,text,jsonb,text,text)'),
               ('declaration.submission_gate_for_form(text,bigint,boolean)')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);
SELECT ok(NOT p.prosecdef AND 'search_path=""' = ANY(p.proconfig)
    AND NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': private to the evidence owner')
  FROM (VALUES ('declaration.conversation_snapshot(uuid,uuid,uuid,text,bigint)'),
               ('declaration.check_conversation_refs(uuid,uuid,uuid,text,bigint,jsonb)'),
               ('declaration.is_fresh(declaration.statement,text,bigint,integer)'),
               -- SRV-1809: ai.recorded of a confirmed declaration (277).
               ('declaration.recorded_transfers(uuid,uuid,text,bigint)')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);
-- SRV-1207, ai-tools-v1 "Matrica pristupa": the tool setting, the steps, the
-- loop reservation and the setting trail are reached only by their owner; the
-- application only through the definer RPCs, the worker and PUBLIC not at all.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('ductus_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = t.nsp AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_identity'::name] AND p.cmd = 'ALL') = ARRAY[t.policy]
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = t.nsp AND p.tablename = c.relname) = 1,
  t.nsp || '.' || t.rel || ': forced RLS and only the identity owner has access')
  FROM (VALUES ('assistant', 'assignment_tool_setting', 'assignment_tool_setting_owner'),
               ('assistant', 'tool_step', 'tool_step_owner'),
               ('assistant', 'tool_loop_reservation', 'tool_loop_reservation_owner'),
               ('assistant', 'ai_transfer', 'ai_transfer_owner'),
               -- PROC-RAZGOVOR-SRV: the cost rows of the suggested conversation questions (326).
               ('assistant', 'interview_suggestion_request', 'interview_suggestion_request_owner'),
               -- STE-UPI-1-SRV: who published the results of a questionnaire and who took them back (513).
               ('audit', 'questionnaire_results_event', 'questionnaire_results_event_owner'),
               ('audit', 'assistant_tool_setting_event', 'assistant_tool_setting_event_owner')) t(nsp, rel, policy)
  LEFT JOIN pg_class c ON c.oid = to_regclass(t.nsp || '.' || t.rel);
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND p.proowner = 'ductus_identity'::regrole
    AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': definer RPC with an empty path, only for the application')
  FROM (VALUES ('assistant.begin_request(uuid,uuid,uuid,integer,text,text,text,text,text,text[])'),
               ('assistant.set_assignment_tools(uuid,integer,text[])'),
               ('assistant.read_assignment_tools(uuid)'),
               ('assistant.begin_tool_step(uuid,integer,text,text,text,boolean,text[])'),
               ('assistant.finish_tool_step(uuid,integer,text,text,integer,boolean)'),
               ('assistant.create_ai_transfer(text,uuid,text)'),
               ('assistant.create_ai_transfer_with_key(text,uuid,uuid,text)'),
               -- PROC-RAZGOVOR-SRV (326).
               ('assistant.begin_interview_suggestion(text,text)'),
               ('assistant.finish_interview_suggestion(uuid,boolean,bigint)')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);
SELECT ok('search_path=""' = ANY(p.proconfig)
    AND NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': private to the identity owner')
  FROM (VALUES ('assistant.code_tools()'), ('assistant.tool_step_max()'), ('assistant.is_tool_list(text[])'),
               ('assistant.intersect_tools(text[],text[])'), ('assistant.latest_tools(uuid)'),
               ('assistant.allowed_tools_now(assistant.request,text[])'),
               ('assistant.guard_tool_step_change()'), ('assistant.guard_tool_setting_version()'),
               ('assistant.check_tool_setting_event()'), ('assistant.check_tool_setting_has_event()'),
               ('assistant.ai_transfer_canonical(uuid,text,uuid,uuid,text,text,integer,text,text,text,timestamptz)'),
               ('assistant.refuse_ai_transfer_rewrite()'), ('assistant.ai_transfer_phase(text,uuid)'),
               ('assistant.ai_transfer_max()'),
               -- SRV-1809: for the evidence owner alone (275).
               ('assistant.ai_transfer_link_sha256(uuid,uuid,uuid,text)'),
               -- F4-PRE-R02-SRV2: for the evidence owner alone (286).
               ('assistant.ai_transfer_through_seqs(uuid,uuid,text,uuid,uuid[])'),
               -- PROC-RAZGOVOR-SRV (326).
               ('assistant.interview_suggestions_today(uuid,uuid)'),
               ('assistant.guard_interview_suggestion_request()')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);
-- SRV-1211, declaration-v1 section 8: the catalogue of the schema. A table,
-- function, grant or trigger added later changes one of these lists.
SELECT bag_eq(
  $$ SELECT c.relname::text FROM pg_class c
     WHERE c.relnamespace = 'declaration'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') $$,
  ARRAY['statement', 'external_attachment', 'conversation_attachment', 'question_answer',
        'mismatch_explanation', 'mandatory_attachment_setting', 'reflection'],
  'the declaration schema holds exactly its three tables'
);
SELECT bag_eq(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'declaration'::regnamespace $$,
  ARRAY['declaration.lock_scope(uuid,uuid,uuid)', 'declaration.pin_request()',
        'declaration.student_document(uuid,uuid,uuid)',
        'declaration.attachment_ref(declaration.external_attachment)',
        'declaration.view_statement(uuid,uuid,uuid,bigint,integer)', 'declaration.read_statement(uuid)',
        'declaration.canonical_payload(jsonb)', 'declaration.valid_text(text,integer,boolean)',
        'declaration.save_statement(uuid,jsonb,text)', 'declaration.upload_attachment(uuid,text,bytea)',
        'declaration.payload_conversations(text)', 'declaration.check_conversation_attachment()',
        'declaration.check_statement_attachments()',
        'declaration.conversation_snapshot(uuid,uuid,uuid,text,bigint)',
        'declaration.check_conversation_refs(uuid,uuid,uuid,text,bigint,jsonb)',
        'declaration.is_fresh(declaration.statement,text,bigint,integer)',
        'declaration.bound_declaration_of(uuid,uuid,uuid)', 'declaration.submission_gate(text,bigint)',
        'declaration.require_pinned_submission()',
        'declaration.save_statement_answer(uuid,jsonb,text,jsonb)',
        'declaration.answer_ref(declaration.question_answer)', 'declaration.bound_answer_of(uuid,uuid,uuid)',
        'declaration.reject_answer_change()', 'declaration.delete_draft_answer()',
        'declaration.list_conversations(uuid)',
        'declaration.recorded_transfers(uuid,uuid,text,bigint)',
        'declaration.save_statement_explained(uuid,jsonb,text,jsonb,text)',
        'declaration.delete_draft_explanation()',
        -- AI-IZJAVA-UVIJEK-SRV (413).
        'declaration.save_statement_reflected(uuid,jsonb,text,jsonb,text,text)',
        'declaration.submission_gate_for_form(text,bigint,boolean)',
        'declaration.delete_draft_reflection()', 'declaration.bound_reflection_of(uuid,uuid,uuid)',
        -- SRV-IZJAVA-AI-UNBOUND: the bound transfer records for the teacher's read (291).
        'declaration.bound_ai_transfer_ids(uuid,uuid,text,bigint)'],
  'the declaration schema holds exactly these functions'
);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || p.oid::regprocedure::text
     FROM pg_proc p
     CROSS JOIN (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
                 UNION ALL SELECT 'public') r
     WHERE p.pronamespace = 'declaration'::regnamespace AND p.proowner <> to_regrole(r.rolname)
       AND has_function_privilege(r.rolname, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app declaration.read_statement(uuid)', 'ductus_app declaration.save_statement(uuid,jsonb,text)',
        'ductus_app declaration.upload_attachment(uuid,text,bytea)',
        'ductus_app declaration.submission_gate(text,bigint)',
        'ductus_app declaration.save_statement_answer(uuid,jsonb,text,jsonb)',
        'ductus_app declaration.list_conversations(uuid)',
        'ductus_app declaration.save_statement_explained(uuid,jsonb,text,jsonb,text)',
        'ductus_app declaration.save_statement_reflected(uuid,jsonb,text,jsonb,text,text)',
        'ductus_app declaration.submission_gate_for_form(text,bigint,boolean)',
        'ductus_identity declaration.bound_reflection_of(uuid,uuid,uuid)',
        'ductus_identity declaration.bound_declaration_of(uuid,uuid,uuid)',
        'ductus_identity declaration.bound_answer_of(uuid,uuid,uuid)',
        'ductus_identity declaration.bound_ai_transfer_ids(uuid,uuid,text,bigint)'],
  'the web role executes only the student RPCs and the submission gate, and identity only the teacher''s bound-declaration, bound-answer and bound-transfer helpers'
);
SELECT is_empty(
  $$ SELECT r.rolname, p.privilege, c.relname
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname <> 'ductus_evidence'
           UNION ALL SELECT 'public') r
     CROSS JOIN pg_class c
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(privilege)
     WHERE c.relnamespace = 'declaration'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
       AND (has_table_privilege(r.rolname, c.oid, p.privilege)
            OR (p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                AND has_any_column_privilege(r.rolname, c.oid, p.privilege))) $$,
  'no role but the evidence owner holds any privilege on a declaration table'
);
SELECT bag_eq(
  $$ SELECT t.tgrelid::regclass::text || ' ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = 'declaration'::regnamespace AND NOT t.tgisinternal $$,
  ARRAY['declaration.statement statement_no_update', 'declaration.statement statement_immutable',
        'declaration.statement statement_no_truncate', 'declaration.statement statement_attachments_complete',
        'declaration.external_attachment attachment_immutable', 'declaration.external_attachment attachment_no_truncate',
        'declaration.conversation_attachment conversation_attachment_immutable',
        'declaration.conversation_attachment conversation_attachment_no_truncate',
        'declaration.conversation_attachment conversation_attachment_in_payload',
        'declaration.statement statement_draft_answer',
        'declaration.question_answer question_answer_immutable',
        'declaration.question_answer question_answer_no_truncate',
        'declaration.statement statement_draft_explanation',
        'declaration.mismatch_explanation mismatch_explanation_immutable',
        'declaration.mismatch_explanation mismatch_explanation_no_truncate',
        'declaration.statement statement_draft_reflection',
        'declaration.reflection reflection_immutable',
        'declaration.reflection reflection_no_truncate'],
  'the declaration tables carry exactly their immutability and payload triggers'
);
SELECT ok(NOT has_schema_privilege('ductus_worker', 'declaration', 'USAGE')
    AND NOT has_column_privilege('ductus_worker', 'evidence.submission_request', 'declaration_version_id', 'UPDATE')
    AND NOT has_column_privilege('ductus_worker', 'evidence.submission_request', 'declaration_sha256', 'UPDATE'),
  'the worker cannot reach the declaration schema nor change the pinned id and hash');

-- 1. The catalogue. A table, policy, grant or function that is added later
-- changes one of these lists, so it cannot arrive without a row here.
SELECT bag_eq(
  $$ SELECT c.relname::text FROM pg_class c
     WHERE c.relnamespace = 'institution'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') $$,
  ARRAY['institution_settings', 'institution_role', 'course', 'course_enrollment_code', 'course_member', 'enrollment_attempt',
        'assignment', 'assignment_version', 'notice_acknowledgment', 'faculty_work_rule', 'mentorship', 'notification',
        'course_holder', 'course_assistant', 'seminar_group', 'seminar_group_teacher', 'seminar_group_member',
        'course_editor', 'team_substitution', 'work_grant', 'mentorship_request', 'faculty_rule_version', 'faculty_exam_term', 'faculty_exam_term_proposal', 'course_ductura_rollout',
        'work_language_override', 'work_accommodation', 'notice_read', 'work_source', 'source_note', 'source_check', 'source_annotation', 'student_calendar_feed', 'work_rules_choice', 'work_citation_style_choice', 'work_attachment_blur', 'work_attachment_origin', 'work_profile', 'feedback_snippet', 'lekta_faculty_request', 'lekta_faculty_request_quota', 'lekta_editor_repair', 'work_attachment', 'research_attachment', 'research_attachment_version', 'work_drawing', 'work_drawing_version', 'source_proof',
        'deadline_extension', 'late_submission_exception', 'merlin_package', 'merlin_package_download', 'consultation_slot', 'work_milestone',
        'work_milestone_deadline', 'work_milestone_progress', 'work_milestone_event', 'milestone_template_version', 'assignment_rubric_version', 'assignment_late_rule_change', 'assignment_source_rule_change', 'assignment_similarity_setting', 'assignment_rubric_change', 'work_template_version', 'assignment_template_pin', 'assignment_template_pin_change', 'faculty_unit', 'rules_profile', 'input_rhythm_unit_setting', 'retention_rule', 'faculty_ai_record', 'faculty_ai_record_check', 'mentor_note', 'mentor_working_style', 'course_copy_request', 'submission_withdrawal_setting',
        'work_interview', 'work_interview_question', 'work_interview_explanation', 'work_interview_note', 'origin_threshold', 'course_origin_kinds',
        'course_required_source', 'source_proof_request', 'work_literature_seen',
        'thesis_form', 'thesis_setting', 'work_thesis_form_event', 'work_mentor_consent_event', 'work_thesis_stage_event',
        'mentorship_opening',
        -- SRV-V16-TEMA-PRIJEDLOG: the topic of a thesis; cells in 247-thesis-topic.sql.
        'work_thesis_topic_version', 'work_thesis_topic_decision',
        -- SRV-V16-POVJERENSTVO-ZAPIS: the committee of a thesis as a list; cells in 248-thesis-committee.sql.
        'work_thesis_committee_change', 'work_thesis_committee_member',
        -- SRV-V19-DNEVNIK-BAZA: the practice journal; cells in 247-practice-journal.sql.
        'practice_placement', 'practice_entry', 'practice_signoff',
        -- SRV-V19-GRUPA-BAZA: teams on an assignment; cells in 248-work-team.sql.
        'assignment_team_setting', 'work_team', 'work_team_member_event',
        -- NF-S-TIM-DOK-SRV-1: the shared document of a team; cells in 347-work-team-document.sql.
        'work_team_document', 'work_team_document_change',
        -- TIM-ROK-IZNIMKA-SRV: a work team's extension or late exception; cells in 356-team-deadline-grant.sql.
        'team_deadline_grant',
        -- SRV-V19-RECENZIJA-BAZA: anonymous peer review; cells in 249-peer-review.sql.
        'peer_review_round', 'peer_review_allocation', 'peer_review', 'peer_review_withdrawal', 'peer_review_attempt', 'peer_review_decision', 'peer_review_response',
        'peer_review_calibration_sample', 'peer_review_calibration_rating', 'peer_review_usefulness',
        -- SRV-V18-UPITNIK-BAZA: questionnaires without a person on the sheet; cells in 247-questionnaire.sql.
        'questionnaire', 'questionnaire_question', 'questionnaire_response', 'questionnaire_answer',
        'questionnaire_participation',
        -- SRV-V18-KODIRANJE-BAZA: the student's own coding material; cells in 248-qualitative-coding.sql.
        'qual_material', 'qual_code', 'qual_segment',
        -- SRV-V21-KOD-TESTOVI-DB: the code tests of an assignment; cells in 254-assignment-code-tests.sql.
        'assignment_code_tests',
        -- SRV-ASIST-PREKIDAC: the assistant switch per course; cells in 255-assistant-course-switch.sql.
        'course_assistant_setting', 'course_analytics_setting',
        -- KOL-SRV-MODEL: the course page (metadata, hours, rules); cells in this file and 323-course-page.sql.
        'course_profile', 'course_teaching_hours', 'course_assessment', 'course_assessment_element', 'course_grade_band',
        -- KOL-SILABUS-SRV: the syllabus of a course; cells in this file and 333-course-syllabus.sql.
        'course_syllabus',
        -- NF-KOL-TJEDNI-SRV: the weekly plan of a course; cells in this file and 334-course-weekly-plan.sql.
        'course_week', 'course_week_material', 'course_week_assignment',
        -- NF-N-OBJAVA-SRV: announcements of a course; cells in this file and 336-course-announcement.sql.
        'course_announcement',
        -- PORUKE-SRV: conversations between the users of one institution; cells in this file and 353-conversation-messages.sql.
        'conversation', 'conversation_member', 'conversation_message', 'conversation_read',
        -- POST-SRV-PORUKE-UTISAJ: a member's own mute and archive of a conversation; cells in this file and 403-conversation-mute-archive.sql.
        'conversation_member_setting',
        -- POST-SRV-ODSUTNOST: the away notes shown in a conversation; cells in this file and 410-user-away.sql.
        'conversation_away_notice',
        -- NF-A-MENTOR-PRIJENOS-SRV: the transfer of a mentor's work; cells in this file and 345-mentorship-transfer.sql.
        'mentorship_transfer', 'mentorship_transfer_item',
        -- NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute; cells in this file and 357-mentor-substitution.sql.
        'mentor_substitution',
        -- NF-A-OBAVIJEST-SRV: an announcement to the institution; cells in this file and 358-institution-announcement.sql.
        'institution_announcement',
        -- POST-SRV-SAZETAK: the digest of a person's notifications; cells in this file and 404-notification-digest.sql.
        'notification_digest',
        -- PRISTUP-ODLAZAK-SRV: the offboarding of a person who leaves; cells in this file and 396-person-offboarding.sql.
        'person_offboarding',
        -- NF-N-ISVU-OCJ-SRV: the export of grades to the ISVU source (no grade stored); cells in this file and 345-isvu-grade-export.sql.
        'isvu_grade_export',
        -- LTI13-SRV: the LTI 1.3 launches, account links and resource links; every cell in 422-lti13-tool.sql.
        'lti_launch', 'lti_account_link', 'lti_resource_link',
        -- SRV-OBAV-ARHIVA: the muted kinds of notifications; cells per role in this file, the rest in 316-notification-archive.sql.
        'notification_muted_kinds',
        -- SRV-PUSH: the push subscriptions, switches and queue; cells in this file, the rest in 358-web-push.sql.
        'push_subscription', 'push_preference', 'push_delivery',
        -- SRV-ADMIN-2 (OA-10): the roster import; cells per actor in 235-roster-import.sql.
        'roster_import', 'roster_import_entry',
        -- NF-A-UVOZ-NASTAVNIKA-SRV: the teacher import; cells per actor in 357-teacher-import.sql.
        'teacher_import', 'teacher_import_entry', 'teacher_candidate',
        -- F4 val 2 #5 (1.8): the groups of an assignment; cells per actor in 279-assignment-group.sql.
        'assignment_group',
        -- SRV-USTANOVA-ZNAK: the display mark of an institution; cells per actor in 313-institution-branding.sql.
        'branding',
        -- PROC-DODATAK-SRV: the add-in link and what it sent; cells in 326-addin-link.sql.
        'addin_link', 'addin_record',
        -- AI-RAZINE-FAKULTET-SRV: the faculty's AI levels; cells in 421-faculty-ai-level.sql.
        'ai_level',
        -- NF-S-PRODULJ-SRV: a student's request for a longer deadline; cells in 328-deadline-request.sql.
        'deadline_request',
        -- SRV-STU-PLAN: a student's own plan of steps; cells in 359-student-task-plan.sql.
        'student_task_plan',
        -- ED-NOV-02-SRV: what a student adds to a thesis for the repository; cells in 569-repository-details.sql.
        'repository_details',
        -- ARH-C1: the shared request key of a write; every cell in 436-request-key.sql.
        'request_key'],
  'the institution schema holds exactly the tables of this matrix'
);
SELECT is_empty(
  $$ SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'institution'::regnamespace AND c.relkind = 'r'
       AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole) $$,
  'every institution table has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
-- The privilege lists below name the group roles. has_*_privilege counts what a
-- role inherits, so a login that is a member of ductus_app (db/local/app-login.sql)
-- would appear with ductus_app's rows; they are left out here with NOT rolcanlogin,
-- and 010 checks every login (it may do nothing ductus_app may not, and holds no
-- grant of its own).
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || p.privilege || ' ' || c.relname
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN pg_class c
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p (privilege)
     WHERE c.relnamespace = 'institution'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
       AND (has_table_privilege(r.rolname, c.oid, p.privilege)
            OR (p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                AND has_any_column_privilege(r.rolname, c.oid, p.privilege))) $$,
  ARRAY[
    'ductus_app SELECT institution_settings',
    'ductus_app SELECT institution_role',
    'ductus_app SELECT course',
    'ductus_app SELECT course_enrollment_code',
    'ductus_app SELECT course_member',
    'ductus_app SELECT assignment',
    'ductus_app SELECT assignment_version',
    'ductus_app SELECT notice_acknowledgment',
    'ductus_app SELECT mentorship',
    'ductus_app SELECT mentor_note',
    'ductus_app SELECT course_holder',
    'ductus_app SELECT seminar_group',
    'ductus_app SELECT seminar_group_teacher',
    'ductus_app SELECT seminar_group_member',
    'ductus_app SELECT course_editor',
    'ductus_app SELECT team_substitution',
    'ductus_app SELECT work_grant',
    'ductus_app SELECT mentorship_request',
    'ductus_app SELECT faculty_rule_version',
    'ductus_app SELECT work_language_override',
    'ductus_app SELECT work_accommodation',
    'ductus_app SELECT notice_read',
    'ductus_app SELECT branding'
  ],
  'besides the owner only ductus_app holds a privilege on an institution table, and only SELECT'
);
SELECT bag_eq(
  $$ SELECT a.attname::text FROM pg_attribute a
     WHERE a.attrelid = 'institution.course_enrollment_code'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT has_column_privilege('ductus_app', a.attrelid, a.attnum, 'SELECT') $$,
  ARRAY['code_hash'],
  'ductus_app may read every column of an enrolment code except its hash'
);
SELECT bag_eq(
  $$ SELECT tablename || ': ' || policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',')
     FROM pg_policies WHERE schemaname = 'institution' $$,
  ARRAY[
    'institution_settings: institution_settings_owner ALL to ductus_identity',
    'institution_settings: institution_settings_read SELECT to ductus_app',
    'institution_role: institution_role_owner ALL to ductus_identity',
    'institution_role: institution_role_read SELECT to ductus_app',
    'course: course_owner ALL to ductus_identity',
    'course: course_read SELECT to ductus_app',
    'course_enrollment_code: course_enrollment_code_owner ALL to ductus_identity',
    'course_enrollment_code: course_enrollment_code_read SELECT to ductus_app',
    'course_member: course_member_owner ALL to ductus_identity',
    'course_member: course_member_read SELECT to ductus_app',
    'enrollment_attempt: enrollment_attempt_owner ALL to ductus_identity',
    'assignment: assignment_owner ALL to ductus_identity',
    'assignment: assignment_read SELECT to ductus_app',
    'assignment_version: assignment_version_owner ALL to ductus_identity',
    'assignment_version: assignment_version_read SELECT to ductus_app',
    'notice_acknowledgment: notice_acknowledgment_owner ALL to ductus_identity',
    'notice_acknowledgment: notice_acknowledgment_read SELECT to ductus_app',
    'faculty_work_rule: faculty_work_rule_owner ALL to ductus_identity',
    'mentorship: mentorship_owner ALL to ductus_identity',
    'mentorship: mentorship_read SELECT to ductus_app',
    'mentor_note: mentor_note_owner ALL to ductus_identity',
    'mentor_working_style: mentor_working_style_owner ALL to ductus_identity',
    'course_copy_request: course_copy_request_owner ALL to ductus_identity',
    'mentor_note: mentor_note_read SELECT to ductus_app',
    'notification: notification_owner ALL to ductus_identity',
    'notification_muted_kinds: notification_muted_kinds_owner ALL to ductus_identity',
    'push_subscription: push_subscription_owner ALL to ductus_identity',
    'push_preference: push_preference_owner ALL to ductus_identity',
    'push_delivery: push_delivery_owner ALL to ductus_identity',
    'course_holder: course_holder_owner ALL to ductus_identity',
    'course_holder: course_holder_read SELECT to ductus_app',
    'course_assistant: course_assistant_owner ALL to ductus_identity',
    'seminar_group: seminar_group_owner ALL to ductus_identity',
    'seminar_group: seminar_group_read SELECT to ductus_app',
    'seminar_group_teacher: seminar_group_teacher_owner ALL to ductus_identity',
    'seminar_group_teacher: seminar_group_teacher_read SELECT to ductus_app',
    'seminar_group_member: seminar_group_member_owner ALL to ductus_identity',
    'seminar_group_member: seminar_group_member_read SELECT to ductus_app',
    'course_editor: course_editor_owner ALL to ductus_identity',
    'course_editor: course_editor_read SELECT to ductus_app',
    'team_substitution: team_substitution_owner ALL to ductus_identity',
    'team_substitution: team_substitution_read SELECT to ductus_app',
    'work_grant: work_grant_owner ALL to ductus_identity',
    'work_grant: work_grant_read SELECT to ductus_app',
    'mentorship_request: mentorship_request_owner ALL to ductus_identity',
    'mentorship_request: mentorship_request_read SELECT to ductus_app',
    'faculty_rule_version: faculty_rule_version_owner ALL to ductus_identity',
    'faculty_rule_version: faculty_rule_version_read SELECT to ductus_app',
    -- SRV-ED-ROK-FAKULTETA: no ductus_app policy; only definers read and write (314).
    'faculty_exam_term: faculty_exam_term_owner ALL to ductus_identity',
    'faculty_exam_term_proposal: faculty_exam_term_proposal_owner ALL to ductus_identity',
    'course_ductura_rollout: course_ductura_rollout_owner ALL to ductus_identity',
    'origin_threshold: origin_threshold_owner ALL to ductus_identity',
    'course_origin_kinds: course_origin_kinds_owner ALL to ductus_identity',
    'work_language_override: work_language_override_owner ALL to ductus_identity',
    'work_language_override: work_language_override_read SELECT to ductus_app',
    'work_accommodation: work_accommodation_owner ALL to ductus_identity',
    'work_accommodation: work_accommodation_read SELECT to ductus_app',
    'notice_read: notice_read_owner ALL to ductus_identity',
    'notice_read: notice_read_read SELECT to ductus_app',
    'work_source: work_source_owner ALL to ductus_identity',
    'course_required_source: course_required_source_owner ALL to ductus_identity',
    'source_proof_request: source_proof_request_owner ALL to ductus_identity',
    'work_literature_seen: work_literature_seen_owner ALL to ductus_identity',
    'source_note: source_note_owner ALL to ductus_identity',
    'source_check: source_check_owner ALL to ductus_identity',
    -- SRV-PDF-CITAC: the annotations of a source, only the student of the work (341-source-annotations.sql).
    'source_annotation: source_annotation_owner ALL to ductus_identity',
    -- SRV-KALENDAR-VEZA: the token hash of a student's calendar feed, only through the RPCs (343-student-calendar-feed.sql).
    'student_calendar_feed: student_calendar_feed_owner ALL to ductus_identity',
    -- SRV-PRAVILA-FAKULTETA: the student's choice of rules for a work, only through the RPCs (346-work-rules-choice.sql).
    'work_rules_choice: work_rules_choice_owner ALL to ductus_identity',
    -- FAK-4-SRV: the student's choice of a citation style, only through the RPCs (566-work-chosen-citation-style.sql).
    'work_citation_style_choice: work_citation_style_choice_owner ALL to ductus_identity',
    -- SRV-RAD-PROFIL-MIGRACIJA: the data and profile of a student's work, only through the RPCs (385-work-profile.sql).
    'work_profile: work_profile_owner ALL to ductus_identity',
    -- POST-SRV-PREDLOSCI-KOMENTARA: a teacher's feedback snippets, only through the RPCs (351-feedback-snippet.sql).
    'feedback_snippet: feedback_snippet_owner ALL to ductus_identity',
    -- SRV-LEKTA-ZAHTJEV-USTANOVE: Lekta's waiting list and its daily quota, only through the RPCs (352-lekta-faculty-request.sql).
    'lekta_faculty_request: lekta_faculty_request_owner ALL to ductus_identity',
    'lekta_faculty_request_quota: lekta_faculty_request_quota_owner ALL to ductus_identity',
    -- LM-POPRAVI-SRV: Lekta's repair in the editor, only through the RPCs (418-lekta-editor-repair.sql).
    'lekta_editor_repair: lekta_editor_repair_owner ALL to ductus_identity',
    'work_attachment: work_attachment_owner ALL to ductus_identity',
    'work_attachment_blur: work_attachment_blur_owner ALL to ductus_identity',
    'work_attachment_origin: work_attachment_origin_owner ALL to ductus_identity',
    'research_attachment: research_attachment_owner ALL to ductus_identity',
    'research_attachment_version: research_attachment_version_owner ALL to ductus_identity',
    -- PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work and their versions, only through the RPCs (408-work-drawing.sql).
    'work_drawing: work_drawing_owner ALL to ductus_identity',
    'work_drawing_version: work_drawing_version_owner ALL to ductus_identity',
    'source_proof: source_proof_owner ALL to ductus_identity',
    'deadline_extension: deadline_extension_owner ALL to ductus_identity',
    'late_submission_exception: late_submission_exception_owner ALL to ductus_identity',
    'merlin_package: merlin_package_owner ALL to ductus_identity',
    'merlin_package_download: merlin_package_download_owner ALL to ductus_identity',
    'consultation_slot: consultation_slot_owner ALL to ductus_identity',
    'work_milestone: work_milestone_owner ALL to ductus_identity',
    'work_milestone_deadline: work_milestone_deadline_owner ALL to ductus_identity',
    'work_milestone_progress: work_milestone_progress_owner ALL to ductus_identity',
    'work_milestone_event: work_milestone_event_owner ALL to ductus_identity',
    'milestone_template_version: milestone_template_version_owner ALL to ductus_identity',
    'assignment_rubric_version: assignment_rubric_version_owner ALL to ductus_identity',
    'assignment_similarity_setting: assignment_similarity_setting_owner ALL to ductus_identity',
    'assignment_rubric_change: assignment_rubric_change_owner ALL to ductus_identity',
    'assignment_late_rule_change: assignment_late_rule_change_owner ALL to ductus_identity',
    'assignment_source_rule_change: assignment_source_rule_change_owner ALL to ductus_identity',
    'work_template_version: work_template_version_owner ALL to ductus_identity',
    'assignment_template_pin: assignment_template_pin_owner ALL to ductus_identity',
    'assignment_template_pin_change: assignment_template_pin_change_owner ALL to ductus_identity',
    'faculty_unit: faculty_unit_owner ALL to ductus_identity',
    'rules_profile: rules_profile_owner ALL to ductus_identity',
    'input_rhythm_unit_setting: input_rhythm_unit_setting_owner ALL to ductus_identity',
    'retention_rule: retention_rule_owner ALL to ductus_identity',
    'faculty_ai_record: faculty_ai_record_owner ALL to ductus_identity',
    'faculty_ai_record_check: faculty_ai_record_check_owner ALL to ductus_identity',
    'submission_withdrawal_setting: submission_withdrawal_setting_owner ALL to ductus_identity',
    'work_interview: work_interview_owner ALL to ductus_identity',
    'work_interview_question: work_interview_question_owner ALL to ductus_identity',
    'work_interview_explanation: work_interview_explanation_owner ALL to ductus_identity',
    'work_interview_note: work_interview_note_owner ALL to ductus_identity',
    'thesis_form: thesis_form_owner ALL to ductus_identity',
    'thesis_setting: thesis_setting_owner ALL to ductus_identity',
    'work_thesis_form_event: work_thesis_form_event_owner ALL to ductus_identity',
    'work_mentor_consent_event: work_mentor_consent_event_owner ALL to ductus_identity',
    'work_thesis_stage_event: work_thesis_stage_event_owner ALL to ductus_identity',
    'mentorship_opening: mentorship_opening_owner ALL to ductus_identity',
    'work_thesis_topic_version: work_thesis_topic_version_owner ALL to ductus_identity',
    'work_thesis_topic_decision: work_thesis_topic_decision_owner ALL to ductus_identity',
    'work_thesis_committee_change: work_thesis_committee_change_owner ALL to ductus_identity',
    'work_thesis_committee_member: work_thesis_committee_member_owner ALL to ductus_identity',
    'practice_placement: practice_placement_owner ALL to ductus_identity',
    'practice_entry: practice_entry_owner ALL to ductus_identity',
    'practice_signoff: practice_signoff_owner ALL to ductus_identity',
    'assignment_team_setting: assignment_team_setting_owner ALL to ductus_identity',
    'work_team: work_team_owner ALL to ductus_identity',
    'work_team_member_event: work_team_member_event_owner ALL to ductus_identity',
    -- TIM-ROK-IZNIMKA-SRV: a work team's deadline grants, only through the RPCs (356-team-deadline-grant.sql).
    'team_deadline_grant: team_deadline_grant_owner ALL to ductus_identity',
    'work_team_document: work_team_document_owner ALL to ductus_identity',
    'work_team_document_change: work_team_document_change_owner ALL to ductus_identity',
    'peer_review_round: peer_review_round_owner ALL to ductus_identity',
    'peer_review_allocation: peer_review_allocation_owner ALL to ductus_identity',
    'peer_review: peer_review_owner ALL to ductus_identity',
    'peer_review_attempt: peer_review_attempt_owner ALL to ductus_identity',
    'peer_review_decision: peer_review_decision_owner ALL to ductus_identity',
    'peer_review_response: peer_review_response_owner ALL to ductus_identity',
    'peer_review_calibration_sample: peer_review_calibration_sample_owner ALL to ductus_identity',
    'peer_review_calibration_rating: peer_review_calibration_rating_owner ALL to ductus_identity',
    'peer_review_usefulness: peer_review_usefulness_owner ALL to ductus_identity',
    'peer_review_withdrawal: peer_review_withdrawal_owner ALL to ductus_identity',
    'questionnaire: questionnaire_owner ALL to ductus_identity',
    'questionnaire_question: questionnaire_question_owner ALL to ductus_identity',
    'questionnaire_response: questionnaire_response_owner ALL to ductus_identity',
    'questionnaire_answer: questionnaire_answer_owner ALL to ductus_identity',
    'questionnaire_participation: questionnaire_participation_owner ALL to ductus_identity',
    'qual_material: qual_material_owner ALL to ductus_identity',
    'qual_code: qual_code_owner ALL to ductus_identity',
    'qual_segment: qual_segment_owner ALL to ductus_identity',
    'assignment_code_tests: assignment_code_tests_owner ALL to ductus_identity',
    'course_assistant_setting: course_assistant_setting_owner ALL to ductus_identity',
    'course_analytics_setting: course_analytics_setting_owner ALL to ductus_identity',
    'course_profile: course_profile_owner ALL to ductus_identity',
    'course_teaching_hours: course_teaching_hours_owner ALL to ductus_identity',
    'course_assessment: course_assessment_owner ALL to ductus_identity',
    'course_assessment_element: course_assessment_element_owner ALL to ductus_identity',
    'course_grade_band: course_grade_band_owner ALL to ductus_identity',
    'course_syllabus: course_syllabus_owner ALL to ductus_identity',
    'course_week: course_week_owner ALL to ductus_identity',
    'course_week_material: course_week_material_owner ALL to ductus_identity',
    'course_week_assignment: course_week_assignment_owner ALL to ductus_identity',
    'course_announcement: course_announcement_owner ALL to ductus_identity',
    'conversation: conversation_owner ALL to ductus_identity',
    'conversation_member: conversation_member_owner ALL to ductus_identity',
    'conversation_message: conversation_message_owner ALL to ductus_identity',
    'conversation_read: conversation_read_owner ALL to ductus_identity',
    -- POST-SRV-PORUKE-UTISAJ: the owner role reads every state and writes only the session's own (403).
    'conversation_member_setting: conversation_member_setting_read SELECT to ductus_identity',
    'conversation_member_setting: conversation_member_setting_insert INSERT to ductus_identity',
    'conversation_member_setting: conversation_member_setting_update UPDATE to ductus_identity',
    -- POST-SRV-ODSUTNOST: the away notes shown, only through the definers (410).
    'conversation_away_notice: conversation_away_notice_owner ALL to ductus_identity',
    'mentorship_transfer: mentorship_transfer_owner ALL to ductus_identity',
    'mentorship_transfer_item: mentorship_transfer_item_owner ALL to ductus_identity',
    'mentor_substitution: mentor_substitution_owner ALL to ductus_identity',
    'institution_announcement: institution_announcement_owner ALL to ductus_identity',
    'notification_digest: notification_digest_owner ALL to ductus_identity',
    'person_offboarding: person_offboarding_owner ALL to ductus_identity',
    'isvu_grade_export: isvu_grade_export_owner ALL to ductus_identity',
    'lti_launch: lti_launch_owner ALL to ductus_identity',
    'lti_account_link: lti_account_link_owner ALL to ductus_identity',
    'lti_resource_link: lti_resource_link_owner ALL to ductus_identity',
    'roster_import: roster_import_owner ALL to ductus_identity',
    'roster_import_entry: roster_import_entry_owner ALL to ductus_identity',
    'teacher_import: teacher_import_owner ALL to ductus_identity',
    'teacher_import_entry: teacher_import_entry_owner ALL to ductus_identity',
    'teacher_candidate: teacher_candidate_owner ALL to ductus_identity',
    'assignment_group: assignment_group_owner ALL to ductus_identity',
    'branding: branding_owner ALL to ductus_identity',
    'branding: branding_read SELECT to ductus_app',
    -- PROC-DODATAK-SRV: owner only, no policy for ductus_app (326-addin-link.sql).
    'addin_link: addin_link_owner ALL to ductus_identity',
    'addin_record: addin_record_owner ALL to ductus_identity',
    -- AI-RAZINE-FAKULTET-SRV: owner only, no policy for ductus_app (421-faculty-ai-level.sql).
    'ai_level: ai_level_owner ALL to ductus_identity',
    -- NF-S-PRODULJ-SRV: owner only, no policy for ductus_app (328-deadline-request.sql).
    'deadline_request: deadline_request_owner ALL to ductus_identity',
    -- SRV-STU-PLAN: owner only, no policy for ductus_app (359-student-task-plan.sql).
    'student_task_plan: student_task_plan_session_owner ALL to ductus_identity',
    'repository_details: repository_details_session_owner ALL to ductus_identity',
    -- ARH-C1: owner only, no policy for ductus_app (436-request-key.sql).
    'request_key: request_key_owner ALL to ductus_identity'
  ],
  'policies: the owner on every table and ductus_app for SELECT on its readable tables'
);
-- A version is immutable by its triggers, one of a mentorship's assignment
-- stays within the faculty's rule, an administrator comes and goes only
-- through the operator procedure (DAN-525), and a grant is bound to its rows
-- on insert (DAN-379); losing one must change this list.
SELECT bag_eq(
  $$ SELECT c.relname || ': ' || t.tgname || ' ' || t.tgtype::text || ' ' || t.tgenabled::text
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = 'institution'::regnamespace AND NOT t.tgisinternal $$,
  ARRAY['assignment: assignment_notice_immutable 19 O',
        'assignment: assignment_practice_immutable 19 O', 'assignment: assignment_setup_immutable 19 O',
        'assignment: assignment_config_pin 23 O',
        'assignment_version: assignment_version_immutable 27 O', 'assignment_version: assignment_version_no_truncate 34 O',
        'assignment_version: assignment_version_mentorship_rule 7 O', 'assignment_version: assignment_version_notify 5 O',
        'assignment_version: assignment_version_institution_fill 7 O',
        'assignment_version: assignment_version_work_language 7 O',
        'assignment_version: assignment_version_work_language_offered 7 O',
        'assignment_version: assignment_version_default_language 7 O',
        'assignment_version: assignment_version_purpose_catalog 7 O',
        'assignment_version: assignment_version_link_faculty_rule 7 O',
        'assignment_version: assignment_version_link_ai_record 7 O',
        'faculty_ai_record: faculty_ai_record_append_only 27 O', 'faculty_ai_record: faculty_ai_record_no_truncate 34 O',
        'faculty_ai_record_check: faculty_ai_record_check_append_only 27 O',
        'faculty_ai_record_check: faculty_ai_record_check_no_truncate 34 O',
        'course_enrollment_code: course_enrollment_code_institution_fill 7 O',
        'work_milestone_event: work_milestone_event_append_only 27 O', 'work_milestone_event: work_milestone_event_no_truncate 34 O',
        'thesis_form: thesis_form_append_only 27 O', 'thesis_form: thesis_form_no_truncate 34 O',
        'thesis_setting: thesis_setting_append_only 27 O', 'thesis_setting: thesis_setting_no_truncate 34 O',
        'work_thesis_form_event: work_thesis_form_event_append_only 27 O', 'work_thesis_form_event: work_thesis_form_event_no_truncate 34 O',
        'work_mentor_consent_event: work_mentor_consent_event_append_only 27 O', 'work_mentor_consent_event: work_mentor_consent_event_no_truncate 34 O',
        'work_thesis_stage_event: work_thesis_stage_event_append_only 27 O', 'work_thesis_stage_event: work_thesis_stage_event_no_truncate 34 O',
        'assignment_rubric_version: assignment_rubric_version_immutable 27 O', 'assignment_rubric_version: assignment_rubric_version_no_truncate 34 O',
        'assignment_rubric_change: assignment_rubric_change_immutable 27 O', 'assignment_rubric_change: assignment_rubric_change_no_truncate 34 O',
        'assignment: assignment_late_rule_recorded 21 O',
        'source_check: source_check_immutable 27 O', 'source_check: source_check_no_truncate 34 O',
        'assignment_late_rule_change: assignment_late_rule_change_immutable 27 O', 'assignment_late_rule_change: assignment_late_rule_change_no_truncate 34 O',
        'assignment_source_rule_change: assignment_source_rule_change_immutable 27 O', 'assignment_source_rule_change: assignment_source_rule_change_no_truncate 34 O',
        'work_template_version: work_template_version_immutable 27 O', 'work_template_version: work_template_version_no_truncate 34 O',
        'assignment_template_pin: assignment_template_pin_frozen 19 O',
        'assignment_template_pin: assignment_template_pin_recorded 13 O',
        'assignment_template_pin_change: assignment_template_pin_change_immutable 27 O',
        'milestone_template_version: milestone_template_version_immutable 27 O', 'milestone_template_version: milestone_template_version_no_truncate 34 O',
        'assignment: assignment_apply_milestone_template 5 O',
        -- NAS-KOLEGIJ-SRV: no assignment on a course merged away (306-teacher-open-course.sql).
        'assignment: assignment_not_on_merged_course 7 O',
        -- PROC-DODATAK-SRV: a link changes only pending -> paired -> revoked, a record never (326-addin-link.sql).
        'addin_link: addin_link_guard 27 O', 'addin_link: addin_link_no_truncate 34 O',
        'addin_record: addin_record_append_only 27 O', 'addin_record: addin_record_no_truncate 34 O',
        -- AI-RAZINE-FAKULTET-SRV: a level keeps its mapping and is never deleted (421-faculty-ai-level.sql).
        'ai_level: ai_level_fixed 27 O', 'ai_level: ai_level_no_truncate 34 O',
        -- AI-RAZINE-KOLEGIJ-SRV: a course with a level has its policy; a new assignment takes its
        -- declaration_required (424-ai-level-course.sql).
        -- FAK-15-SRV: a course has a unit of its own institution (495-course-unit.sql).
        'course: course_unit 23 O',
        'course: course_ai_level 23 O', 'assignment: assignment_level_declaration 7 O',
        -- NF-S-PRODULJ-SRV: a request leaves pending once; only app.delete_deadline_requests (ductus_retention) removes it, TRUNCATE never (328-deadline-request.sql).
        'deadline_request: deadline_request_guard 27 O', 'deadline_request: deadline_request_no_truncate 34 O',
        -- STU-PRODUZENJE-ZAHTJEV: the trail of every request is written by a trigger, after the insert or the update (344-deadline-extension-request.sql).
        'deadline_request: deadline_request_trail 21 O',
        -- NF-S-PRODULJ-OBAV: the teachers are told of a new request, the student of a decision (365-notification-deadline-requests.sql).
        'deadline_request: deadline_request_notify 21 O',
        -- SRV-RAD-PROFIL-MIGRACIJA: a changed rules choice clears the export settings of the work, by any route (385-work-profile.sql).
        'work_rules_choice: work_rules_choice_clears_export 21 O',
        -- FAK-4-SRV: the student's choice of a citation style is append-only (566-work-chosen-citation-style.sql).
        'work_citation_style_choice: work_citation_style_choice_immutable 27 O',
        'work_citation_style_choice: work_citation_style_choice_no_truncate 34 O',
        'course_member: course_member_not_on_merged_course 7 O',
        'faculty_rule_version: faculty_rule_version_immutable 27 O', 'faculty_rule_version: faculty_rule_version_no_truncate 34 O',
        'faculty_rule_version: faculty_rule_version_has_event 5 O',
        'faculty_exam_term: faculty_exam_term_immutable 27 O', 'faculty_exam_term: faculty_exam_term_no_truncate 34 O',
        'faculty_exam_term: faculty_exam_term_parent 7 O',
        'course_ductura_rollout: course_ductura_rollout_immutable 27 O', 'course_ductura_rollout: course_ductura_rollout_no_truncate 34 O',
        'faculty_exam_term_proposal: faculty_exam_term_proposal_immutable 27 O',
        'faculty_exam_term_proposal: faculty_exam_term_proposal_no_truncate 34 O',
        'institution_role: institution_role_admin_appointed 5 O', 'institution_role: institution_role_admin_reappointed 17 O',
        'institution_role: institution_role_keeps_admin 17 O',
        -- PRISTUP-ROK-SRV: a lapsed open row is closed before a new one; an end date keeps an administrator with none (395-role-in-force.sql).
        'institution_role: institution_role_closes_lapsed 7 O', 'institution_role: institution_role_keeps_durable_admin 21 O',
        'notice_acknowledgment: notice_acknowledgment_fingerprint_immutable 19 O',
        'notice_acknowledgment: notice_acknowledgment_binding_fill 7 O',
        'notice_acknowledgment: notice_acknowledgment_binding_immutable 19 O',
        'work_grant: work_grant_binding_fill 23 O',
        'work_language_override: work_language_override_offered 23 O',
        'notice_read: notice_read_immutable 27 O', 'notice_read: notice_read_no_truncate 34 O',
        'work_attachment: work_attachment_immutable 27 O', 'work_attachment: work_attachment_no_truncate 34 O',
        'work_attachment_blur: work_attachment_blur_immutable 27 O', 'work_attachment_blur: work_attachment_blur_no_truncate 34 O',
        'work_attachment_origin: work_attachment_origin_immutable 27 O', 'work_attachment_origin: work_attachment_origin_no_truncate 34 O',
        'research_attachment: research_attachment_immutable 27 O', 'research_attachment: research_attachment_no_truncate 34 O',
        'research_attachment_version: research_attachment_version_immutable 27 O',
        'research_attachment_version: research_attachment_version_no_truncate 34 O',
        'work_drawing: work_drawing_immutable 27 O', 'work_drawing: work_drawing_no_truncate 34 O',
        'work_drawing_version: work_drawing_version_immutable 27 O',
        'work_drawing_version: work_drawing_version_no_truncate 34 O',
        'deadline_extension: deadline_extension_immutable 27 O', 'deadline_extension: deadline_extension_no_truncate 34 O',
        'late_submission_exception: late_submission_exception_immutable 27 O', 'late_submission_exception: late_submission_exception_no_truncate 34 O',
        'merlin_package: merlin_package_guard 27 O', 'merlin_package: merlin_package_no_truncate 34 O',
        'merlin_package: merlin_package_practice 7 O',
        'merlin_package_download: merlin_package_download_immutable 27 O',
        'merlin_package_download: merlin_package_download_no_truncate 34 O',
        'submission_withdrawal_setting: submission_withdrawal_setting_immutable 27 O',
        'submission_withdrawal_setting: submission_withdrawal_setting_no_truncate 34 O',
        'work_thesis_topic_version: work_thesis_topic_version_append_only 27 O', 'work_thesis_topic_version: work_thesis_topic_version_no_truncate 34 O',
        'work_thesis_topic_decision: work_thesis_topic_decision_append_only 27 O', 'work_thesis_topic_decision: work_thesis_topic_decision_no_truncate 34 O',
        'work_thesis_committee_change: work_thesis_committee_change_append_only 27 O', 'work_thesis_committee_change: work_thesis_committee_change_no_truncate 34 O',
        'work_thesis_committee_member: work_thesis_committee_member_append_only 27 O', 'work_thesis_committee_member: work_thesis_committee_member_no_truncate 34 O',
        'mentorship_opening: mentorship_opening_immutable 27 O', 'mentorship_opening: mentorship_opening_no_truncate 34 O',
        'consultation_slot: consultation_slot_notify_insert 5 O', 'consultation_slot: consultation_slot_notify_update 17 O',
        'practice_placement: practice_placement_append_only 27 O', 'practice_placement: practice_placement_no_truncate 34 O',
        'practice_entry: practice_entry_append_only 27 O', 'practice_entry: practice_entry_no_truncate 34 O',
        'practice_signoff: practice_signoff_append_only 27 O', 'practice_signoff: practice_signoff_no_truncate 34 O',
        'assignment_team_setting: assignment_team_setting_append_only 27 O', 'assignment_team_setting: assignment_team_setting_no_truncate 34 O',
        -- ANON-OCJENJIVANJE-SRV: no teams on an assignment graded anonymously (420-anonymous-grading.sql).
        'assignment_team_setting: assignment_team_setting_not_anonymous 7 O',
        'work_team: work_team_append_only 27 O', 'work_team: work_team_no_truncate 34 O',
        'work_team_member_event: work_team_member_event_append_only 27 O', 'work_team_member_event: work_team_member_event_no_truncate 34 O',
        'team_deadline_grant: team_deadline_grant_immutable 27 O', 'team_deadline_grant: team_deadline_grant_no_truncate 34 O',
        'work_team_document: work_team_document_append_only 27 O', 'work_team_document: work_team_document_no_truncate 34 O',
        'work_team_document_change: work_team_document_change_append_only 27 O', 'work_team_document_change: work_team_document_change_no_truncate 34 O',
        'peer_review_round: peer_review_round_append_only 27 O', 'peer_review_round: peer_review_round_no_truncate 34 O',
        -- ANON-OCJENJIVANJE-SRV: no round of peer review on an assignment graded anonymously (420-anonymous-grading.sql).
        'peer_review_round: peer_review_round_not_anonymous 7 O',
        'peer_review_allocation: peer_review_allocation_append_only 27 O', 'peer_review_allocation: peer_review_allocation_no_truncate 34 O',
        'peer_review: peer_review_append_only 27 O', 'peer_review: peer_review_no_truncate 34 O',
        'peer_review_attempt: peer_review_attempt_append_only 27 O', 'peer_review_attempt: peer_review_attempt_no_truncate 34 O',
        'peer_review_decision: peer_review_decision_append_only 27 O', 'peer_review_decision: peer_review_decision_no_truncate 34 O',
        'peer_review_response: peer_review_response_append_only 27 O', 'peer_review_response: peer_review_response_no_truncate 34 O',
        'peer_review_calibration_sample: peer_review_calibration_sample_append_only 27 O', 'peer_review_calibration_sample: peer_review_calibration_sample_no_truncate 34 O',
        'peer_review_calibration_rating: peer_review_calibration_rating_append_only 27 O', 'peer_review_calibration_rating: peer_review_calibration_rating_no_truncate 34 O',
        'peer_review_usefulness: peer_review_usefulness_append_only 27 O', 'peer_review_usefulness: peer_review_usefulness_no_truncate 34 O',
        'peer_review_withdrawal: peer_review_withdrawal_append_only 27 O', 'peer_review_withdrawal: peer_review_withdrawal_no_truncate 34 O',
        'questionnaire: questionnaire_guard 27 O', 'questionnaire: questionnaire_no_truncate 34 O',
        'questionnaire: questionnaire_notify_insert 5 O', 'questionnaire: questionnaire_notify_update 17 O',
        'mentorship_request: mentorship_request_notify 5 O',
        'questionnaire_question: questionnaire_question_guard 31 O', 'questionnaire_question: questionnaire_question_no_truncate 34 O',
        'questionnaire_response: questionnaire_response_append_only 27 O', 'questionnaire_response: questionnaire_response_no_truncate 34 O',
        'questionnaire_answer: questionnaire_answer_append_only 27 O', 'questionnaire_answer: questionnaire_answer_no_truncate 34 O',
        'questionnaire_participation: questionnaire_participation_append_only 27 O', 'questionnaire_participation: questionnaire_participation_no_truncate 34 O',
        'qual_material: qual_material_fixed 19 O', 'qual_material: qual_material_no_truncate 34 O',
        'qual_code: qual_code_guard 19 O', 'qual_code: qual_code_no_truncate 34 O',
        'qual_segment: qual_segment_fixed 19 O', 'qual_segment: qual_segment_no_truncate 34 O',
        'assignment_code_tests: assignment_code_tests_immutable 27 O', 'assignment_code_tests: assignment_code_tests_no_truncate 34 O',
        'roster_import: roster_import_fixed 27 O', 'roster_import: roster_import_no_truncate 34 O',
        'roster_import_entry: roster_import_entry_fixed 27 O', 'roster_import_entry: roster_import_entry_no_truncate 34 O',
        -- NF-A-UVOZ-NASTAVNIKA-SRV: an import changes only by its confirmation; entries and candidates never.
        'teacher_import: teacher_import_fixed 27 O', 'teacher_import: teacher_import_no_truncate 34 O',
        'teacher_import_entry: teacher_import_entry_fixed 27 O', 'teacher_import_entry: teacher_import_entry_no_truncate 34 O',
        'teacher_candidate: teacher_candidate_fixed 27 O', 'teacher_candidate: teacher_candidate_no_truncate 34 O',
        -- NF-N-OBJAVA-SRV: an announcement of a course is append-only.
        'course_announcement: course_announcement_append_only 27 O', 'course_announcement: course_announcement_no_truncate 34 O',
        -- PORUKE-SRV: a conversation, its members and its messages are append-only (the read mark changes).
        'conversation: conversation_append_only 27 O', 'conversation: conversation_no_truncate 34 O',
        'conversation_member: conversation_member_append_only 27 O', 'conversation_member: conversation_member_no_truncate 34 O',
        'conversation_message: conversation_message_append_only 27 O', 'conversation_message: conversation_message_no_truncate 34 O',
        -- POST-SRV-ODSUTNOST: a note shown is never changed or removed.
        'conversation_away_notice: conversation_away_notice_append_only 27 O', 'conversation_away_notice: conversation_away_notice_no_truncate 34 O',
        -- NF-A-MENTOR-PRIJENOS-SRV: a transfer and its items are append-only.
        'mentorship_transfer: mentorship_transfer_append_only 27 O', 'mentorship_transfer: mentorship_transfer_no_truncate 34 O',
        'mentorship_transfer_item: mentorship_transfer_item_append_only 27 O', 'mentorship_transfer_item: mentorship_transfer_item_no_truncate 34 O',
        -- NF-A-MENTOR-ZAMJENA-SRV: a substitution changes only by its decision and its early end.
        'mentor_substitution: mentor_substitution_fixed 27 O', 'mentor_substitution: mentor_substitution_no_truncate 34 O',
        -- NF-A-MENTOR-ZAMJENA-SRV: a new mentor or the end of a mentorship closes its substitutions for good.
        'mentorship: mentorship_closes_substitutions 17 O',
        -- NF-A-OBAVIJEST-SRV: an announcement to the institution is append-only.
        'institution_announcement: institution_announcement_append_only 27 O', 'institution_announcement: institution_announcement_no_truncate 34 O',
        -- POST-SRV-SAZETAK: a digest never changes.
        'notification_digest: notification_digest_fixed 19 O', 'notification_digest: notification_digest_no_truncate 34 O',
        -- PRISTUP-ODLAZAK-SRV: an offboarding is append-only.
        'person_offboarding: person_offboarding_append_only 27 O', 'person_offboarding: person_offboarding_no_truncate 34 O',
        -- NF-N-ISVU-OCJ-SRV: the export changes only by its one confirmation.
        'isvu_grade_export: isvu_grade_export_fixed 27 O', 'isvu_grade_export: isvu_grade_export_no_truncate 34 O',
        -- LTI13-SRV: a launch only moves forward and goes after a day; an account link never changes.
        'lti_launch: lti_launch_fixed 27 O', 'lti_launch: lti_launch_no_truncate 34 O',
        'lti_account_link: lti_account_link_fixed 27 O', 'lti_account_link: lti_account_link_no_truncate 34 O',
        -- SRV-PUSH: a delivery is queued by an AFTER INSERT row trigger on the notification (358-web-push.sql).
        'notification: notification_push_enqueue 5 O',
        'assignment_group: assignment_group_same_course 23 O',
        'work_milestone: work_milestone_keeps_versions 11 O'],
  'triggers: immutable versions, fingerprints and bindings, the bindings derived on insert, mentorship validation, the inherited purpose catalogue, transactional notification, the institution of the parent and the operator''s administrators, all enabled'
);
SELECT bag_eq(
  $$ SELECT rolname::text FROM pg_roles
     WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND has_schema_privilege(rolname, 'institution', 'USAGE')
     UNION ALL SELECT 'public' WHERE has_schema_privilege('public', 'institution', 'USAGE') $$,
  ARRAY['ductus_app', 'ductus_identity', 'ductus_migrator'],
  'only ductus_app, the owner role and the migrator can use the institution schema'
);
SELECT bag_eq(
  $$ SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
            || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
            || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
     FROM pg_proc p WHERE p.pronamespace = 'institution'::regnamespace $$,
  ARRAY[
    'is_plain_label(p_text text)',
    -- AI-RAZINE-FAKULTET-SRV: private helpers of the faculty's AI levels (421-faculty-ai-level.sql).
    'is_level_description(p_text text)', 'is_distinct_set(p_items text[])', 'ai_level_template()',
    'ai_level_admin_write(OUT institution_id uuid, OUT user_id uuid)',
    'ai_level_actor(p_roles text[], OUT institution_id uuid, OUT user_id uuid)', 'ai_level_fixed()',
    -- AI-RAZINE-KOLEGIJ-SRV: private helpers of a course's AI level (424-ai-level-course.sql).
    'course_ai_level(p_course institution.course, OUT ai_policy text, OUT declaration_required boolean)',
    'usable_ai_level_policy(p_key text)', 'course_ai_level_consistent()', 'assignment_level_declaration()',
    -- FAK-15-SRV: the unit of a course (495-course-unit.sql, 496-course-unit-set.sql).
    'course_unit() definer',
    'write_course_unit(p_course institution.course, p_unit_id text, p_by_university boolean, p_source_course_id uuid, p_actor_id uuid)',
    'admin_set_course_unit(p_course_id uuid, p_unit_id text, p_by_university boolean) definer app',
    'admin_carry_course_unit(p_source_course_id uuid, p_target_course_id uuid) definer app',
    'admin_units() definer app', 'admin_course_units(p_academic_year text) definer app',
    -- RITAM-ROK-SRV: the faculty's switch of the rhythm of typing (498-faculty-rhythm-switch.sql).
    'rhythm_off_by_unit(p_course_id uuid) definer', 'admin_rhythm_units() definer app',
    'admin_switch_rhythm_unit(p_unit_id text, p_enabled boolean) definer app',
    -- RITAM-ROK-SRV: how long the faculty keeps the works (499-faculty-retention-rule.sql).
    'retention_work_types()', 'is_retention_rule(p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text)',
    'admin_retention_rules() definer app', 'write_retention_rule(p_unit_id text, p_work_type text, p_rule jsonb)',
    'admin_set_retention_rule(p_unit_id text, p_work_type text, p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text) definer app',
    'admin_clear_retention_rule(p_unit_id text, p_work_type text) definer app',
    -- FAK-10-SRV: what a faculty writes about the use of AI (502-faculty-ai-record.sql).
    'is_plain_paragraph(p_text text, p_max integer)', 'is_faculty_ai_record(p_content jsonb)', 'link_assignment_ai_record() definer',
    'admin_faculty_ai_records() definer app', 'lock_faculty_ai_record(p_unit_id text)',
    'admin_publish_faculty_ai_record(p_unit_id text, p_expected integer, p_content jsonb) definer app',
    'admin_check_faculty_ai_record(p_unit_id text, p_version integer) definer app',
    'require_actor(OUT user_id uuid, OUT institution_id uuid)',
    'actor_has_role(p_role text) definer app',
    'actor_course_role(p_course_id uuid) definer app',
    'confirm_teacher_role(p_candidate_id uuid) definer app',
    'list_teacher_candidates() definer app',
    'create_course(p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text) definer app',
    'create_enrollment_code(p_course_id uuid, p_valid_until timestamp with time zone) definer app',
    'revoke_enrollment_code(p_course_id uuid) definer app',
    'enroll_with_code(p_code text, OUT outcome text, OUT enrolled_course_id uuid) definer app',
    'remove_student(p_course_id uuid, p_student_id uuid) definer app',
    'allow_student_return(p_course_id uuid, p_student_id uuid) definer app',
    'revoke_teacher_role(p_teacher_id uuid) definer app',
    'teachers_without_affiliation() definer app',
    'institution_overview() definer app',
    'teacher_roles() definer app',
    'institution_courses(p_academic_year text) definer app',
    'institution_academic_years() definer app',
    'ai_policy_rank(p_ai_policy text)',
    'is_assignment_content(p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean)',
    'is_assignment_content(p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_purpose_catalog_version integer)',
    'purpose_catalog_keys(p_version integer)',
    'refuse_change()',
    'actor_assignment_role(p_assignment_id uuid) definer app',
    'actor_course_ids(p_roles text[]) definer app',
    'actor_assignment_ids(p_roles text[]) definer app',
    'is_word_range(p_word_min integer, p_word_max integer)',
    'create_assignment(p_course_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer) definer app',
    'create_assignment(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer) definer app',
    'create_assignment(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer) definer app',
    'create_assignment(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean) definer app',
    'create_assignment(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean, p_external_tools_allowed boolean, p_ai_summary_only boolean) definer app',
    'assignment_grade_state(p_assignment_id uuid) app',
    'refuse_assignment_practice_change()',
    'refuse_assignment_setup_change()',
    'pin_assignment_config() definer',
    'link_assignment_rule_version() definer',
    'refuse_practice_merlin_package()',
    'publish_assignment_version(p_assignment_id uuid, p_expected_version integer, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_document_kind text) definer app',
    'acknowledge_notice(p_assignment_id uuid, p_version_no integer, p_template_version integer) definer app',
    'notice_fingerprint(p_template_version integer, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_word_min integer, p_word_max integer)',
    'refuse_acknowledgment_change()',
    'notice_acknowledgment_binding_fill()',
    'has_acknowledged_current(p_assignment_id uuid) definer app',
    'has_left(p_user_id uuid)',
    'folded_name(p_value text)',
    'list_teacher_courses() app',
    'actor_mentorship_role(p_mentorship_id uuid) definer app',
    'create_mentor_note(p_mentorship_id uuid, p_body text) definer app',
    'set_mentor_working_style(p_body text) definer app',
    'read_mentor_working_style(p_mentor_id uuid) definer app',
    'check_mentorship_version() definer',
    'assignment_version_institution_fill()',
    'course_enrollment_code_institution_fill()',
    'notify_assignment_version() definer',
      'notify_published_comment() definer',
    'require_course_teacher(p_course_id uuid, OUT user_id uuid, OUT institution_id uuid)',
    'require_legal_hold_admin(OUT user_id uuid, OUT institution_id uuid)',
    'is_confirmed_teacher(p_user_id uuid, p_course_id uuid)',
    'set_course_holder(p_course_id uuid, p_holder_id uuid) definer app',
    'hand_over_course(p_course_id uuid, p_holder_id uuid, p_expected_holder_id uuid) definer app',
    'create_seminar_group(p_course_id uuid, p_name text) definer app',
    'assign_group_teacher(p_group_id uuid, p_teacher_id uuid) definer app',
    'assign_group_student(p_group_id uuid, p_student_id uuid) definer app',
    'end_group_assignment(p_group_id uuid, p_user_id uuid) definer app',
    'actor_group_access(p_course_id uuid)',
    'require_group_manager(p_course_id uuid, p_collaborator boolean, OUT user_id uuid, OUT institution_id uuid)',
    'course_groups(p_course_id uuid) definer app',
    'read_teaching_team(p_course_id uuid) definer app',
    'read_teaching_team_view(p_course_id uuid) definer app',
    'read_teaching_team_candidates(p_course_id uuid) definer app',
    'lock_teaching_team(p_course_id uuid, OUT user_id uuid, OUT institution_id uuid)',
    'check_teaching_member_ids(p_ids uuid[])',
    'replace_course_assistants(p_course_id uuid, p_assistant_ids uuid[]) definer app',
    'replace_teaching_group_members(p_course_id uuid, p_group_id uuid, p_assistant_ids uuid[], p_student_ids uuid[]) definer app',
    'can(p_action text, p_document_id text) definer app',
    'actor_group_student(p_course_id uuid, p_student_id uuid)',
    'actor_group_work(p_assignment_id uuid, p_student_id uuid)',
    'actor_course_work(p_assignment_id uuid, p_student_id uuid)',
    -- ARH-S8b: the same boundary for a named teacher, and the open works of the two policies (435-work-relation-on-reads.sql).
    'user_group_student(p_user uuid, p_course_id uuid, p_student_id uuid)',
    'user_group_work(p_user uuid, p_assignment_id uuid, p_student_id uuid)',
    'open_course_teacher(p_user uuid, p_course_id uuid)', 'user_course_documents(p_user uuid, p_course_id uuid)',
    'user_course_work(p_user uuid, p_assignment_id uuid, p_student_id uuid)',
    'actor_open_work_keys() definer app',
    'is_course_team_member(p_user_id uuid, p_course_id uuid)',
    'is_course_team_teacher(p_user_id uuid, p_course_id uuid)',
    'set_course_editor(p_course_id uuid, p_editor_id uuid) definer app',
    'end_course_editor(p_course_id uuid) definer app',
    'set_team_substitution(p_course_id uuid, p_absent_id uuid, p_substitute_id uuid, p_valid_to timestamp with time zone) definer app',
    'end_team_substitution(p_substitution_id uuid) definer app',
    'team_notification_recipients(p_course_id uuid, p_student_id uuid)',
    'is_grant_action_set(p_actions text[])',
    'work_relation(p_user_id uuid, p_assignment_id uuid)',
    'grant_work_access(p_assignment_id uuid, p_student_id uuid, p_grantee_id uuid, p_kind text, p_actions text[], p_valid_from timestamp with time zone, p_valid_to timestamp with time zone) definer app',
    'revoke_work_access(p_grant_id uuid) definer app',
    'grant_can(p_action text, p_document_id text) definer app',
    'work_grant_binding_fill()',
    'lock_teacher_role(p_user_id uuid)',
    'request_mentorship(p_teacher_id uuid, p_work_type text) definer app',
    'withdraw_mentorship_request(p_request_id uuid) definer app',
    'approve_mentorship_request(p_request_id uuid) definer app',
    'decline_mentorship_request(p_request_id uuid, p_reason text) definer app',
    'refuse_rule_version_change()',
    'check_rule_version_event() definer',
    'publish_faculty_rule_version(p_work_type text, p_expected_version integer, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean) definer app',
    'require_admin_request(p_user_id uuid, p_request_ref text)',
    'appoint_institution_admin(p_user_id uuid, p_request_ref text)',
    'revoke_institution_admin(p_user_id uuid, p_request_ref text)',
    'check_admin_appointment() definer',
    'check_last_admin() definer',
    -- PRISTUP-ROK-SRV: the one predicate of a role in force and the triggers of an end date (395-role-in-force.sql).
    'role_in_force(r institution.institution_role)',
    'close_lapsed_role() definer',
    'check_durable_admin() definer',
    'is_work_language(p_language text)',
    'assignment_version_work_language() definer',
    'work_language_offered(p_assignment_id uuid, p_language text) definer',
    'work_language_offered_check() definer',
    'assignment_version_config_language() definer',
    'assignment_version_purpose_catalog() definer',
    'lock_assignment_teacher(p_assignment_id uuid)',
    'lock_assignment_student(p_assignment_id uuid, p_student_id uuid)',
    'set_assignment_work_language(p_assignment_id uuid, p_expected_version integer, p_work_language text) definer app',
    'work_language(p_assignment_id uuid, p_student_id uuid) definer app',
    'set_work_language(p_assignment_id uuid, p_student_id uuid, p_work_language text) definer app',
    'work_accommodation(p_assignment_id uuid, p_student_id uuid) definer app',
    'set_work_accommodation(p_assignment_id uuid, p_marked boolean) definer app',
    -- NF-PRAVEDNOST (Ductus#2064): the kinds of the mark; cells in 335-work-accommodation-kinds.sql.
    'accommodation_kinds_in_order(p_kinds text[])',
    'accommodation_kinds_valid(p_kinds text[])',
    'work_accommodation_kinds(p_assignment_id uuid, p_student_id uuid) definer app',
    'set_work_accommodation_kinds(p_assignment_id uuid, p_marked boolean, p_kinds text[]) definer app',
    'check_admin_event_actor() definer',
    'admin_appoint_admin(p_user_id uuid) definer app',
    'refuse_notice_read_change()',
    'mark_notice_read(p_assignment_id uuid) definer app',
    'student_assignments() definer app',
    -- SRV-MOJI-ZADACI-NAPREDAK (Ductus#2063): the progress of the caller's own works.
    'student_assignment_progress() definer app',
    -- NF-S-ARHIVA-SRV (Ductus#2071): the caller's own works, also of a course left (348).
    'student_archive() definer app',
    -- INT-31 (Ductus#2055): the assignments of the open mentorships of the caller.
    'student_mentored_assignments() definer app',
    -- SRV-STUDENT-KOLEGIJI (Ductus#2063): the caller's open student memberships, with or without an assignment.
    'student_enrollments() definer app',
    -- FUN-ROKOVI-LJUSKA-SRV (Ductus#2063): the caller's nearest deadlines for the shell.
    'upcoming_deadlines(p_limit integer) definer app',
    -- SRV-TEMPO-PISANJA-RUTA (Ductus#2071): the caller's writing pace on one assignment (343).
    'student_writing_pace(p_assignment_id uuid) definer app',
    -- SRV-STU-PLAN: the caller's own plan of steps for one assignment, and its write (359).
    'student_task_plan(p_assignment_id uuid) definer app',
    'set_student_task_plan(p_assignment_id uuid, p_expected_version bigint, p_steps jsonb) definer app',
    -- PLAN-MENTORSTVO: the word range and the deadline the automatic plan is worked out from (510).
    'student_task_plan_basis(p_assignment_id uuid) definer app',
    'is_task_plan_day(p_day text)',
    'is_task_plan_steps(p_value jsonb)',
    -- F4-STU-R08-SRV: whether the caller's assignment differs from its bound faculty rule version.
    'student_assignment_differs_from_faculty_rule(p_assignment_id uuid) definer app',
    -- SRV-ED-PRAVA-STUDENT: a student of the institution reads its faculty rules (311).
    'actor_reads_faculty_rules_as_student() definer app',
    'student_faculty_rule_versions() definer app',
    -- SRV-ED-ROK-FAKULTETA: the faculty's exam terms, entered by its administrator (314).
    'is_exam_term_name(p_name text)',
    'is_exam_term_source(p_url text)',
    'guard_exam_term_change()',
    'require_exam_term_admin(OUT user_id uuid, OUT institution_id uuid) definer',
    'faculty_exam_terms() definer app',
    'add_faculty_exam_term(p_name text, p_starts_on date, p_source_url text) definer app',
    'withdraw_faculty_exam_term(p_term_id uuid) definer app',
    'student_nearest_faculty_exam_term() definer app',
    -- SRV-ROK-V2: periods with an end and a kind, written windows, the student's view on a day (315).
    'is_exam_term_note(p_note text)',
    'guard_exam_term_parent()',
    'faculty_exam_terms_v2() definer app',
    'add_faculty_exam_term_v2(p_name text, p_starts_on date, p_ends_on date, p_kind text, p_granularity text, p_parent_id uuid, p_scope_note text, p_source_url text) definer app',
    'zagreb_day(p_at timestamp with time zone)',
    'exam_terms_on(p_day date)',
    'student_faculty_exam_terms_v2() definer app',
    -- SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: the day submission of a course goes through Ductura (420).
    'guard_course_rollout_change()',
    'course_rollout_state(p_starts_on date, p_ends_on date, p_today date)',
    'course_rollouts() definer app',
    'set_course_rollout(p_course_id uuid, p_starts_on date, p_ends_on date, p_exam_term_id uuid) definer app',
    'clear_course_rollout(p_course_id uuid) definer app',
    'course_analytics_view(p_course_id uuid)',
    'assignment_analytics_shown(p_assignment_id uuid, p_kind text)',
    'require_analytics_shown(p_assignment_id uuid, p_kind text)',
    -- SRV-ROK-PRIJEDLOZI: proposals loaded from a calendar document and confirmed or rejected (317).
    'is_exam_term_tool(p_tool text)',
    'guard_exam_term_proposal_change()',
    'exam_term_proposal_rows(p_terms jsonb)',
    'load_faculty_exam_term_proposals(p_tool text, p_terms jsonb) definer app',
    'faculty_exam_term_proposals() definer app',
    'confirm_faculty_exam_term_proposal(p_proposal_id uuid) definer app',
    'reject_faculty_exam_term_proposal(p_proposal_id uuid) definer app',
    'admin_create_course(p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid, p_ai_level_key text) definer app',
    -- NAS-KOLEGIJ-SRV (Ductus#2063): a teacher opens a course as a fallback; the administrator keeps or merges it.
    'course_label_key(p_name text)',
    'lock_admin_role()',
    'refuse_merged_course_assignment() definer',
    'refuse_merged_course_member() definer',
    'teacher_open_course(p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text) definer app',
    'admin_teacher_courses() definer app',
    'admin_resolve_teacher_course(p_course_id uuid, p_resolution text, p_target_course_id uuid) definer app',
    -- NF-A-NOVA-GODINA-SRV (Ductus#2064, c.7606102037): the one read of opening an academic year.
    'admin_year_opening_preview(p_academic_year text) definer app',
    'work_source_record_valid(p_id uuid, p_record jsonb)',
    'work_source_record_v5_valid(p_id uuid, p_record jsonb)',
    'work_source_type_first_four(p_record jsonb)',
    'source_notes(p_document_id text, p_source_id uuid, p_method text, p_note_id uuid, p_fields jsonb) definer app',
    'source_annotations(p_document_id text, p_source_id uuid, p_method text, p_annotation_id uuid, p_fields jsonb) definer app',
    'source_annotation_json(a institution.source_annotation)',
    'source_annotation_input_valid(p_fields jsonb)',
    -- SRV-KALENDAR-VEZA: the caller's calendar feed; the public read has no session (343-student-calendar-feed.sql).
    'calendar_feed_state() definer app',
    'calendar_feed_rotate(p_token_sha256 bytea) definer app',
    -- STE-KAL-1-SRV: the same link for chosen courses (511-calendar-feed-courses.sql).
    'calendar_feed_rotate_courses(p_token_sha256 bytea, p_course_ids uuid[]) definer app',
    'calendar_feed_revoke() definer app',
    'calendar_feed_events(p_token_sha256 bytea) definer app',
    -- SRV-PRAVILA-FAKULTETA: the student's choice of rules for a work (346-work-rules-choice.sql).
    'work_rules_choice_of(p_assignment_id uuid) definer app',
    'rules_student_of(p_assignment_id uuid, p_user_id uuid)',
    'work_rules_of(p_assignment_id uuid, p_principal_id uuid)',
    'save_work_rules_choice(p_assignment_id uuid, p_mode text, p_profile_id text) definer app',
    -- SRV-RAD-PROFIL-MIGRACIJA: the data and profile of a student's work (385-work-profile.sql).
    'work_profile_row(p_assignment_id uuid, p_student_id uuid)',
    'work_profile_of(p_assignment_id uuid, p_student_id uuid) definer app',
    'save_work_profile(p_assignment_id uuid, p_patch jsonb) definer app',
    'work_rules_choice_clears_export()',
    -- FAK-4-SRV: the student's choice of a citation style (566-work-chosen-citation-style.sql).
    'refuse_work_citation_style_choice_change()',
    'work_citation_style_choice_at(p_assignment_id uuid, p_student_id uuid, p_at timestamp with time zone)',
    -- POST-SRV-PREDLOSCI-KOMENTARA: a teacher's feedback snippets (351-feedback-snippet.sql).
    'is_feedback_snippet_text(p_body text)',
    'check_feedback_snippet_course(p_course_id uuid)',
    'feedback_snippets() definer app',
    'create_feedback_snippet(p_body text, p_shared_course_id uuid) definer app',
    'update_feedback_snippet(p_id uuid, p_body text, p_shared_course_id uuid) definer app',
    'delete_feedback_snippet(p_id uuid) definer app',
    -- SRV-LEKTA-ZAHTJEV-USTANOVE: Lekta's waiting list (352-lekta-faculty-request.sql).
    'lekta_request_name(p_name text)',
    'submit_lekta_faculty_request(p_faculty_name text, p_study_name text) definer app',
    'lekta_faculty_requests() definer app',
    -- LM-POPRAVI-SRV: Lekta's repair in the editor (418-lekta-editor-repair.sql).
    'set_lekta_editor_repair(p_slug text, p_enabled boolean) definer app',
    'lekta_editor_repairs() definer app',
    'my_lekta_editor_repair() definer app',
    'work_source_access(p_assignment_id uuid, p_student_id uuid)',
    'actor_reads_student(p_assignment_id uuid, p_student_id uuid)',
    'actor_reads_student_row(p_assignment_id uuid, p_student_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)',
    'actor_reads_student_row(p_assignment_id uuid, p_student_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_works uuid[])',
    'actor_reads_student_source(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)',
    'actor_student_works(p_assignment_id uuid, p_student_id uuid)',
    'student_row_works(p_assignment_id uuid, p_student_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)',
    'guidance_work_role(p_assignment_id uuid, p_student_id uuid)',
    'guidance_course_role(p_course_id uuid)',
    'guidance_instant(p_at timestamp with time zone)',
    'guidance_request_json(r institution.source_proof_request)',
    'guidance_work_of(p_document_id text, p_writer boolean)',
    'guidance_source_json(p_id uuid, p_record jsonb, p_doi text, p_isbn text, p_undated boolean, p_requirement text, p_created timestamp with time zone, p_updated timestamp with time zone)',
    'save_work_source(p_assignment_id uuid, p_record jsonb, p_doi text, p_isbn text, p_undated boolean) definer app',
    'save_work_source_record(p_assignment_id uuid, p_record jsonb, p_doi text, p_isbn text, p_undated boolean, p_extended boolean) definer app',
    'work_source_records(p_assignment_id uuid) definer app',
    'save_work_source_entry(p_assignment_id uuid, p_record jsonb, p_doi text, p_isbn text, p_undated boolean, p_extended boolean) definer app',
    'work_source_entries(p_assignment_id uuid) definer app',
    'delete_work_source(p_assignment_id uuid, p_source_id uuid) definer app',
    'work_sources(p_assignment_id uuid, p_student_id uuid) definer app',
    'save_teacher_work_source(p_assignment_id uuid, p_student_id uuid, p_record jsonb, p_requirement text, p_doi text, p_isbn text, p_undated boolean) definer app',
    'delete_teacher_work_source(p_assignment_id uuid, p_student_id uuid, p_source_id uuid) definer app',
    'refuse_work_attachment_change()',
    'add_work_attachment(p_assignment_id uuid, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_pixel_width integer, p_pixel_height integer) definer app',
    'work_attachments(p_assignment_id uuid, p_student_id uuid) definer app',
    'reviewed_work_image(p_assignment uuid, p_principals uuid[], p_image uuid)',
    'reviewed_work_image_file(p_image uuid, p_cutoff timestamp with time zone)',
    'read_work_attachment(p_attachment_id uuid) definer app',
    'attachment_served(p_assignment_id uuid, p_works uuid[], p_id uuid)',
    'add_attachment_blur(p_assignment_id uuid, p_copy_id uuid, p_original_id uuid) definer app',
    'add_attachment_origin(p_attachment_id uuid, p_original_sha256 text, p_taken_at timestamp without time zone, p_removed text[]) definer app',
    'my_attachment_blurs(p_assignment_id uuid) definer app',
    'my_attachment_origins(p_assignment_id uuid) definer app',
    'research_attachment_text_ok(p_value text, p_max integer, p_required boolean)',
    'research_attachment_description_ok(p_title text, p_authors text[], p_year integer, p_version_label text, p_description text, p_license text)',
    'research_attachment_file_name_ok(p_name text)',
    'research_attachment_media_type_ok(p_media_type text)',
    'refuse_research_attachment_change()',
    'research_attachment_locked(p_assignment_id uuid, p_student_id uuid)',
    'research_attachment_rows(p_assignment_id uuid, p_student_id uuid, p_attachment_id uuid)',
    'add_research_attachment(p_assignment_id uuid, p_kind text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_title text, p_authors text[], p_year integer, p_version_label text, p_description text, p_license text, p_included boolean) definer app',
    'describe_research_attachment(p_attachment_id uuid, p_expected_version integer, p_title text, p_authors text[], p_year integer, p_version_label text, p_description text, p_license text, p_included boolean) definer app',
    'research_attachments(p_assignment_id uuid, p_student_id uuid) definer app',
    'read_research_attachment(p_attachment_id uuid) definer app',
    'research_attachment_package(p_assignment_id uuid, p_student_id uuid) definer app',
    'work_drawing_media_type_ok(p_media_type text)',
    'work_drawing_preview_type_ok(p_media_type text)',
    'work_drawing_version_ok(p_version integer, p_summary text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_preview_media_type text, p_preview_byte_size integer, p_preview_sha256 text, p_preview_storage_ref text)',
    'refuse_work_drawing_change()',
    'work_drawing_rows(p_assignment_id uuid, p_student_id uuid, p_drawing_id uuid)',
    'teacher_reviews_drawing(p_assignment uuid, p_student uuid, p_drawing uuid, p_number integer, p_submission uuid)',
    'work_drawing_within_bounds(p_assignment_id uuid, p_student_id uuid, p_new_drawing boolean, p_new_bytes bigint)',
    'add_work_drawing(p_assignment_id uuid, p_title text, p_summary text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_preview_media_type text, p_preview_byte_size integer, p_preview_sha256 text, p_preview_storage_ref text) definer app',
    'add_work_drawing_version(p_drawing_id uuid, p_expected_version integer, p_summary text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_preview_media_type text, p_preview_byte_size integer, p_preview_sha256 text, p_preview_storage_ref text) definer app',
    'work_drawings(p_assignment_id uuid, p_student_id uuid) definer app',
    'read_work_drawing_version(p_version_id uuid) definer app',
    'public_work_drawing_match(p_version_id uuid, p_sha256 text) definer app',
    'source_proof_text_valid(p_text text, p_max integer, p_lines boolean)',
    'add_source_proof(p_assignment_id uuid, p_source_id uuid, p_page text, p_note text, p_image bytea) definer app',
    'source_proofs(p_assignment_id uuid, p_source_id uuid, p_student_id uuid) definer app',
    'read_source_proof_image(p_assignment_id uuid, p_source_id uuid, p_proof_id uuid, p_student_id uuid) definer app',
    -- SRV-ED-IZVOR-POTVRDA-UKLONI (C-40): the student removes one proof, softly, with an audit row.
    'remove_source_proof(p_assignment_id uuid, p_source_id uuid, p_proof_id uuid) definer app',
    'refuse_deadline_extension_change()',
    'reject_late_submission_exception_change()',
    'grant_late_submission_exception(p_assignment_id uuid, p_student_id uuid, p_until_at timestamp with time zone, p_reason_id text) definer app',
    'late_submission_exceptions(p_assignment_id uuid) definer app',
    'student_late_submission_exceptions(p_assignment_id uuid) definer app',
    'effective_due_at(p_assignment_id uuid, p_student_id uuid)',
    'extend_assignment_deadline(p_assignment_id uuid, p_student_id uuid, p_due_at timestamp with time zone, p_reason_id text) definer app',
    'deadline_extensions(p_assignment_id uuid) definer app',
    'student_deadline_history(p_assignment_id uuid) definer app',
    'copy_assignment(p_assignment_id uuid, p_course_id uuid, p_request_id uuid, p_opens_at timestamp with time zone, p_due_at timestamp with time zone) definer app',
    'copy_course_assignments(p_source_course uuid, p_target_course uuid, p_request_id uuid, p_shift_days integer) definer app',
      'list_notifications(p_before uuid, p_reminder_seconds integer) definer app',
      -- POST-SRV-OBAVIJESTI-KANALI: the chosen reminder days (366-notification-reminder-days.sql).
      'list_notifications(p_before uuid, p_reminder_seconds integer, p_reminder_days integer[]) definer app',
      'list_revision_notifications(p_before uuid) definer app',
      'read_notification(p_id uuid) definer app',
      -- SRV-OBAV-ARHIVA: the archive, the snooze and the muted kinds of notifications (315).
      'archive_notification(p_id uuid) definer app',
      'snooze_notification(p_id uuid, p_until timestamp with time zone) definer app',
      'restore_notification(p_id uuid) definer app',
      'notification_states(p_ids uuid[]) definer app',
      'muted_notification_kinds() definer app',
      'set_muted_notification_kinds(p_kinds text[]) definer app',
      'notification_kind_order()',
      'is_notification_kinds(p_kinds text[])',
      'own_notification_for_update(p_user uuid, p_id uuid)',
    'guard_merlin_package()',
    'refuse_merlin_package_download_change()',
    'merlin_package_visible(p_assignment_id uuid, p_student_ids uuid[])',
    'own_merlin_package(p_assignment_id uuid, p_package_id uuid)',
    'merlin_package_state(p_state text, p_expires_at timestamp with time zone)',
    'request_merlin_package(p_assignment_id uuid, p_request_key text) definer app',
    'complete_merlin_package(p_assignment_id uuid, p_package_id uuid, p_content bytea, p_student_ids uuid[]) definer app',
    'fail_merlin_package(p_assignment_id uuid, p_package_id uuid, p_code text) definer app',
    'merlin_package_status(p_assignment_id uuid, p_package_id uuid) definer app',
    'download_merlin_package(p_assignment_id uuid, p_package_id uuid) definer app',
    'consultation_slots(p_document_id text) definer app',
    'request_consultation_slot(p_document_id text, p_starts_at timestamp with time zone) definer app',
    'act_on_consultation_slot(p_document_id text, p_slot_id uuid, p_action text, p_starts_at timestamp with time zone) definer app',
    'refuse_withdrawal_setting_change()',
    'withdrawal_setting_of(p_assignment_id uuid)',
    'submission_withdrawal_setting(p_assignment_id uuid) definer app',
    'set_submission_withdrawal(p_assignment_id uuid, p_allowed boolean) definer app',
    'set_declaration_required(p_assignment_id uuid, p_required boolean) definer app',
    'declaration_required_of(p_assignment_id uuid)',
    'declaration_required_setting(p_assignment_id uuid) definer app',
    -- SRV-ED-PROFIL-ALATI: the extra tools of an assignment's profile (314).
    'is_profile_tools(p_tools text[])',
    'profile_tools_of(p_assignment_id uuid)',
    'profile_tools_relation(p_user_id uuid, p_assignment_id uuid)',
    'profile_tools_setting(p_assignment_id uuid) definer app',
    'set_profile_tools(p_assignment_id uuid, p_tools text[]) definer app',
    'student_profile_tools(p_assignment_id uuid) definer app',
    -- KOL-SRV-MODEL: the course page (323).
    'is_course_rule_text(p_text text)',
    'is_course_link(p_url text)',
    'course_page_relation(p_user_id uuid, p_course_id uuid)',
    'course_page(p_course_id uuid) definer app',
    -- KOL-SRV-PRAVILA: the teacher enters the rules (324).
    'utf16_length(p_text text)',
    'is_course_rule_amount(p_value jsonb, p_max numeric)',
    'is_course_rule_threshold(p_value jsonb, p_unit jsonb)',
    'is_course_rule_string(p_value jsonb, p_label boolean, p_max integer)',
    'is_course_passing_rules(p_rules jsonb)',
    'course_rules_role(p_user_id uuid, p_course_id uuid)',
    'course_passing_rules_of(p_course_id uuid)',
    'course_rules_editor(p_course_id uuid) definer app',
    'set_course_passing_rules(p_course_id uuid, p_rules jsonb) definer app',
    -- KOL-SILABUS-SRV: the syllabus of a course (333).
    'is_course_syllabus(p_syllabus jsonb)',
    'course_syllabus_of(p_course_id uuid)',
    'read_course_syllabus(p_course_id uuid) definer app',
    'set_course_syllabus(p_course_id uuid, p_syllabus jsonb) definer app',
    -- NF-KOL-TJEDNI-SRV: the weekly plan of a course (334).
    'course_weekly_plan_of(p_course_id uuid)',
    'course_weekly_plan(p_course_id uuid) definer app',
    'set_course_week(p_course_id uuid, p_week_number integer, p_title text, p_starts_on date, p_note text, p_assignment_ids uuid[]) definer app',
    'add_course_week_material(p_course_id uuid, p_week_number integer, p_kind text, p_title text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_link_url text) definer app',
    'remove_course_week_material(p_course_id uuid, p_material_id uuid) definer app',
    'read_course_week_material(p_course_id uuid, p_material_id uuid) definer app',
    -- NF-N-OBJAVA-SRV: announcements of a course (336).
    'is_announcement_text(p_text text)',
    'reads_course_announcement(p_user_id uuid, p_announcement institution.course_announcement)',
    'post_course_announcement(p_course_id uuid, p_group_id uuid, p_title text, p_body text, p_corrects_id uuid) definer app',
    'teacher_course_announcements(p_course_id uuid, p_before uuid) definer app',
    'student_course_announcements(p_course_id uuid, p_before uuid) definer app',
    'list_course_announcement_notifications(p_before uuid) definer app',
    -- NF-A-MENTOR-PRIJENOS-SRV: the transfer of a mentor's work (345).
    'require_transfer_admin(OUT user_id uuid, OUT institution_id uuid)',
    'committee_places_of(p_user_id uuid)',
    'transfer_instant(p_at timestamp with time zone)',
    'list_mentor_change_notifications(p_before uuid) definer app',
    -- NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute (357).
    'refuse_mentor_substitution_change()',
    'close_mentor_substitutions() definer',
    'live_substitute(p_mentorship_id uuid, p_user_id uuid)',
    'actor_substitute_mentorship_ids() definer app',
    'mentor_substitution_status(p_decision text, p_ended_at timestamp with time zone, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_still_mentor boolean)',
    'list_mentor_substitute_notifications(p_before uuid) definer app',
    -- NF-N-ISVU-OCJ-SRV: the export of grades to the ISVU source (345); the entry points are in schema app.
    'refuse_isvu_grade_export_change()',
    'isvu_grade_export_max_rows()',
    'isvu_grade_export_valid_for()',
    'isvu_grade_export_teacher(p_course_id uuid, OUT user_id uuid, OUT institution_id uuid)',
    -- LTI13-SRV: the LTI 1.3 tool (422); the entry points are in schema app.
    'refuse_lti_launch_change()',
    'refuse_lti_account_link_change()',
    'lti_attempt_lifetime()',
    'lti_claim_window()',
    'lti_teacher_window()',
    'lti_teacher_launch(p_launch_id uuid, p_message_type text)',
    'is_declaration_question(p_text text)',
    'declaration_question_of(p_assignment_id uuid)',
    'declaration_question_setting(p_assignment_id uuid) definer app',
    'set_declaration_question(p_assignment_id uuid, p_question text) definer app',
    'set_late_submission_allowed(p_assignment_id uuid, p_allowed boolean) definer app',
    'reject_source_check_change()', 'source_check_fits(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)',
    'record_assignment_late_rule()', 'reject_assignment_late_rule_change()',
    'set_assignment_late_rule(p_assignment_id uuid, p_allowed boolean, p_consequence text) definer app',
    'is_source_type_list(p_types text[])', 'reject_assignment_source_rule_change()',
    'assignment_source_rule_in_force(p_assignment_id uuid)',
    'set_assignment_source_rule(p_assignment_id uuid, p_allowed_types text[], p_note text) definer app',
    'reject_work_milestone_event_change()',
    'is_thesis_text(p_text text, p_max integer)',
    'reject_thesis_record_change()',
    'reject_practice_record_change()',
    'practice_entries_digest(p_placement_id uuid, p_through date)',
    'practice_context(p_placement_id uuid, OUT o_institution_id uuid, OUT o_user_id uuid, OUT o_part text, OUT o_starts_on date, OUT o_ends_on date, OUT o_mentorship_open boolean)',
    'reject_work_team_record_change()',
    'work_team_setting_of(p_assignment_id uuid, OUT o_enabled boolean, OUT o_min_size integer, OUT o_max_size integer, OUT o_formation text)',
    'work_team_members_now(p_assignment_id uuid)',
    'work_team_context(p_assignment_id uuid, p_part text, OUT o_user_id uuid, OUT o_institution_id uuid, OUT o_enabled boolean, OUT o_min_size integer, OUT o_max_size integer, OUT o_formation text)',
    'work_team_lock(p_assignment_id uuid)',
    'work_team_lock_shared(p_assignment_id uuid)',
    'work_team_document_mode_of(p_assignment_id uuid)',
    'work_team_part_submitted(p_assignment_id uuid, p_student_id uuid)',
    -- TIM-ROK-IZNIMKA-SRV: a work team's deadline grants (356-team-deadline-grant.sql).
    'reject_team_deadline_grant_change()',
    'team_due_at(p_assignment_id uuid, p_team_id uuid)',
    'actor_team_work(p_assignment_id uuid, p_team_id uuid)',
    'grant_team_deadline(p_assignment_id uuid, p_team_id uuid, p_kind text, p_at timestamp with time zone, p_reason_id text) definer app',
    'team_deadline_grants(p_assignment_id uuid) definer app',
    'actor_own_work(p_assignment_id uuid, p_student_id uuid)',
    'actor_student_work(p_assignment_id uuid, p_student_id uuid)',
    'addin_link_open(l institution.addin_link)',
    'peer_review_rubrics_valid(p_rubrics jsonb)',
    'peer_review_labeled(p_rubrics jsonb, p_body jsonb)',
    'reject_peer_review_record_change()',
    'peer_review_min_submissions(p_reviews_per_student integer)',
    'peer_review_pairs(p_round_id uuid, p_students uuid[], p_reviews_per_student integer)',
    'peer_review_context(p_assignment_id uuid, p_part text, OUT o_user_id uuid, OUT o_institution_id uuid, OUT o_course_id uuid)',
    'peer_review_lock(p_assignment_id uuid)',
    'peer_review_round_of(p_assignment_id uuid)',
    'peer_review_allocated(p_round_id uuid)',
    'peer_review_levels_valid(p_levels jsonb, p_rubrics jsonb)',
    'peer_review_deviation(p_own jsonb, p_teacher jsonb)',
    'peer_review_calibration_round(p_assignment_id uuid, OUT o_user_id uuid, OUT o_institution_id uuid, OUT o_round institution.peer_review_round)',
    'questionnaire_options_valid(p_options jsonb)',
    'questionnaire_scale_valid(p_scale jsonb)',
    'questionnaire_shape_valid(p_kind text, p_options jsonb, p_scale jsonb)',
    'questionnaire_line_valid(p_value text, p_max integer)',
    'questionnaire_questions_valid(p_questions jsonb)',
    'questionnaire_value_valid(p_kind text, p_options jsonb, p_scale jsonb, p_value jsonb)',
    'reject_questionnaire_change()',
    'guard_questionnaire_question()',
    'reject_questionnaire_record_change()',
    'questionnaire_context(p_id uuid, p_part text, OUT o_user_id uuid, OUT o_institution_id uuid, OUT o_course_id uuid, OUT o_state text)',
    'questionnaire_course_context(p_course_id uuid, OUT o_user_id uuid, OUT o_institution_id uuid)',
    'questionnaire_add_questions(p_id uuid, p_questions jsonb)',
    'questionnaire_answers_valid(p_id uuid, p_answers jsonb)',
    'questionnaire_add_response(p_id uuid, p_answers jsonb)',
    'questionnaire_meant_for(p_id uuid, p_user_id uuid)',
    'questionnaire_counts_safe(p_responses integer, p_answers integer, p_counts integer[])',
    'qual_text_valid(p_value text, p_max integer, p_multiline boolean)',
    'qual_body_valid(p_body text)',
    'qual_normalize_body(p_body text)',
    'qual_anchor_valid(p_body text, p_paragraph integer, p_start integer, p_end integer, p_quote text)',
    'reject_qual_change()',
    'guard_qual_code()',
    'qual_material_context(p_id uuid, OUT o_user_id uuid, OUT o_institution_id uuid)',
    'qual_code_context(p_id uuid, OUT o_user_id uuid, OUT o_institution_id uuid)',
    'qual_renumber_codes(p_owner uuid)',
    'reject_assignment_code_tests_change()',
    'is_code_tests(p_tests jsonb)',
    'assignment_code_tests_role(p_assignment_id uuid)',
    'thesis_setting_now()',
    'thesis_topic_now(p_document_id text)',
    'is_repository_details(p_value jsonb)',
    'thesis_committee_now(p_document_id text)',
    'thesis_work_context(p_document_id text, OUT o_institution_id uuid, OUT o_user_id uuid, OUT o_part text, OUT o_work_type text)',
    'reject_milestone_template_change()',
    'reject_assignment_rubric_change()',
    'reject_assignment_rubric_change_record()',
    'is_rubric_text(p_value jsonb, p_min integer, p_max integer, p_lines boolean)',
    'is_rubric_criteria(p_list jsonb)',
    'assignment_rubric_role(p_assignment_id uuid) definer',
    'is_rubric_scale(p_scale jsonb, p_criteria jsonb)',
    'reject_work_template_change()',
    'reject_assignment_template_pin_update()',
    'reject_assignment_template_pin_change()',
    'record_assignment_template_pin()',
    'assignment_template_style(p_institution_id uuid, p_assignment_id uuid, p_at timestamp with time zone) definer',
    'check_next_work_template(p_work_type text, p_expected_version integer, p_title_page jsonb, p_sections jsonb, p_style_allowed boolean) definer',
    'is_work_template_text(p_text text, p_min integer, p_max integer)',
    'is_work_template_title_page(p_list jsonb)',
    'is_work_template_sections(p_list jsonb)',
    'is_milestone_title(p_title text)',
    'is_milestone_template_list(p_list jsonb)',
    'apply_milestone_template(p_assignment_id uuid, p_from timestamp with time zone) definer',
    'assignment_apply_milestone_template() definer',
    'work_milestone_context(p_document_id text, OUT o_institution_id uuid, OUT o_assignment_id uuid, OUT o_user_id uuid, OUT o_role text, OUT o_mentor boolean)',
    'require_course_assignment_teacher(p_assignment_id uuid)',
    'work_interview_draft_days()',
    'work_interview_context(p_document_id text, OUT actor_id uuid, OUT role text, OUT institution_id uuid, OUT assignment_id uuid, OUT student_id uuid, OUT interview_id uuid, OUT invited boolean)',
    'work_interview_read(p_document_id text, p_actor_id uuid, p_role text, p_interview_id uuid)',
    'work_interview_ensure(p_document_id text, c record)',
    'work_interview_get(p_document_id text) definer app',
    'add_work_interview_question(p_document_id text, p_paragraph_ref text, p_question_text text) definer app',
    'add_work_interview_question(p_document_id text, p_paragraph_ref text, p_question_text text, p_at_revision bigint) definer app',
    'remove_work_interview_question(p_document_id text, p_question_id uuid) definer app',
    'work_interview_question_json(q institution.work_interview_question, p_actor_id uuid)',
    'work_interview_question_for_change(c record, p_question_id uuid)',
    'close_work_interview_question(p_document_id text, p_question_id uuid, p_system_error boolean, p_reason text) definer app',
    'rubric_criterion_title(p_assignment_id uuid, p_version integer, p_criterion_id text)',
    'work_interview_question_criterion(q institution.work_interview_question)',
    'set_work_interview_question_criterion(p_document_id text, p_question_id uuid, p_rubric_version integer, p_criterion_id text) definer app',
    'invite_work_interview(p_document_id text) definer app',
    'set_work_interview_appointment(p_document_id text, p_slot_id uuid, p_place text, p_at timestamp with time zone) definer app',
    'mark_work_interview_held(p_document_id text, p_date date) definer app',
    'add_work_interview_explanation(p_document_id text, p_question_id uuid, p_text text) definer app',
    'work_interview_note_max_bytes()',
    'work_interview_note_max_count()',
    'is_work_interview_note(p_media_type text, p_content bytea)',
    'add_work_interview_note(p_document_id text, p_file_name text, p_media_type text, p_content bytea) definer app',
    'list_mentorship_notifications(p_before uuid) definer app',
    'list_message_slot_notifications(p_before uuid) definer app',
    'work_teachers(p_assignment_id uuid, p_student_id uuid, p_except uuid) definer',
    'notify_work_message() definer',
    'notify_consultation_slot() definer',
    'notify_questionnaire_opened() definer',
    'list_questionnaire_notifications(p_before uuid) definer app',
    -- NF-N-OBAV-SRV: the teachers' notices of a submission, a revision and a mentorship request (331).
    'notify_revision_sent() definer',
    'notify_mentorship_requested() definer',
    'list_work_event_notifications(p_before uuid) definer app',
    'insert_consultation_slot(p_document_id text, p_starts_at timestamp with time zone, p_topic text, p_preparation_text text, p_changed_paragraphs integer, p_resolved_comments integer)',
    'consultation_slot_details(p_document_id text) definer app',
    'request_consultation_slot_detail(p_document_id text, p_starts_at timestamp with time zone, p_topic text, p_preparation_text text, p_changed_paragraphs integer, p_resolved_comments integer) definer app',
    'close_consultation_slot(p_document_id text, p_slot_id uuid, p_action text, p_reason text) definer app',
    'refuse_roster_import_change()',
    'roster_import_max_rows()',
    'roster_import_valid_for()',
    'roster_name_key(p_name text)',
    'roster_import_admin(OUT user_id uuid, OUT institution_id uuid)',
    'roster_import_ineligible(p_user uuid, p_actor uuid)',
    'preview_roster_import(p_course_id uuid, p_source text, p_rows jsonb) definer app',
    'confirm_roster_import(p_import_id uuid) definer app',
    'refuse_teacher_import_change()',
    'preview_teacher_import(p_rows jsonb) definer app',
    'confirm_teacher_import(p_import_id uuid) definer app',
    'teacher_import(p_import_id uuid) definer app',
    'check_assignment_group_course()',
    'add_assignment_groups(p_assignment_id uuid, p_group_ids uuid[]) definer app',
    'assignment_groups(p_assignment_id uuid) definer app',
    'create_assignment_with_groups(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean, p_external_tools_allowed boolean, p_ai_summary_only boolean, p_group_ids uuid[], p_document_kind text) definer app',
    -- ED-D-SVRHE-SRV: the reasons of the purposes a version does not allow.
    'is_ai_purpose_reasons(p_reasons jsonb, p_ai_purposes text[])',
    'notice_fingerprint(p_template_version integer, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_word_min integer, p_word_max integer, p_ai_purpose_reasons jsonb)',
    'create_assignment(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean, p_external_tools_allowed boolean, p_ai_summary_only boolean, p_ai_purpose_reasons jsonb) definer app',
    'create_assignment_with_groups(p_course_id uuid, p_request_id uuid, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_purpose_catalog_version integer, p_is_practice boolean, p_external_tools_allowed boolean, p_ai_summary_only boolean, p_group_ids uuid[], p_document_kind text, p_ai_purpose_reasons jsonb) definer app',
    'publish_assignment_version(p_assignment_id uuid, p_expected_version integer, p_title text, p_instructions text, p_work_type text, p_opens_at timestamp with time zone, p_due_at timestamp with time zone, p_ai_policy text, p_ai_purposes text[], p_evidence_profile text, p_import_allowed boolean, p_word_min integer, p_word_max integer, p_document_kind text, p_ai_purpose_reasons jsonb) definer app',
    'operator_put_institution_branding(p_slug text, p_request_ref text, p_short_label text, p_university_name_hr text, p_university_name_en text, p_logo bytea, p_logo_media_type text, p_logo_width integer, p_logo_height integer, p_source_url text, p_permission_note text, OUT updated_at timestamp with time zone, OUT logo_sha256 text)',
    -- PROC-DODATAK-SRV: helpers of the add-in link; the RPCs are in the `app` schema (326-addin-link.sql).
    'addin_link_guard()',
    'addin_record_guard()',
    'addin_is_student(p_assignment_id uuid, p_student_id uuid)',
    'addin_work_actor(p_assignment_id uuid, OUT user_id uuid, OUT institution_id uuid)',
    'addin_link_state(p_link institution.addin_link)',
    -- NF-S-PRODULJ-SRV: a student's request for a longer deadline (328-deadline-request.sql).
    'deadline_request_guard()',
    'deadline_request_student(p_assignment_id uuid, OUT user_id uuid, OUT institution_id uuid)',
    'request_deadline_change(p_assignment_id uuid, p_kind text, p_proposed_at timestamp with time zone, p_reason text) definer app',
    'student_deadline_requests(p_assignment_id uuid) definer app',
    'withdraw_deadline_request(p_assignment_id uuid, p_request_id uuid) definer app',
    'deadline_requests(p_assignment_id uuid) definer app',
    'decide_deadline_request(p_assignment_id uuid, p_request_id uuid, p_decision text, p_reason_id text, p_response text) definer app',
    -- STU-PRODUZENJE-ZAHTJEV: the student's request with a reason id, its reading and the teacher's decision (344-deadline-extension-request.sql).
    'deadline_request_trail()',
    'request_deadline_extension(p_assignment_id uuid, p_reason_id text, p_note text, p_proposed_at timestamp with time zone) definer app',
    'student_deadline_extension_requests(p_assignment_id uuid) definer app',
    'deadline_extension_requests(p_assignment_id uuid) definer app',
    'decide_deadline_extension_request(p_assignment_id uuid, p_request_id uuid, p_decision text, p_reason_id text, p_response text) definer app',
    -- ARH-E1b: the request of either kind with an optional key, and its withdrawal (344-deadline-extension-request.sql).
    'request_deadline_extension(p_assignment_id uuid, p_kind text, p_reason_id text, p_note text, p_proposed_at timestamp with time zone, p_request_key uuid) definer app',
    'withdraw_deadline_extension_request(p_assignment_id uuid, p_request_id uuid) definer app',
    'student_deadline_extension_requests_v2(p_assignment_id uuid) definer app',
    'deadline_extension_requests_v2(p_assignment_id uuid) definer app',
    'decide_deadline_extension_request_v2(p_assignment_id uuid, p_request_id uuid, p_kind text, p_decision text, p_reason_id text, p_response text) definer app',
    -- NF-S-PRODULJ-OBAV: the notifications of a request and of its decision (365-notification-deadline-requests.sql).
    'notify_deadline_request() definer',
    'list_deadline_request_notifications(p_before uuid) definer app',
    'list_rubric_change_notifications(p_before uuid) definer app',
    -- OC-28 and OC-16: a published and a changed grade (560-grade-notifications.sql).
    'notify_work_grade() definer',
    'list_grade_notifications(p_before uuid) definer app',
    -- NF-N-PRIGOVOR-SRV: the notifications of an objection and the administrator's trail (345-assessment-objection.sql).
    'list_assessment_objection_notifications(p_before uuid) definer app',
    'assessment_objection_trail(p_before uuid) definer app',
    -- PORUKE-SRV: conversations between the users of one institution (353-conversation-messages.sql).
    'is_conversation_member(p_user_id uuid, p_conversation_id uuid)',
    'write_conversation_message(p_user_id uuid, p_conversation_id uuid, p_body text)',
    'start_conversation(p_participants uuid[], p_title text, p_body text) definer app',
    'post_conversation_message(p_conversation_id uuid, p_body text) definer app',
    'my_conversations(p_before uuid) definer app',
    'conversation_messages(p_conversation_id uuid, p_before uuid) definer app',
    'read_conversation(p_conversation_id uuid) definer app',
    'list_conversation_notifications(p_before uuid) definer app',
    -- POST-SRV-PORUKE-UTISAJ: a member's own mute and archive (403-conversation-mute-archive.sql).
    'conversation_setting_state(p_muted_until timestamp with time zone, p_archived_at timestamp with time zone)',
    'mute_conversation(p_conversation_id uuid, p_duration text) definer app',
    'archive_conversation(p_conversation_id uuid, p_archived boolean) definer app',
    'my_conversation_settings(p_conversation_ids uuid[]) definer app',
    -- POST-SRV-ODSUTNOST: the away note and who of the others is away (410-user-away.sql).
    'is_away_note(p_text text)',
    'my_conversation_away(p_conversation_ids uuid[]) definer app',
    'conversation_away_notices(p_conversation_id uuid, p_message_ids uuid[]) definer app',
    -- POST-SRV-PORUKE-POSTAVKE: who may start a conversation, by messages.allow_from (405-conversation-allow-from.sql).
    'conversation_opening_allowed(p_sender uuid, p_recipient uuid)',
    -- PAR-POR-KONTEKST-SRV: the course or work a conversation is about (412-conversation-context.sql).
    'conversation_context_member(p_user uuid, p_course_id uuid, p_assignment_id uuid, p_principal uuid)',
    'start_conversation(p_participants uuid[], p_title text, p_body text, p_course_id uuid, p_work_id text) definer app',
    'my_conversation_contexts(p_conversation_ids uuid[]) definer app',
    -- NF-S-ROK-BRISANJA-SRV: the notifications of a work's coming deletion (354-retention-warning.sql).
    'list_retention_warning_notifications(p_before uuid) definer app',
    -- SRV-PUSH: the Web Push subscriptions, switches and queue (358-web-push.sql).
    'push_endpoint_ok(p_endpoint text)',
    'push_category(p_kind text)',
    'push_category_on(p_user uuid, p_category text)',
    'push_kind_muted(p_user uuid, p_kind text)',
    'drop_push_subscriptions(p_ids uuid[])',
    'enqueue_push_delivery() definer',
    'subscribe_push(p_endpoint text, p_p256dh text, p_auth text) definer app',
    'unsubscribe_push(p_endpoint text) definer app',
    'push_preferences() definer app',
    'set_push_preferences(p_revision boolean, p_deadline boolean, p_mentor_comment boolean) definer app',
    -- NF-A-OBAVIJEST-SRV: an announcement to the institution (358-institution-announcement.sql).
    'institution_announcement_daily_limit()',
    'institution_announcement_audience(p_audience text, p_study_year integer, p_course_id uuid)',
    'post_institution_announcement(p_audience text, p_study_year integer, p_course_id uuid, p_title text, p_body text) definer app',
    'list_institution_announcement_notifications(p_before uuid) definer app',
    -- POST-SRV-SAZETAK: the digest of a person's notifications (404-notification-digest.sql).
    'notification_kind_group(p_kind text)',
    'list_notification_digests(p_before uuid, p_frequency text, p_hour integer, p_time_zone text, p_week_start text) definer app',
    -- NTE-PLO-1-SRV: the pending deadline requests of the caller as a teacher (428-teacher-pending-summary.sql).
    'teacher_pending_deadline_requests() definer app',
    -- ARH-C1: the shared parts of the request key, called only by the writes that take one (436-request-key.sql).
    'request_key_retention()',
    'take_request_key(p_action text, p_key uuid, p_content jsonb)',
    'record_request_key(p_action text, p_key uuid, p_outcome_id uuid)',
    -- ARH-S9b: announcements and messages with the request key (437-request-key-messages.sql).
    'require_course_announcement_author(p_course_id uuid, p_group_id uuid)',
    'post_course_announcement_with_key(p_course_id uuid, p_request_key uuid, p_group_id uuid, p_title text, p_body text, p_corrects_id uuid) definer app',
    'start_conversation_with_key(p_request_key uuid, p_participants uuid[], p_title text, p_body text, p_course_id uuid, p_work_id text) definer app',
    'post_conversation_message_with_key(p_conversation_id uuid, p_request_key uuid, p_body text) definer app',
    'post_institution_announcement_with_key(p_request_key uuid, p_audience text, p_study_year integer, p_course_id uuid, p_title text, p_body text) definer app',
    -- ARH-S9b: entries nobody can delete, with the request key (470-request-key-notes.sql).
    'create_mentor_note_with_key(p_mentorship_id uuid, p_request_key uuid, p_body text) definer app',
    'add_work_interview_explanation_with_key(p_document_id text, p_request_key uuid, p_question_id uuid, p_text text) definer app',
    'record_institution_announcement_emails(p_request_key uuid, p_sent integer) definer app',
    -- ARH-S9b: the records of an institution with the request key (451-request-key-records.sql).
    'require_open_mentorship(p_mentorship_id uuid)',
    'require_practice_student(p_placement_id uuid)',
    'ops_incident_of_key(p_incident_id uuid, p_operator_id uuid)',
    -- ARH-S9b: the records of a student's work with the request key (450-request-key-work-evidence.sql).
    'require_source_proof_author(p_assignment_id uuid, p_source_id uuid)',
    'addin_record_key_id(p_link_id uuid, p_request_key uuid)',
    'add_source_proof_with_key(p_assignment_id uuid, p_request_key uuid, p_source_id uuid, p_page text, p_note text, p_image bytea) definer app',
    -- ARH-S9b: teaching and support with the request key (480-request-key-teaching-support.sql).
    'add_course_week_material_with_key(p_course_id uuid, p_request_key uuid, p_week_number integer, p_kind text, p_title text, p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text, p_link_url text) definer app',
    'submit_lekta_faculty_request_with_key(p_request_key uuid, p_faculty_name text, p_study_name text) definer app',
    -- ARH-S9b: a consultation slot with the request key (460-request-key-consultations.sql).
    'request_consultation_slot_with_key(p_document_id text, p_request_key uuid, p_starts_at timestamp with time zone, p_topic text, p_preparation_text text, p_changed_paragraphs integer, p_resolved_comments integer) definer app'
  ],
  'functions: exact signatures, which are SECURITY DEFINER and which ductus_app may call'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || p.proname
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN pg_proc p
     WHERE p.pronamespace = 'institution'::regnamespace AND has_function_privilege(r.rolname, p.oid, 'EXECUTE') $$,
  'no other role, nor PUBLIC, may execute an institution function'
);
SELECT is_empty(
  $$ SELECT p.proname FROM pg_proc p
     WHERE p.pronamespace = 'institution'::regnamespace
       AND (p.proowner <> 'ductus_identity'::regrole OR NOT coalesce('search_path=""' = ANY (p.proconfig), false)) $$,
  'every institution function belongs to the NOLOGIN owner role and pins an empty search_path'
);

-- 1b. SRV-20: the submission state by assignment lives in schema app; its
-- reader app.submission_state_of is never the web role's. One cell per actor
-- of the fixture on Z1 of K1 (no submission in this fixture, so a student of
-- the course reads none) and on Z3 of fak-b.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.submission_state_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-20: only its owner and the identity role execute app.submission_state_of, never ductus_app'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.notify_submission_owner(uuid,uuid,uuid)', 'app.notify_bound_receipt()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1701: application and worker cannot directly produce a receipt notification'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.submission_work_of(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-N-OBAV-SRV: only its owner and the identity role read the work of a submission, never ductus_app'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.student_assignment_has_work(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-S-PRODULJ-OBAV: only its owner and the identity role (the retention sweep) ask whether a student has a work'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.my_submission_state(uuid)', 'app.my_assignment_requirements(uuid)',
                             'app.teacher_submission_state(uuid,uuid)',
                             'app.my_assignment_late_submission(uuid)',
                             'app.teacher_assignment_late_submission(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-20, SRV-NF4-KASNA-POLJE, F4-NAS-R01: only ductus_app and the owner execute the state RPCs'
);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT state FROM app.my_submission_state(%s)', c.assignment)), c.state,
  format('SRV-20: %s reads the own submission state on %s: %s', c.actor, c.assignment, c.state)
)
FROM (VALUES
  ('ana', '{z1}', 'none'), ('dora', '{z1}', 'none'), ('vesna', '{z1}', 'not_found'), ('marko', '{z1}', 'not_found'),
  ('boris', '{z1}', 'not_found'), ('iva', '{z1}', 'not_found'), ('nina', '{z1}', 'not_found'),
  ('tomo', '{z1}', 'not_found'), ('tomo', '{z3}', 'none'), ('ana', '{z3}', 'not_found'), ('petra', '{z3}', 'not_found')
) AS c (actor, assignment, state);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.my_submission_confirmation_code(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-KOD-POTVRDE: only ductus_app and the owner execute app.my_submission_confirmation_code'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may use ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.submission_confirmation_code_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-KOD-POTVRDE: only its owner and the identity role execute app.submission_confirmation_code_of'
);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT outcome FROM app.my_submission_confirmation_code(%s)', c.assignment)), c.outcome,
  format('SRV-KOD-POTVRDE: %s reads the own confirmation code on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'found'), ('dora', '{z1}', 'found'), ('vesna', '{z1}', 'not_found'), ('marko', '{z1}', 'not_found'),
  ('boris', '{z1}', 'not_found'), ('iva', '{z1}', 'not_found'), ('nina', '{z1}', 'not_found'),
  ('tomo', '{z1}', 'not_found'), ('tomo', '{z3}', 'found'), ('ana', '{z3}', 'not_found'), ('petra', '{z3}', 'not_found')
) AS c (actor, assignment, outcome);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT outcome FROM app.my_unconfirmed_submission_receipt(%s)', c.assignment)), c.outcome,
  format('R-203: %s reads the own receipt of an unconfirmed record on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'found'), ('dora', '{z1}', 'found'), ('vesna', '{z1}', 'not_found'), ('marko', '{z1}', 'not_found'),
  ('boris', '{z1}', 'not_found'), ('iva', '{z1}', 'not_found'), ('nina', '{z1}', 'not_found'),
  ('tomo', '{z1}', 'not_found'), ('tomo', '{z3}', 'found'), ('ana', '{z3}', 'not_found'), ('petra', '{z3}', 'not_found')
) AS c (actor, assignment, outcome);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT outcome FROM app.my_assignment_requirements(%s)', c.assignment)), c.outcome,
  format('SRV-20: %s reads the requirements of %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'found'), ('dora', '{z1}', 'found'), ('vesna', '{z1}', 'not_found'), ('marko', '{z1}', 'not_found'),
  ('boris', '{z1}', 'not_found'), ('tomo', '{z1}', 'not_found'), ('tomo', '{z3}', 'found'), ('petra', '{z3}', 'not_found')
) AS c (actor, assignment, outcome);
SELECT is(
  coalesce(substr(pg_temp.ask(c.actor, format('SELECT state FROM app.teacher_submission_state(%s, %s)', c.assignment, c.student)),
                  1, 5), 'NULL'), c.state,
  format('SRV-20: %s reads the state of %s on %s: %s', c.actor, c.student, c.assignment, c.state)
)
FROM (VALUES
  ('vesna', '{z1}', '{ana}', 'none'), ('vesna', '{z1}', '{dora}', 'none'), ('marko', '{z1}', '{ana}', 'ZD403'),
  ('ana', '{z1}', '{ana}', 'ZD403'), ('dora', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('iva', '{z1}', '{ana}', 'ZD403'), ('nina', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', 'none'), ('vesna', '{z3}', '{tomo}', 'ZD403'), ('tomo', '{z3}', '{tomo}', 'ZD403'),
  ('vesna', '{z1}', '{boris}', 'ZD403'), ('vesna', '{z1}', '{tomo}', 'ZD403')
) AS c (actor, assignment, student, state);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.teacher_submission_confirmation_code(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'teacher code: only ductus_app and the owner execute app.teacher_submission_confirmation_code'
);
SELECT is(
  coalesce(substr(pg_temp.ask(c.actor, format('SELECT coalesce(app.teacher_submission_confirmation_code(%s, %s), ''none'')',
                                              c.assignment, c.student)), 1, 5), 'NULL'), c.state,
  format('teacher code: %s reads the code of %s on %s: %s', c.actor, c.student, c.assignment, c.state)
)
FROM (VALUES
  ('vesna', '{z1}', '{ana}', 'none'), ('vesna', '{z1}', '{dora}', 'none'), ('marko', '{z1}', '{ana}', 'ZD403'),
  ('ana', '{z1}', '{ana}', 'ZD403'), ('dora', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('iva', '{z1}', '{ana}', 'ZD403'), ('nina', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', 'none'), ('vesna', '{z3}', '{tomo}', 'ZD403'), ('tomo', '{z3}', '{tomo}', 'ZD403'),
  ('vesna', '{z1}', '{boris}', 'ZD403'), ('vesna', '{z1}', '{tomo}', 'ZD403')
) AS c (actor, assignment, student, state);
SELECT is(
  substr(pg_temp.ask('ana', 'SELECT state FROM app.submission_state_of({z1}, {ana})'), 1, 5), '42501',
  'SRV-20: the web role cannot call the reader of the state'
);

-- 1c. SRV-21: a student's notes (evidence.submission_note) only through the
-- two RPCs; the writer and the reader of the table are never the web role's.
-- One cell per actor of the fixture on Z1 of K1 and Z3 of fak-b; the rest of
-- the matrix (seminar group, collaborator, mentor, removal, append-only) is
-- in 147-submission-note.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.submission_note_append(uuid,uuid,text)', 'app.submission_notes_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-21: only their owner and the identity role execute the writer and the reader of the notes'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.add_submission_note(uuid,text)', 'app.submission_notes(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-21: only ductus_app and the owner execute the two note RPCs'
);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM app.add_submission_note(%s, %L)', c.assignment, 'Napomena ' || c.actor)), 1, 5),
  c.outcome, format('SRV-21: %s adds a note on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ok'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('boris', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'),
  ('petra', '{z3}', 'ZD403')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask('ana', format('SELECT ''ok'' FROM app.add_submission_note({z1}, %L)', repeat('a', 601))), 1, 5), 'ZD422',
  'SRV-21: a note of 601 characters is refused'
);
SELECT is(
  coalesce(substr(pg_temp.ask(c.actor, format('SELECT string_agg(text, ''|'') FROM app.submission_notes(%s, %s)',
                                              c.assignment, c.student)), 1, 13), 'NULL'), c.result,
  format('SRV-21: %s reads the notes of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', '{ana}', 'Napomena ana'), ('vesna', '{z1}', '{ana}', 'Napomena ana'),
  ('dora', '{z1}', '{ana}', 'ZD403: forbid'), ('marko', '{z1}', '{ana}', 'ZD403: forbid'),
  ('iva', '{z1}', '{ana}', 'ZD403: forbid'), ('petra', '{z3}', '{tomo}', 'Napomena tomo'),
  ('vesna', '{z3}', '{tomo}', 'ZD403: forbid')
) AS c (actor, assignment, student, result);

-- 1c1. R-146: a source reported after the submission is a note with a mark
-- (evidence.source_self_report), only through its two RPCs. Nobody has
-- submitted here, so the student of the work is told so (ZD410) and everyone
-- else is refused; the reports themselves are in 584-source-self-report.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'R-146: source_self_report has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'evidence.source_self_report'::regclass;
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM app.add_source_self_report(%s, NULL, ''Izostavljen izvor'')', c.assignment)), 1, 5),
  c.outcome, format('R-146: %s reports a source on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ZD410'), ('dora', '{z1}', 'ZD410'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('boris', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ZD410'),
  ('petra', '{z3}', 'ZD403')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM app.source_self_reports(%s, %s)', c.assignment, c.student)), 1, 5),
  c.result, format('R-146: %s reads the marks of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', '{ana}', '0'), ('vesna', '{z1}', '{ana}', '0'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'), ('petra', '{z3}', '{tomo}', '0'),
  ('vesna', '{z3}', '{tomo}', 'ZD403')
) AS c (actor, assignment, student, result);

-- 1c2. SRV-1314: a student's amendment or dispute of a summary event
-- (evidence.event_dispute) only through the two RPCs; the writer and the
-- reader of the table are never the web role's. One cell per actor of the
-- fixture on Z1 of K1 and Z3 of fak-b; the rest of the matrix (seminar group,
-- collaborator, mentor, removal, input, append-only) is in 186-event-dispute.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-1314: event_dispute has forced RLS, the evidence owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'evidence.event_dispute'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.event_dispute_append(uuid,uuid,text,text,text)', 'app.event_disputes_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1314: only their owner and the identity role execute the writer and the reader of the event records'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.add_event_dispute(uuid,text,text,text)', 'app.event_disputes(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1314: only ductus_app and the owner execute the two event record RPCs'
);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM app.add_event_dispute(%s, ''dispute'', ''pastes/0'', %L)',
                                     c.assignment, 'Osporavam ' || c.actor)), 1, 5),
  c.outcome, format('SRV-1314: %s disputes an event of %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ok'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('boris', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'),
  ('petra', '{z3}', 'ZD403')
) AS c (actor, assignment, outcome);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.add_work_event_dispute(text,text,text,text)', 'app.work_event_disputes(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1315: only ductus_app and the owner execute the two work-keyed event record RPCs (cells in 187-event-dispute-by-work.sql)'
);
-- NF-STUDENT-OBJASNJENJE: a student's explanation of a timeline event or a
-- checkpoint (evidence.event_explanation) only through the two work-keyed
-- RPCs; the writer and the reader of the table are never the web role's. The
-- cells per actor, the trail and the input are in 335-event-explanation.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'NF-STUDENT-OBJASNJENJE: event_explanation has forced RLS, the evidence owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'evidence.event_explanation'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.add_work_event_explanation(text,text,text,text,uuid)', 'app.work_event_explanations(text)',
                             'app.event_explanation_append(uuid,uuid,text,text,text,uuid)', 'app.event_explanations_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-STUDENT-OBJASNJENJE: no other role executes the explanation RPCs, writer or reader'
);
SELECT is(
  substr(pg_temp.ask('ana', format('SELECT ''ok'' FROM app.add_event_dispute({z1}, ''dispute'', ''pastes/0'', %L)',
                                   repeat('a', 1001))), 1, 5), 'ZD422',
  'SRV-1314: a record of 1001 characters is refused'
);
SELECT is(
  coalesce(substr(pg_temp.ask(c.actor, format('SELECT string_agg(text, ''|'') FROM app.event_disputes(%s, %s)',
                                              c.assignment, c.student)), 1, 13), 'NULL'), c.result,
  format('SRV-1314: %s reads the event records of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', '{ana}', 'Osporavam ana'), ('vesna', '{z1}', '{ana}', 'Osporavam ana'),
  ('dora', '{z1}', '{ana}', 'ZD403: forbid'), ('marko', '{z1}', '{ana}', 'ZD403: forbid'),
  ('iva', '{z1}', '{ana}', 'ZD403: forbid'), ('petra', '{z3}', '{tomo}', 'Osporavam tom'),
  ('vesna', '{z3}', '{tomo}', 'ZD403: forbid')
) AS c (actor, assignment, student, result);

-- 1c3. SRV-0910: the kind of origin and the rhythm of typing (evidence.origin_change,
-- evidence.input_rhythm, evidence.input_rhythm_setting) and the teacher's switch
-- of the rhythm (evidence.input_rhythm_assignment_setting, PIL-P1-RITAM-SRV; per
-- course evidence.input_rhythm_course_setting, PIL-P1-RITAM-PREDMET-SRV) only
-- through the RPCs; the cells per actor are in 223-origin-rhythm.sql,
-- 226-input-rhythm-switch.sql and 229-input-rhythm-course-switch.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-0910: ' || t.name || ' has forced RLS, the evidence owner and no privilege for another role')
  FROM (VALUES ('origin_change'), ('input_rhythm'), ('input_rhythm_setting'), ('input_rhythm_assignment_setting'),
    ('input_rhythm_course_setting')) AS t (name)
  JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
-- The trail of the teacher's switch (audit.input_rhythm_switch_event), PIL-P1-RITAM-SRV.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'PIL-P1-RITAM-SRV: audit.input_rhythm_switch_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.input_rhythm_switch_event'::regclass;
-- The trail of the course's switch (audit.input_rhythm_course_switch_event), PIL-P1-RITAM-PREDMET-SRV.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'PIL-P1-RITAM-PREDMET-SRV: audit.input_rhythm_course_switch_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.input_rhythm_course_switch_event'::regclass;
-- EF-217: the switches of a course's analytics and their trail only through the RPCs.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'EF-217: ' || t.name || ' has forced RLS, the identity owner and no privilege for another role')
  FROM (VALUES ('institution.course_analytics_setting'), ('audit.course_analytics_switch_event')) AS t (name)
  JOIN pg_class c ON c.oid = t.name::regclass;
-- The trail of the assistant switch per course (audit.assistant_course_switch_event), SRV-ASIST-PREKIDAC.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-ASIST-PREKIDAC: audit.assistant_course_switch_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.assistant_course_switch_event'::regclass;
-- The trail of the teacher's export of submission states (audit.status_export_event), NF-N-IZVOZ-SRV.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'NF-N-IZVOZ-SRV: audit.status_export_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.status_export_event'::regclass;
-- The trail of the declaration switch (audit.declaration_required_event), PIL-K-IZJAVA-SRV.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'PIL-K-IZJAVA-SRV: audit.declaration_required_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.declaration_required_event'::regclass;
-- The trail of the archive, snooze and muted kinds of notifications (audit.notification_state_event), SRV-OBAV-ARHIVA.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-OBAV-ARHIVA: audit.notification_state_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.notification_state_event'::regclass;
-- The muted kinds of notifications (institution.notification_muted_kinds), SRV-OBAV-ARHIVA.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-OBAV-ARHIVA: institution.notification_muted_kinds has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'institution.notification_muted_kinds'::regclass;
-- The trail of the profile tools of an assignment (audit.profile_tools_event), SRV-ED-PROFIL-ALATI.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-ED-PROFIL-ALATI: audit.profile_tools_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.profile_tools_event'::regclass;
-- The trail of the teacher's question with the declaration (audit.declaration_question_event), SRV-IZJAVA-PITANJE.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-IZJAVA-PITANJE: audit.declaration_question_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.declaration_question_event'::regclass;

-- 1c3b. SRV-KARTA-RASPON: the ranges of origin of a revision (evidence.origin_segment)
-- only through the RPCs; the cells per actor are in 246-origin-segments.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-KARTA-RASPON: origin_segment has forced RLS, the evidence owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'evidence.origin_segment'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_origin_segments_record(text,bigint,jsonb,integer,integer)', 'app.work_origin_segments(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-KARTA-RASPON: only the web role (and the owner) execute the RPCs of the ranges');

-- 1c3c. PODRIJETLO-LEKTA-SRV: the Lekta changes of a revision (evidence.lekta_edit)
-- only through the RPCs; the cells per actor are in 398-lekta-edit.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'PODRIJETLO-LEKTA-SRV: lekta_edit has forced RLS, the evidence owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'evidence.lekta_edit'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_origin_segments_record_lekta(text,bigint,jsonb,integer,integer,jsonb)',
       'app.work_lekta_edits(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'PODRIJETLO-LEKTA-SRV: only the web role (and the owner) execute the RPCs of the Lekta changes');
-- PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: the saved text the Lekta changes are checked
-- against, read only by the owner; the cells per actor are in 409-lekta-revision-texts.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_lekta_revision_texts(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: only the web role (and the owner) execute the read of the saved text');

-- The trail of the late-submission exception (audit.late_submission_exception_event), SRV-NF4-IZNIMKA-ZAPIS.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-NF4-IZNIMKA-ZAPIS: audit.late_submission_exception_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.late_submission_exception_event'::regclass;

-- 1c4. SRV-1230: the match with the assistant (evidence.assistant_match_finding,
-- assistant_match_attachment, assistant_match_setting) only through the RPCs; the
-- cells per actor are in 225-assistant-match.sql. PIL-P1-PODUDARANJE-OBJASNJENJE-SRV:
-- the student's explanation of a finding (assistant_match_explanation) the same;
-- its cells per actor are in 230-assistant-match-explanation.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-1230: ' || t.name || ' has forced RLS, the evidence owner and no privilege for another role')
  FROM (VALUES ('assistant_match_finding'), ('assistant_match_attachment'), ('assistant_match_setting'),
               ('assistant_match_explanation')) AS t (name)
  JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.assistant_match_explain(text,text,uuid,text)', 'app.assistant_match_explanations(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'PIL-P1-PODUDARANJE-OBJASNJENJE-SRV: only the web role (and the owner) execute the explanation RPCs');
-- 1c4b. IZVJ-UKLONI-IZVOR-SRV: a teacher's exclusion of an item of the report and
-- its restoration (evidence.report_exclusion, report_exclusion_restore) only
-- through the RPCs; the cells per actor are in 420-report-exclusion.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'IZVJ-UKLONI-IZVOR-SRV: ' || t.name || ' has forced RLS, the evidence owner and no privilege for another role')
  FROM (VALUES ('report_exclusion'), ('report_exclusion_restore')) AS t (name)
  JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.exclude_from_report(text,text,bigint,text,integer,integer,text,uuid,text,text)',
       'app.restore_to_report(text,uuid,text)', 'app.report_exclusions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'IZVJ-UKLONI-IZVOR-SRV: only the web role (and the owner) execute the exclusion RPCs');
-- 1c4c. PODUDARNOST-IZUZIMANJE-SRV: a teacher's exclusion of a source of the check and
-- its restoration (evidence.similarity_exclusion, similarity_exclusion_restore) only
-- through the RPCs; the cells per actor are in 521-similarity-exclusion.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'PODUDARNOST-IZUZIMANJE-SRV: ' || t.name || ' has forced RLS, the evidence owner and no privilege for another role')
  FROM (VALUES ('similarity_exclusion'), ('similarity_exclusion_restore')) AS t (name)
  JOIN pg_class c ON c.oid = ('evidence.' || t.name)::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.exclude_similarity_source(text,text,text,text,text,text)',
       'app.restore_similarity_source(text,uuid,text)', 'app.similarity_exclusions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'PODUDARNOST-IZUZIMANJE-SRV: only the web role (and the owner) execute the exclusion RPCs');
-- 1c5. SRV-1111: the thresholds of a faculty per kind of origin
-- (institution.origin_threshold, audit.origin_threshold_event) only through the
-- RPCs; the web role executes only them, and the cells per actor are in
-- 224-faculty-thresholds.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-1111: ' || t.nsp || '.' || t.rel || ' has forced RLS, the identity owner and no privilege for another role')
  FROM (VALUES ('institution', 'origin_threshold'), ('audit', 'origin_threshold_event'),
    ('institution', 'course_origin_kinds'), ('audit', 'course_origin_kinds_event')) AS t (nsp, rel)
  JOIN pg_class c ON c.oid = (t.nsp || '.' || t.rel)::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.origin_thresholds_read()', 'app.origin_threshold_put(text,numeric,text)',
       'app.origin_threshold_clear(text)', 'app.work_origin_threshold_status(text)',
       'app.origin_thresholds_read_v2()', 'app.work_origin_threshold_status_v2(text)',
       'app.work_origin_comparison(text)', 'app.course_origin_kinds_read(uuid)',
       'app.course_origin_kinds_put(uuid,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1111: only the web role (and the owner) execute the threshold RPCs');

-- 1d. SRV-28: the decline of a mentorship request and the overview of an
-- assignment, one cell per actor; the rest of their matrix (states, reason,
-- the trail; collaborator, groups, receipts) is in 104-mentorship-request.sql
-- and 086-assignment-submissions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['institution.decline_mentorship_request(uuid,text)', 'app.assignment_overview(uuid)',
                             'app.teacher_course_assignment_ids(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only ductus_app and the owner execute the decline, the overview and the course assignment ids'
);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT count(*)::text FROM app.assignment_overview(%s)', c.assignment)), c.rows,
  format('SRV-28: %s reads the overview of %s: %s', c.actor, c.assignment, c.rows)
)
FROM (VALUES
  ('vesna', '{z1}', '2'), ('marko', '{z1}', '0'), ('ana', '{z1}', '0'), ('dora', '{z1}', '0'), ('boris', '{z1}', '0'),
  ('iva', '{z1}', '0'), ('nina', '{z1}', '0'), ('petra', '{z1}', '0'), ('petra', '{z3}', '1')
) AS c (actor, assignment, rows);
SELECT is(
  pg_temp.ask(c.actor, format('SELECT count(*) FROM app.teacher_course_assignment_ids(%s)', c.course)), c.result,
  format('SRV-29: %s reads only the course assignment ids permitted for %s', c.actor, c.course)
)
FROM (VALUES
  ('vesna', '{k1}', '1'), ('marko', '{k1}', '0'), ('ana', '{k1}', '0'), ('iva', '{k1}', '0'),
  ('nina', '{k1}', '0'), ('petra', '{k1}', '0'), ('vesna', '{nobody}', '0'),
  ('closed', '{k1}', 'ZD401: not authenticated')
) AS c (actor, course, result);
-- SRV-1906 (plan P-D6): the operator's pilot numbers. Only the web role
-- executes the RPC (the operator list and the second factor are the server's,
-- step 8); every live session gets one row of counts, none without a session.
-- The rest (suppression, cutoff, columns) is in 208-pilot-metrics.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.pilot_metrics()', 'app.pilot_metrics_at(timestamptz)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1906: only ductus_app and the owner execute the pilot numbers'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.pilot_metrics()'), c.result,
  format('SRV-1906: %s reads the pilot numbers: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', '1'), ('ana', '1'), ('iva', '1'), ('tomo', '1'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- NF-O-POTROSNJA-SRV: the operator's usage of one institution per month.
-- Only the web role executes the RPC, and within it only an operator
-- (identity.platform_operator in force) reads the totals; the server's step 8
-- is not the only check. Here no account is an operator yet, so every account
-- with a session is ZD403 and none without a session gets past ZD401; Petra
-- reads them once she is made an operator below (SRV-OP-SESIJE-UZIVO). The
-- rest (seats, requests, cutoff, revoked rows) is in 338-institution-usage.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.institution_usage'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.institution_usage(text,date)', 'EXECUTE') $$,
  'NF-O-POTROSNJA-SRV: only ductus_app and the owner execute the institution usage'
);
SELECT is(pg_temp.ask(c.actor, $$SELECT (app.institution_usage('fak-a',
    date_trunc('month', now() AT TIME ZONE 'Europe/Zagreb')::date) ? 'seats')::text$$), c.result,
  format('NF-O-POTROSNJA-SRV: %s reads the institution usage: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-ADMIN-1 (NF-7 OA-7, OA-3): the problem reports routed by kind and the
-- log of administrator and operator actions. Only the web role executes the
-- RPCs; a reader position gets its (here empty) list, anybody else ZD403, no
-- session ZD401. The routing, the state trail and the log rows are in
-- 232-problem-report-routing.sql and 233-admin-action-log.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.routed_problem_reports()', 'identity.set_problem_report_status(text,text)',
       'identity.submit_course_problem_report(uuid,text,text,text,text,integer,text)', 'app.admin_action_log()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-ADMIN-1: only ductus_app and the owner execute the report routing and the action log'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM identity.routed_problem_reports()'), c.result,
  format('SRV-ADMIN-1: %s reads the routed problem reports: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('lea', '0'), ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.admin_action_log()'), c.result,
  format('SRV-ADMIN-1: %s reads the action log: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '2'), ('lea', '2'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated')
) AS c (actor, result);
-- NF-A-TRAG-PRISTUPA-SRV: the administrator's trail of the openings of works.
-- Only the web role executes it; a confirmed administrator reads the own
-- institution's openings (none here), any other account ZD403, no session
-- ZD401. Rows, filters, pages and the 404 of another institution are in
-- 345-institution-work-access.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.institution_work_access'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname,
             'app.institution_work_access(text,uuid,timestamptz,timestamptz,integer,integer)', 'EXECUTE') $$,
  'NF-A-TRAG-PRISTUPA-SRV: only ductus_app and the owner execute the trail of openings'
);
SELECT is(pg_temp.ask(c.actor,
    'SELECT count(*)::text FROM app.institution_work_access(NULL, NULL, NULL, NULL, 50, 0)'), c.result,
  format('NF-A-TRAG-PRISTUPA-SRV: %s reads the trail of openings: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '0'), ('lea', '0'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- PRISTUP-POPIS-SRV: the monthly access list of the institution. Only the web role
-- executes it; a confirmed administrator reads the own institution's people
-- (more than none here), any other account ZD403, no session ZD401. The rows,
-- the other institution and the ended roles are in 391-institution-access-list.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.institution_access_list'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.institution_access_list()', 'EXECUTE') $$,
  'PRISTUP-POPIS-SRV: only ductus_app and the owner execute the access list'
);
SELECT is(pg_temp.ask(c.actor,
    'SELECT (count(*) > 0)::text FROM app.institution_access_list()'), c.result,
  format('PRISTUP-POPIS-SRV: %s reads the access list: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'true'), ('lea', 'true'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- ADM-KOR-1-SRV: the users of the institution. Only the web role executes it;
-- a confirmed administrator reads the own institution's people (more than none
-- here), any other account ZD403, no session ZD401. Rows, states, pages, the
-- network engineer and the operator are in 433-institution-users.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.institution_users'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.institution_users(integer, text, text)', 'EXECUTE') $$,
  'ADM-KOR-1-SRV: only ductus_app and the owner execute the list of users'
);
SELECT is(pg_temp.ask(c.actor,
    'SELECT (count(user_id) > 0)::text FROM app.institution_users(1, NULL, NULL)'), c.result,
  format('ADM-KOR-1-SRV: %s reads the users of the institution: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'true'), ('lea', 'true'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- D1: the search of those people by name, with the same right. The iva and the
-- lea of this file have no released name, so the search answers nobody or
-- somebody; who is found and in what order is in 454-institution-users-search.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.search_institution_users'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.search_institution_users(text, text, text, boolean)', 'EXECUTE') $$,
  'D1: only ductus_app and the owner execute the search of users'
);
SELECT is(pg_temp.ask(c.actor,
    'SELECT (count(user_id) >= 0)::text FROM app.search_institution_users(''an'', NULL, NULL, false)'), c.result,
  format('D1: %s searches the users of the institution: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'true'), ('lea', 'true'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-OP-SESIJE-UZIVO: the live sessions. Only the web role executes the four
-- RPCs, the helpers are the owner's alone. The administrator reads the own
-- institution's live sessions, any other account ZD403; the operator RPCs
-- (also behind step 8 in the server) only an account in
-- identity.platform_operator, any other ZD403. Petra is made an operator
-- below (as a superuser, the only writer). Rows, roles, pages, counts and the
-- table's own access are in 311-operator-sessions-live.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
                      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                      AND r.rolname <> 'ductus_identity')
    AND NOT has_table_privilege('public', c.oid, 'SELECT')
    AND NOT has_table_privilege('ductus_identity', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'SRV-OP-SESIJE-UZIVO: platform_operator has forced RLS, its owner only reads it and no other role holds a right')
  FROM pg_class c WHERE c.oid = 'identity.platform_operator'::regclass;
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));
-- NF-O-POTROSNJA-SRV: the operator reads the usage of any institution;
-- every other account stays ZD403.
SELECT is(pg_temp.ask(c.actor, format($$SELECT (app.institution_usage(%L,
    date_trunc('month', now() AT TIME ZONE 'Europe/Zagreb')::date) ? 'seats')::text$$, c.slug)), c.result,
  format('NF-O-POTROSNJA-SRV: %s reads the usage of %s: %s', c.actor, c.slug, c.result))
FROM (VALUES
  ('petra', 'fak-a', 'true'), ('petra', 'fak-b', 'true'),
  ('lea', 'fak-b', 'ZD403: forbidden'), ('iva', 'fak-a', 'ZD403: forbidden'), ('ana', 'fak-a', 'ZD403: forbidden')
) AS c (actor, slug, result);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.institution_live_sessions(timestamptz,uuid)', 'app.institution_live_session_counts()',
       'app.operator_live_sessions(timestamptz,uuid)', 'app.operator_live_session_counts()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-OP-SESIJE-UZIVO: only ductus_app and the owner execute the live sessions'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.live_session_rows(boolean)', 'identity.live_sessions_admin_scope()',
       'identity.live_sessions_operator_scope()', 'identity.live_sessions_page(boolean,timestamptz,uuid)',
       'identity.live_sessions_counts(boolean)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-OP-SESIJE-UZIVO: the helpers of the live sessions are private to their owner'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_live_sessions(NULL, NULL)'), c.result,
  format('SRV-OP-SESIJE-UZIVO: %s reads the institution''s live sessions: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '7'), ('lea', '3'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT coalesce(sum(sessions), 0)::text FROM app.institution_live_session_counts()'), c.result,
  format('SRV-OP-SESIJE-UZIVO: %s counts the institution''s live sessions: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '7'), ('lea', '3'), ('vesna', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.operator_live_sessions(NULL, NULL)'), c.result,
  format('SRV-OP-SESIJE-UZIVO: %s reads every live session (operator RPC): %s', c.actor, c.result))
FROM (VALUES
  ('petra', '10'), ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT coalesce(sum(sessions), 0)::text FROM app.operator_live_session_counts()'), c.result,
  format('SRV-OP-SESIJE-UZIVO: %s counts every live session (operator RPC): %s', c.actor, c.result))
FROM (VALUES
  ('petra', '10'), ('iva', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- POST-SRV-MOJE-SESIJE: the own sessions. Any account reads and closes only
-- its own; another's session is ZD404, the calling one ZD409, no session
-- ZD401. Nothing here closes a session the cells below rely on: the closes
-- are refusals, and Tomo's "close the others" has none to close. Every case,
-- the closes that succeed included, is in 351-profile-sessions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.my_sessions()', 'app.note_my_session_device(text,text)', 'app.my_session_actor()',
       'app.close_my_session(uuid)', 'app.close_my_other_sessions()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'POST-SRV-MOJE-SESIJE: only ductus_app and the owner execute the own sessions'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.my_sessions() WHERE is_current'), c.result,
  format('POST-SRV-MOJE-SESIJE: %s reads the own sessions: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('dora', '1'), ('boris', '1'), ('vesna', '1'), ('marko', '1'), ('iva', '1'), ('nina', '1'),
  ('petra', '1'), ('tomo', '1'), ('lea', '1'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.my_sessions() s
                                   JOIN identity.session x ON x.id = s.session_id $$), c.result,
  format('POST-SRV-MOJE-SESIJE: %s does not reach the session table through the read: %s', c.actor, c.result))
FROM (VALUES ('ana', '42501: permission denied for table session')) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT coalesce(role, ''-'') FROM app.my_session_actor()'), c.result,
  format('POST-SRV-MOJE-SESIJE: %s acts as %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'student'), ('vesna', 'teacher'), ('iva', 'institution_admin'), ('lea', 'institution_admin'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, format('SELECT app.note_my_session_device(%L, %L)::text', c.browser, c.platform)), c.result,
  format('POST-SRV-MOJE-SESIJE: %s notes %s %s: %s', c.actor, c.browser, c.platform, c.result))
FROM (VALUES
  ('tomo', 'safari', 'ios', 'true'), ('tomo', 'chrome', 'android', 'false'), ('lea', 'agent', 'linux', 'ZD422: invalid input'),
  ('anon', 'chrome', 'windows', 'ZD401: not authenticated')
) AS c (actor, browser, platform, result);
CREATE TEMP TABLE own_session ON COMMIT DROP AS
  SELECT p.name, s.id FROM person p JOIN identity.session s ON s.user_id = p.id AND s.closed_at IS NULL
   WHERE s.expires_at > now();
GRANT SELECT ON own_session TO PUBLIC;
SELECT is(pg_temp.ask(c.actor, format('SELECT app.close_my_session(%L)::text', (SELECT id FROM own_session WHERE name = c.owner))),
  c.result, format('POST-SRV-MOJE-SESIJE: %s closes the session of %s: %s', c.actor, c.owner, c.result))
FROM (VALUES
  ('ana', 'dora', 'ZD404: not found'), ('ana', 'vesna', 'ZD404: not found'), ('iva', 'ana', 'ZD404: not found'),
  ('lea', 'tomo', 'ZD404: not found'), ('petra', 'marko', 'ZD404: not found'), ('tomo', 'ana', 'ZD404: not found'),
  ('ana', 'ana', 'ZD409: the calling session closes by logout'), ('anon', 'ana', 'ZD401: not authenticated'),
  ('closed', 'ana', 'ZD401: not authenticated')
) AS c (actor, owner, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.close_my_other_sessions()'), c.result,
  format('POST-SRV-MOJE-SESIJE: %s closes the other own sessions: %s', c.actor, c.result))
FROM (VALUES ('tomo', '0'), ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is((SELECT count(*)::text FROM identity.session s WHERE s.closed_at IS NULL AND s.expires_at > now()),
  (SELECT count(*)::text FROM own_session), 'POST-SRV-MOJE-SESIJE: the cells above closed no session');
-- PIL-KORISTENJE-SRV: the usage numbers of the pilot. Only the web role
-- executes the two reads, the helpers and the evidence part are private. A
-- confirmed administrator reads the own institution (28 days x 6 roles, 2
-- flows x 4 steps), any other account ZD403, no session ZD401. Counts,
-- rounding, cutoff and the cross-tenant check are in 339-usage-metrics.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.institution_usage_active()', 'app.institution_usage_flows()',
       'identity.usage_active_at(timestamptz)', 'identity.usage_flows_at(timestamptz)',
       'identity.usage_account_role(uuid)', 'identity.usage_blur(bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'PIL-KORISTENJE-SRV: only ductus_app and the owner execute the usage numbers'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_usage_active()'), c.result,
  format('PIL-KORISTENJE-SRV: %s reads the active accounts by day and role: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '168'), ('lea', '168'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_usage_flows()'), c.result,
  format('PIL-KORISTENJE-SRV: %s reads the steps of the flows: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '8'), ('lea', '8'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-MENTOR-OPTEREC: the mentor workload (20261222210000). Only the web role
-- executes the read, the counting helper and the evidence part are private. A
-- confirmed administrator reads the mentors of the own institution, any other
-- account ZD403, no session ZD401. The numbers and the cross-tenant check are
-- in 342-mentor-workload.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.institution_mentor_workload()', 'identity.mentor_workload_rows()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-MENTOR-OPTEREC: only ductus_app and the owner execute the mentor workload'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_mentor_workload()'), c.result,
  format('SRV-MENTOR-OPTEREC: %s reads the mentor workload: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '2'), ('lea', '1'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-IZVJESCA-USTANOVE-CSV: the aggregate reports of an institution
-- (20261223580000). Only the web role executes the three exports, the
-- counting helpers and the evidence part are private, and the export record
-- (audit.institution_report_export) has no privilege for anyone but its owner.
-- A confirmed administrator exports the own institution, any other account
-- ZD403, no session ZD401. Groups of fewer than five students, the record of
-- every export and the cross-tenant check are in 362-institution-reports-csv.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.institution_report_activity(text,text)', 'app.institution_report_totals(text,text)',
                             'app.institution_report_mentor_workload(text)',
                             'identity.report_activity_at(timestamp with time zone,date,text)',
                             'identity.report_totals_at(timestamp with time zone,date,text)',
                             'identity.report_mentor_workload_rows(text)',
                             'identity.report_record_export(text,text,text,integer)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may ' || p || ' the export record'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r.rolname, 'audit.institution_report_export', p) $$,
  'SRV-IZVJESCA-USTANOVE-CSV: only ductus_app and the owner execute the reports, nobody else touches the record'
);
SELECT is(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM %s', f.call)), c.result,
  format('SRV-IZVJESCA-USTANOVE-CSV: %s exports %s: %s', c.actor, f.call, c.result))
FROM (VALUES
  ('iva', '0'), ('lea', '0'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result)
CROSS JOIN (VALUES ('app.institution_report_activity(NULL, NULL)'), ('app.institution_report_totals(NULL, NULL)'),
                   ('app.institution_report_mentor_workload(NULL)')) AS f (call);
-- KONZ-CITANJE-SRV: the scope of the reads of the action record
-- (20261222030000). Only the web role executes the two RPCs; each view is
-- decided by the caller's own relation (administrator, operator, teacher of
-- the course, the account itself). The rest is in 336-action-log-scope.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.action_log_scope(text,uuid)', 'app.action_log_actor_names(uuid[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'KONZ-CITANJE-SRV: only ductus_app and the owner execute the scope of the action record'
);
SELECT is(pg_temp.ask(c.actor, format('SELECT s.viewer_role FROM app.action_log_scope(%L, %s) s', c.view, c.course)),
  c.result, format('KONZ-CITANJE-SRV: %s reads the action record as %s: %s', c.actor, c.view, c.result))
FROM (VALUES
  ('iva', 'institution', 'NULL', 'institution_admin'), ('lea', 'institution', 'NULL', 'institution_admin'),
  ('vesna', 'institution', 'NULL', 'ZD403: forbidden'), ('petra', 'operator', 'NULL', 'operator'),
  ('iva', 'operator', 'NULL', 'ZD403: forbidden'), ('ana', 'course', '{k1}', 'ZD404: not found'),
  ('tomo', 'own', 'NULL', 'own'), ('anon', 'own', 'NULL', 'ZD401: not authenticated'),
  ('ana', 'all', 'NULL', 'ZD422: invalid input')
) AS c (actor, view, course, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.action_log_actor_names(ARRAY[{ana}]::uuid[])'), c.result,
  format('KONZ-CITANJE-SRV: %s asks the name of a student: %s', c.actor, c.result))
FROM (VALUES ('ana', '0'), ('anon', 'ZD401: not authenticated')) AS c (actor, result);
-- SRV-DOPUSTENJE-INFRA: the permission "infrastructure". Only the web role
-- executes the five RPCs, the helpers are the owner's alone. No account of
-- this file is an operator and none holds a grant, so every account with a
-- session gets ZD403 (the administrators too), without a session ZD401. The
-- operator, the grants, the log and the tables are in
-- 334-infrastructure-permission.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_infrastructure_grant(uuid)', 'app.operator_infrastructure_revoke(uuid)',
       'app.operator_infrastructure_holders(integer)', 'app.operator_infrastructure_events(integer)',
       'app.my_infrastructure_permission()',
       'identity.infrastructure_operator()', 'identity.infrastructure_eligible(uuid,uuid)',
       'identity.infrastructure_viewer()', 'identity.infrastructure_permission_guard()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND NOT (r.rolname = 'ductus_app' AND f LIKE 'app.%') $$,
  'SRV-DOPUSTENJE-INFRA: only ductus_app executes the five RPCs, the helpers are private to their owner'
);
SELECT is(pg_temp.ask(a.actor, q.sql), CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('SRV-DOPUSTENJE-INFRA: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_infrastructure_grant', $$ SELECT count(*)::text FROM app.operator_infrastructure_grant({boris}) $$),
  ('app.operator_infrastructure_revoke', $$ SELECT count(*)::text FROM app.operator_infrastructure_revoke({boris}) $$),
  ('app.operator_infrastructure_holders', $$ SELECT count(*)::text FROM app.operator_infrastructure_holders(10) $$),
  ('app.operator_infrastructure_events', $$ SELECT count(*)::text FROM app.operator_infrastructure_events(10) $$),
  ('app.my_infrastructure_permission', $$ SELECT count(*)::text FROM app.my_infrastructure_permission() $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
-- APP-ADMIN-PRIJAVA: the application administrator's own check. Only the web
-- role executes it, the helper is its owner's alone. No account of this file
-- has a row in identity.app_admin, so every account with a session gets
-- ZD403, without a session ZD401. The administrator, the rows and the
-- settings it opens are in 350-app-admin-login.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.my_app_admin()', 'identity.app_admin_actor()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'APP-ADMIN-PRIJAVA: only ductus_app executes app.my_app_admin, the helper is private to its owner'
);
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.my_app_admin()'),
  CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('APP-ADMIN-PRIJAVA: app.my_app_admin, %s', a.actor))
FROM (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
-- PRAVO-IZVOZ-USTANOVA (M10.6-P02): the exit of an institution. Only the web
-- role executes the five operator RPCs and the constant source list; the
-- query and the evidence side of the reader stay with the two owners. No
-- account of this file is an operator, so every account with a session gets
-- ZD403 (the administrators too), without a session ZD401. The operator, the
-- reader and the table are in 345-institution-exit.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname NOT IN ('ductus_app', 'ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_institution_exit_request(uuid,text,text)',
       'app.operator_institution_exits(integer)', 'app.operator_institution_exit_start(uuid)',
       'app.operator_institution_exit_finish(uuid,timestamptz,text,text)',
       'app.operator_institution_exit_rows(uuid,text,jsonb,integer)', 'app.institution_exit_sources()',
       'app.institution_exit_query(uuid,regclass,text[],jsonb,integer)',
       'app.institution_exit_evidence_rows(uuid,text,jsonb,integer)',
       'identity.institution_exit_guard()', 'identity.institution_exit_refuse(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND NOT (r.rolname = 'ductus_app' AND (f LIKE 'app.operator\_%' OR f = 'app.institution_exit_sources()')) $$,
  'PRAVO-IZVOZ-USTANOVA: only ductus_app executes the five RPCs and the source list, the reader''s helpers are private to their owners'
);
SELECT is(pg_temp.ask(a.actor, q.sql), CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('PRAVO-IZVOZ-USTANOVA: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_institution_exit_request', $$ SELECT count(*)::text FROM app.operator_institution_exit_request({fak_a}, 'KLASA 1', 'Primatelj') $$),
  ('app.operator_institution_exits', $$ SELECT count(*)::text FROM app.operator_institution_exits(10) $$),
  ('app.operator_institution_exit_start', $$ SELECT count(*)::text FROM app.operator_institution_exit_start({nobody}) $$),
  ('app.operator_institution_exit_finish', $$ SELECT count(*)::text FROM app.operator_institution_exit_finish({nobody}, now(), NULL, 'read_failed') $$),
  ('app.operator_institution_exit_rows', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({nobody}, 'institution.course', NULL, 10) $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
SELECT is(pg_temp.ask('tomo', $$ SELECT (count(*) > 0 AND bool_and(source LIKE '%.%'))::text FROM app.institution_exit_sources() $$),
  'true', 'PRAVO-IZVOZ-USTANOVA: the source list is a constant of table names, the same for anyone, with no row of any institution');
-- NF-O-ALARMI-SRV: the operator's board of alarms and incidents. Only the web
-- role executes the seven RPCs, the helpers are the owner's alone. No account
-- of this file is an operator, so every account with a session gets ZD403 from
-- the six operator RPCs, without a session ZD401; the notices are read by any
-- account with a session (none exist here). The operator, the journal and the
-- notices of the own and the other institution are in 336-ops-alarm-board.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_ops_alarms(integer)', 'app.operator_ops_alarm_acknowledge(uuid)',
       'app.operator_ops_incident_open(uuid,uuid,text,text,text)', 'app.operator_ops_incident_update(uuid,text,text,text)',
       'app.operator_ops_incidents(integer)', 'app.operator_ops_journal(integer)', 'app.my_ops_notices()',
       'identity.ops_incident_guard()', 'identity.ops_text_valid(text,integer)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-O-ALARMI-SRV: only ductus_app executes the seven RPCs, the helpers are private to their owner'
);
SELECT is(pg_temp.ask(a.actor, q.sql),
  CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated'
       WHEN q.fn = 'app.my_ops_notices' THEN '0' ELSE 'ZD403: forbidden' END,
  format('NF-O-ALARMI-SRV: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_ops_alarms', $$ SELECT count(*)::text FROM app.operator_ops_alarms(10) $$),
  ('app.operator_ops_alarm_acknowledge', $$ SELECT count(*)::text FROM app.operator_ops_alarm_acknowledge({nobody}) $$),
  ('app.operator_ops_incident_open', $$ SELECT count(*)::text FROM app.operator_ops_incident_open({fak_a}, NULL, 'investigating', 'n', NULL) $$),
  ('app.operator_ops_incident_update', $$ SELECT count(*)::text FROM app.operator_ops_incident_update({nobody}, 'monitoring', 'n', NULL) $$),
  ('app.operator_ops_incidents', $$ SELECT count(*)::text FROM app.operator_ops_incidents(10) $$),
  ('app.operator_ops_journal', $$ SELECT count(*)::text FROM app.operator_ops_journal(10) $$),
  ('app.my_ops_notices', $$ SELECT count(*)::text FROM app.my_ops_notices() $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
-- NF-O-USTANOVE-SRV: the operator brings an institution in. Only the web role
-- executes the six RPCs, the helpers are the owner's alone. No account of this
-- file is an operator, so every account with a session gets ZD403 from the
-- five operator RPCs (the administrators too), without a session ZD401. The
-- own log is read by a confirmed administrator only: the others get ZD403.
-- The operator, every case and the log are in 345-institution-onboarding.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_create_institution(text,text,text,text,integer,integer,integer,integer,text)',
       'app.operator_appoint_first_admin(text,text,text)',
       'app.operator_put_institution_branding(text,text,text,text,text,bytea,text,integer,integer,text,text)',
       'app.operator_institutions(integer)', 'app.operator_institution_onboarding(integer)',
       'app.my_institution_onboarding(integer)',
       'identity.onboarding_institution(text)', 'identity.onboarding_request(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND NOT (r.rolname = 'ductus_app' AND f LIKE 'app.%') $$,
  'NF-O-USTANOVE-SRV: only ductus_app executes the six RPCs, the helpers are private to their owner'
);
SELECT is(pg_temp.ask(a.actor, q.sql), CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('NF-O-USTANOVE-SRV: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_create_institution', $$ SELECT count(*)::text FROM app.operator_create_institution('demo-srv', 'Demo ustanova', 'demo-srv.invalid', 'https://idp.demo-srv.invalid', 1, 1, 1, 1, 'DEMO-ZAHTJEV-1') $$),
  ('app.operator_appoint_first_admin', $$ SELECT count(*)::text FROM app.operator_appoint_first_admin('fak-a', 'boris@a.example', 'DEMO-ZAHTJEV-1') $$),
  ('app.operator_put_institution_branding', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('fak-a', 'DEMO-ZAHTJEV-1', 'DEMO', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$),
  ('app.operator_institutions', $$ SELECT count(*)::text FROM app.operator_institutions(10) $$),
  ('app.operator_institution_onboarding', $$ SELECT count(*)::text FROM app.operator_institution_onboarding(10) $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.my_institution_onboarding(10)'),
  CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated' ELSE 'ZD403: not allowed' END,
  format('NF-O-USTANOVE-SRV: app.my_institution_onboarding, %s', a.actor))
FROM (VALUES ('vesna'), ('ana'), ('tomo'), ('boris'), ('closed'), ('anon')) AS a (actor);
-- NF-O-DNEVNIK-SRV: the log of the operator's actions. Only the web role
-- executes the three RPCs, the trigger function is the owner's alone. No
-- account of this file is an operator, so every account with a session gets
-- ZD403 from the operator's two; a confirmed administrator (Iva) reads the
-- rows of its own institution (none here), every other account ZD403, without
-- a session ZD401. The operator and the rows of either institution are in
-- 345-operator-action-log.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_action_record(text,uuid,text)', 'app.operator_action_log(uuid,integer)',
       'app.institution_operator_action_log(integer)', 'identity.operator_action_from_journal()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-O-DNEVNIK-SRV: only ductus_app executes the three RPCs, the trigger function is private to its owner'
);
-- ARH-S9d: the reads by a list of actions follow the same rules; the rows of
-- every source are the owner's alone (428-operator-action-sources.sql).
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_action_log(uuid,integer,text[])',
       'app.institution_operator_action_log(integer,text[])', 'identity.operator_action_rows(text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND NOT (r.rolname = 'ductus_app' AND f LIKE 'app.%') $$,
  'ARH-S9d: only ductus_app executes the two reads, the rows of every source are private to their owner'
);
SELECT is(pg_temp.ask(a.actor, q.sql),
  CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated'
       WHEN q.fn = 'app.institution_operator_action_log' AND a.actor = 'iva' THEN '0' ELSE 'ZD403: forbidden' END,
  format('NF-O-DNEVNIK-SRV: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_action_record', $$ SELECT count(*)::text FROM app.operator_action_record('sign_in', NULL, 'succeeded') $$),
  ('app.operator_action_log', $$ SELECT count(*)::text FROM app.operator_action_log(NULL, 10) $$),
  ('app.institution_operator_action_log', $$ SELECT count(*)::text FROM app.institution_operator_action_log(10) $$),
  ('app.operator_action_log', $$ SELECT count(*)::text FROM app.operator_action_log(NULL, 10, ARRAY['alarm']) $$),
  ('app.institution_operator_action_log', $$ SELECT count(*)::text FROM app.institution_operator_action_log(10, ARRAY['alarm']) $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
-- NF-O-PRIJAVE-SRV: the operator's inbox of problem reports. Only the web role
-- executes the four RPCs, the guard is the owner's alone. No account of this
-- file is an operator, so every account with a session gets ZD403 from the
-- operator's two; a confirmed administrator (Iva) escalates only a report of
-- her own institution that reaches her, so a well-formed reference of no
-- report is ZD404, every other account ZD403; the own reports are read by any
-- account with a session (none exist here); without a session ZD401. The
-- operator, the escalation and the reports of either institution are in
-- 360-operator-problem-report-inbox.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.operator_problem_reports(integer)', 'app.operator_problem_report_update(text,text,uuid)',
       'app.escalate_problem_report(text)', 'app.my_problem_reports(integer)',
       'identity.operator_problem_report_guard()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-O-PRIJAVE-SRV: only ductus_app executes the four RPCs, the guard is private to its owner'
);
SELECT is(pg_temp.ask(a.actor, q.sql),
  CASE WHEN a.actor IN ('closed', 'anon') THEN 'ZD401: not authenticated'
       WHEN q.fn = 'app.my_problem_reports' THEN '0'
       WHEN q.fn = 'app.escalate_problem_report' AND a.actor = 'iva' THEN 'ZD404: not found'
       ELSE 'ZD403: forbidden' END,
  format('NF-O-PRIJAVE-SRV: %s, %s', q.fn, a.actor))
FROM (VALUES
  ('app.operator_problem_reports', $$ SELECT count(*)::text FROM app.operator_problem_reports(10) $$),
  ('app.operator_problem_report_update', $$ SELECT count(*)::text FROM app.operator_problem_report_update('PR-0000000000', 'in_progress', NULL) $$),
  ('app.escalate_problem_report', $$ SELECT count(*)::text FROM app.escalate_problem_report('PR-0000000000') $$),
  ('app.my_problem_reports', $$ SELECT count(*)::text FROM app.my_problem_reports(10) $$)
) AS q (fn, sql)
CROSS JOIN (VALUES ('iva'), ('vesna'), ('tomo'), ('closed'), ('anon')) AS a (actor);
-- MI-ALATI-SRV: the network engineer's tools. Only the web role executes the
-- three RPCs, the helpers are the owner's alone. No account of this file holds
-- a network engineer appointment, so only the confirmed administrators (Iva,
-- Lea; DOPUNA Ductus#2064 c.7569305021) start, read and finish runs of their
-- own institution; every other account ZD403, without a session ZD401. The
-- engineer, the other institution, the trail and the limits are in
-- 328-network-tools.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.network_tool_begin(text)', 'app.network_tool_finish(uuid,text,integer)',
       'app.network_tool_runs(integer)', 'app.network_tool_caller()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'MI-ALATI-SRV: only ductus_app and the owner execute the network tools'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.network_tool_actor()', 'identity.network_tool_run_guard()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'MI-ALATI-SRV: the helpers of the network tools are private to their owner'
);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.network_tool_begin('connection_check') $$), c.result,
  format('MI-ALATI-SRV: %s starts a connection check: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', '1'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('lea', '1'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.network_tool_runs(100)'), c.result,
  format('MI-ALATI-SRV: %s reads the runs of its institution: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', '1'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('lea', '1'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.network_tool_finish({nobody}, 'completed', 0) $$), c.result,
  format('MI-ALATI-SRV: %s finishes an unknown run: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', 'ZD404: not found'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('lea', 'ZD404: not found'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('iva', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 0) $$,
                                    (SELECT r.id FROM identity.network_tool_run r WHERE r.user_id = pg_temp.id('iva')))),
  '1', 'MI-ALATI-SRV: the administrator finishes its own run');
-- OP-PRAVA-ALATI: the caller's role for the tools, and a repair (cache_clear)
-- is the administrator's alone; the engineer's refused repair is in
-- 328-network-tools.sql.
SELECT is(pg_temp.ask(c.actor, 'SELECT actor_role FROM app.network_tool_caller()'), c.result,
  format('OP-PRAVA-ALATI: the tools role of %s: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', 'institution_admin'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('lea', 'institution_admin'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.network_tool_begin('cache_clear') $$), c.result,
  format('OP-PRAVA-ALATI: %s starts a cache clear: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', '1'), ('ana', 'ZD403: forbidden'),
  ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('lea', '1'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-STANJE-APP: the application switch. Only the web role executes the
-- three RPCs, the helpers are the owner's alone. Anyone reads the state, no
-- session needed; only an operator (identity.platform_operator: Petra, made
-- one above) switches it and reads its log, every other account ZD403,
-- without a session ZD401. Shapes, the log and its layers are in
-- 333-app-state.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.app_state()', 'app.set_app_state(text,text,text)', 'app.app_state_changes()',
       'identity.app_state_operator()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-STANJE-APP: only ductus_app and the owner execute the switch'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT state FROM app.app_state()'), 'running',
  format('SRV-STANJE-APP: %s reads the state of the application', c.actor))
FROM (VALUES ('anon'), ('closed'), ('ana'), ('iva')) AS c (actor);
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.set_app_state('stopped', 'matrix check', NULL) $$), c.result,
  format('SRV-STANJE-APP: %s stops the application: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated'),
  ('petra', '1')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.app_state_changes()'), c.result,
  format('SRV-STANJE-APP: %s reads the log of the switch: %s', c.actor, c.result))
FROM (VALUES
  ('petra', '1'), ('iva', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-1304 (plan M10.2, M10.7): the dry run of the data classes. Only the web
-- role executes it, with no institution from the caller; only the administrator
-- of the session's institution gets
-- the five counted classes, everyone else ZD403 or, without a session, ZD401.
-- The counts and the read-only proof are in 182-retention-dry-run.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname NOT IN ('ductus_app', 'ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.retention_candidates()', 'app.retention_evidence_candidates()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1304: only ductus_app and the owners execute the dry run'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.retention_candidates()'), c.result,
  format('SRV-1304: %s runs the dry run: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '5'), ('lea', '5'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-1301 (M10.0-S1): the erasure contract. The tombstones have forced RLS
-- and only their owner reaches them; only the retention role executes the
-- two erasure RPCs, and the private steps belong to the two table owners.
-- The rest (append-only, the access log guard, the tombstone) is in
-- 180-erasure-tombstone.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'SRV-1301: erasure has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'evidence.erasure'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_retention', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.erasure_append(text,text,text,uuid)', 'app.erasure_of(text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1301: only the retention role and the owner execute the erasure RPCs'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.erasure_recorded(text,text)', 'app.access_log_hash(uuid)', 'app.access_log_erase(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1301: the private erasure steps are only for the two table owners'
);
SELECT is(pg_temp.ask_as(c.role, 'anon', $$ SELECT count(*)::text FROM app.erasure_of('access_log', {nobody}) $$), c.result,
  format('SRV-1301: %s reads a tombstone: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function erasure_of'),
  ('ductus_identity', '42501: permission denied for function erasure_of'),
  ('ductus_worker', '42501: permission denied for function erasure_of'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_retention', '0')
) AS c (role, result);
-- SRV-1303 (M10.0-S2): the scheduled purge of ended sessions. Only the
-- retention role and the owner of identity.session execute it; the web role
-- does not. The cut here is a century back, so the call deletes nothing of
-- this file's fixtures. The rest is in 181-purge-ended-sessions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_retention', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.purge_ended_sessions(timestamptz)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1303: only the retention role and the owner execute the session purge'
);
SELECT is(pg_temp.ask_as(c.role, 'anon', $$ SELECT app.purge_ended_sessions(now() - interval '100 years')::text $$), c.result,
  format('SRV-1303: %s purges ended sessions: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function purge_ended_sessions'),
  ('ductus_worker', '42501: permission denied for function purge_ended_sessions'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_retention', '0')
) AS c (role, result);
-- SRV-1305 (M10.3): legal hold. The holds have forced RLS and only their
-- owner reaches them; the web role runs the three administrator RPCs, the
-- retention role only asks whether a subject is held, and no application role
-- runs the operator's release. The rest is in 212-legal-hold.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'SRV-1305: legal_hold has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'evidence.legal_hold'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['evidence.operator_release_legal_hold(uuid,text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1305: only the owner executes the operator''s release'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.legal_holds()'), c.result,
  format('SRV-1305: %s lists the legal holds: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '0'), ('lea', '0'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- R-94: the hashes of the PDFs issued from a submission. The table has forced RLS and only its
-- owner reaches it; the web role runs two RPCs that open with the relation to the work. The rest
-- is in 579-issued-work-file.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'R-94: issued_work_file has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'evidence.issued_work_file'::regclass;
SELECT is(pg_temp.ask(c.actor, $$ SELECT coalesce(app.submitted_file_revision('nema-rada', repeat('a', 64))::text, 'other') $$), c.result,
  format('R-94: %s asks about a file of an unknown work: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask_as(c.role, 'iva', $$ SELECT app.is_on_legal_hold('work', 'doc-a')::text $$), c.result,
  format('SRV-1305: %s asks whether a work is held: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function is_on_legal_hold'),
  ('ductus_worker', '42501: permission denied for function is_on_legal_hold'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_retention', 'false')
) AS c (role, result);
-- R-152: the withheld items of a legal hold. The table has forced RLS and only
-- its owner reaches it; the web role runs the two administrator RPCs. The rest
-- is in 573-withheld-item.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  'R-152: withheld_item has forced RLS and no privilege outside its owner')
  FROM pg_class c WHERE c.oid = 'evidence.withheld_item'::regclass;
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.withheld_items(gen_random_uuid())'), c.result,
  format('R-152: %s lists the withheld items of an unknown hold: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD404: not found'), ('lea', 'ZD404: not found'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- SRV-1307 (M10.5): the export of a student's own data. Both tables have
-- forced RLS and only their owner reaches them; no application role runs the
-- operator's clerk procedures; the fixture has no clerk, so nobody requests,
-- and only an administrator of the institution gets as far as the request.
-- The worker alone runs its steps, the web role alone the link. The rest is in
-- 184-student-data-export.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner),
  format('SRV-1307: %s has forced RLS and no privilege outside its owner', c.relname))
  FROM pg_class c WHERE c.oid IN ('app.registry_clerk'::regclass, 'app.student_data_export'::regclass);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.appoint_registry_clerk(uuid,text)', 'app.revoke_registry_clerk(uuid,text)',
                             'app.student_data_export_actor()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1307: only the owner executes the clerk procedures and the private actor step'
);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.student_data_exports()'), c.result,
  format('SRV-1307: %s lists the data exports: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '0'), ('lea', '0'), ('vesna', '0'), ('ana', '0'), ('tomo', '0'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, $$ SELECT app.request_student_data_export({ana}, true, 'Provjera 1/2026')::text $$),
  c.result, format('SRV-1307: %s requests a data export: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, $$ SELECT app.approve_student_data_export({nobody}, 'Posao 1/2026')::text $$),
  c.result, format('SRV-1307: %s approves a data export: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD404: not found'), ('lea', 'ZD404: not found'), ('vesna', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask_as(c.role, 'anon', 'SELECT app.worker_expire_student_data_exports()::text'), c.result,
  format('SRV-1307: %s expires the export links: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function worker_expire_student_data_exports'),
  ('ductus_retention', '42501: permission denied for function worker_expire_student_data_exports'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '0')
) AS c (role, result);
SELECT is(pg_temp.ask_as(c.role, 'anon',
    $$ SELECT export_id::text FROM app.consume_student_data_export(sha256('izmisljeni-token'::bytea)) $$),
  c.result, format('SRV-1307: %s uses an export link: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', 'ZD410: gone'),
  ('ductus_retention', '42501: permission denied for function consume_student_data_export'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '42501: permission denied for function consume_student_data_export')
) AS c (role, result);
-- SRV-1308 (M10.5): the worker's reads of the package of an approved export.
-- Only the worker runs them; the fixture has no export, so they read nothing.
-- The private subject step is the evidence role's alone. The rest is in
-- 185-student-data-export-contents.sql.
SELECT is(pg_temp.ask_as(c.role, 'anon', format('SELECT count(*)::text FROM app.%s(%L)', c.fn,
    '00000000-0000-4000-8000-0000000001ff')), c.result,
  format('SRV-1308: %s reads %s: %s', c.role, c.fn, c.result))
FROM (VALUES
  ('ductus_app', 'worker_student_data_export_submissions', '42501: permission denied for function worker_student_data_export_submissions'),
  ('ductus_retention', 'worker_student_data_export_submissions', '42501: permission denied for function worker_student_data_export_submissions'),
  ('ductus_auth', 'worker_student_data_export_submissions', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_submissions', '0'),
  ('ductus_app', 'worker_student_data_export_notes', '42501: permission denied for function worker_student_data_export_notes'),
  ('ductus_retention', 'worker_student_data_export_notes', '42501: permission denied for function worker_student_data_export_notes'),
  ('ductus_auth', 'worker_student_data_export_notes', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_notes', '0'),
  ('ductus_app', 'worker_student_data_export_access_log', '42501: permission denied for function worker_student_data_export_access_log'),
  ('ductus_retention', 'worker_student_data_export_access_log', '42501: permission denied for function worker_student_data_export_access_log'),
  ('ductus_auth', 'worker_student_data_export_access_log', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_access_log', '0'),
  -- F4-1.1-4-6-SRV: the confirmation codes of the package (287-student-data-export-confirmation-codes.sql).
  ('ductus_app', 'worker_student_data_export_confirmation_codes', '42501: permission denied for function worker_student_data_export_confirmation_codes'),
  ('ductus_retention', 'worker_student_data_export_confirmation_codes', '42501: permission denied for function worker_student_data_export_confirmation_codes'),
  ('ductus_auth', 'worker_student_data_export_confirmation_codes', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_confirmation_codes', '0'),
  -- TEH-54: the contents of the submissions of the package (567-submission-contents.sql).
  ('ductus_app', 'worker_student_data_export_submission_contents', '42501: permission denied for function worker_student_data_export_submission_contents'),
  ('ductus_retention', 'worker_student_data_export_submission_contents', '42501: permission denied for function worker_student_data_export_submission_contents'),
  ('ductus_auth', 'worker_student_data_export_submission_contents', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_submission_contents', '0'),
  -- The titles for the receipts of the package (601-submission-titles.sql).
  ('ductus_app', 'worker_student_data_export_submission_titles', '42501: permission denied for function worker_student_data_export_submission_titles'),
  ('ductus_retention', 'worker_student_data_export_submission_titles', '42501: permission denied for function worker_student_data_export_submission_titles'),
  ('ductus_auth', 'worker_student_data_export_submission_titles', '42501: permission denied for schema app'),
  ('ductus_worker', 'worker_student_data_export_submission_titles', '0')
) AS c (role, fn, result);
-- SRV-DNEVNIK-WORKER-PRAVA: the two reads of the nightly chain check of the
-- writing record. Only the worker runs them; the fixture has no segment in the
-- window and no package of this id, so they read nothing. The rest is in
-- 356-worker-nightly-chain-reads.sql.
SELECT is(pg_temp.ask_as(c.role, 'anon', c.sql), c.result,
  format('SRV-DNEVNIK-WORKER-PRAVA: %s reads %s: %s', c.role, c.fn, c.result))
FROM (VALUES
  ('worker_packages_with_segments_between', 'SELECT count(*)::text FROM app.worker_packages_with_segments_between(''00000000-0000-4000-8000-0000000001ff''::uuid, ''2026-12-12T00:00:00Z''::timestamptz, ''2026-12-13T00:00:00Z''::timestamptz, NULL, 10)'),
  ('worker_package_signed_chain', 'SELECT count(*)::text FROM app.worker_package_signed_chain(''00000000-0000-4000-8000-0000000001ff''::uuid, ''pkg-matrix'')'),
  -- IP-17: the check of the writing record by parts (510-chain-part-check.sql).
  ('worker_packages_next_chain_part', 'SELECT count(*)::text FROM app.worker_packages_next_chain_part(''00000000-0000-4000-8000-0000000001ff''::uuid, 1, 10, 1024, '''', 10)'),
  ('worker_package_chain_part', 'SELECT count(*)::text FROM app.worker_package_chain_part(''00000000-0000-4000-8000-0000000001ff''::uuid, ''pkg-matrix'', 0, NULL, 10, 1024)'),
  ('worker_record_chain_part', 'SELECT count(*)::text FROM app.worker_record_chain_part(''00000000-0000-4000-8000-0000000001ff''::uuid, ''pkg-matrix'', 1, ''verified'', 0, NULL, 1, 1, repeat(''a'', 64), repeat(''a'', 64), repeat(''a'', 64), ARRAY[''key'']) AS r (outcome) WHERE r.outcome <> ''not_found''')
) AS f (fn, sql)
CROSS JOIN LATERAL (VALUES
  ('ductus_app', '42501: permission denied for function ' || f.fn),
  ('ductus_retention', '42501: permission denied for function ' || f.fn),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '0')
) AS r (role, result)
CROSS JOIN LATERAL (SELECT r.role, f.fn, f.sql, r.result) AS c (role, fn, sql, result);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.student_data_export_subject(uuid)'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.student_data_export_subject(uuid)', 'EXECUTE') $$,
  'SRV-1308: only the identity owner and the evidence reads execute the private subject step'
);
-- NF-S-IZVOZ-SVE-SRV: the person's own export of all their works. Only the
-- web role asks, with a session (the actor comes from it); only the worker
-- runs the self job and its reads (the fixture has no export, so they read
-- nothing); the two private steps stay with their owners. The rest is in
-- 355-student-data-export-self.sql.
SELECT is(pg_temp.ask(c.actor, $$ SELECT app.request_own_student_data_export('\x00'::bytea)::text $$), c.result,
  format('NF-S-IZVOZ-SVE-SRV: %s asks for an own export with a malformed link hash: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'ZD422: invalid input'), ('tomo', 'ZD422: invalid input'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask_as(c.role, 'anon', 'SELECT app.request_own_student_data_export(NULL)::text'), c.result,
  format('NF-S-IZVOZ-SVE-SRV: %s asks for an own export: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', 'ZD401: not authenticated'),
  ('ductus_retention', '42501: permission denied for function request_own_student_data_export'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '42501: permission denied for function request_own_student_data_export')
) AS c (role, result);
SELECT is(pg_temp.ask_as(c.role, 'anon', format('SELECT count(*)::text FROM app.%s(%L)', c.fn,
    '00000000-0000-4000-8000-0000000001ff')), c.result,
  format('NF-S-IZVOZ-SVE-SRV: %s reads %s: %s', c.role, c.fn, c.result))
FROM (VALUES ('worker_own_student_data_export_works'), ('worker_own_student_data_export_submission_documents'),
             ('worker_own_student_data_export_declarations'), ('worker_own_student_data_export_evidence'),
             ('worker_own_student_data_export_keys'), ('worker_own_student_data_export_team_works'),
             ('worker_own_student_data_export_citation_styles'), ('worker_own_student_data_export_pictures'),
             ('worker_own_student_data_export_drawings'), ('worker_own_student_data_export_research_attachments'),
             ('worker_own_student_data_export_print_fields')) AS f (fn)
CROSS JOIN LATERAL (VALUES
  ('ductus_app', f.fn, '42501: permission denied for function ' || f.fn),
  ('ductus_retention', f.fn, '42501: permission denied for function ' || f.fn),
  ('ductus_auth', f.fn, '42501: permission denied for schema app'),
  ('ductus_worker', f.fn, '0')
) AS c (role, fn, result);
SELECT is(pg_temp.ask_as(c.role, 'anon', $$ SELECT count(*)::text
    FROM app.worker_own_student_data_export_versions('00000000-0000-4000-8000-0000000001ff', 1048576) $$),
  c.result, format('TEH-140: %s reads the saved versions of an own export: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function worker_own_student_data_export_versions'),
  ('ductus_retention', '42501: permission denied for function worker_own_student_data_export_versions'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '0')
) AS c (role, result);
SELECT is(pg_temp.ask_as(c.role, 'anon', 'SELECT count(*)::text FROM app.worker_own_student_data_exports_to_prepare()'),
  c.result, format('NF-S-IZVOZ-SVE-SRV: %s lists the own exports to prepare: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function worker_own_student_data_exports_to_prepare'),
  ('ductus_retention', '42501: permission denied for function worker_own_student_data_exports_to_prepare'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', '0')
) AS c (role, result);
SELECT is(pg_temp.ask_as(c.role, 'anon',
    $$ SELECT app.worker_mark_own_student_data_export_ready('00000000-0000-4000-8000-0000000001ff')::text $$),
  c.result, format('NF-S-IZVOZ-SVE-SRV: %s marks an own export ready: %s', c.role, c.result))
FROM (VALUES
  ('ductus_app', '42501: permission denied for function worker_mark_own_student_data_export_ready'),
  ('ductus_retention', '42501: permission denied for function worker_mark_own_student_data_export_ready'),
  ('ductus_auth', '42501: permission denied for schema app'),
  ('ductus_worker', 'ZD404: not found')
) AS c (role, result);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.own_student_data_export_subject(uuid)',
                             'app.own_student_data_export_documents(uuid)',
                             'app.student_shared_document_teams(uuid)',
                             'app.student_data_export_submission_ids(uuid)',
                             'app.student_data_export_document_ids(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-S-IZVOZ-SVE-SRV: only the identity and evidence owners execute the private steps'
);
INSERT INTO ref VALUES ('rq',pg_temp.ask('ana', $$ SELECT institution.request_mentorship({vesna}, 'bachelor_thesis') $$));
SELECT matches((SELECT val FROM ref WHERE name = 'rq'), '^[0-9a-f-]{36}$', 'SRV-28: Ana asks Vesna to mentor a thesis');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.teacher_mentorship_requests()', 'app.approve_mentorship_request_with_work(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-31: the application role and owner execute the two RPCs'
);
SELECT ok(has_function_privilege('ductus_app', 'app.teacher_mentorship_requests()', 'EXECUTE')
       AND has_function_privilege('ductus_app', 'app.approve_mentorship_request_with_work(uuid)', 'EXECUTE'),
  'SRV-31: the application role can call both RPCs');
SELECT is(
  pg_temp.ask(c.actor, $$ SELECT count(*) FROM app.teacher_mentorship_requests() WHERE request_id = {rq} $$),
  c.rows, 'SRV-31: request visibility for ' || c.actor
)
FROM (VALUES ('vesna', '1'), ('marko', '0'), ('ana', '0'), ('iva', '0'), ('petra', '0'), ('anon', '0')) AS c (actor, rows);
SELECT is(
  left(pg_temp.ask(c.actor, $$ SELECT app.approve_mentorship_request_with_work({rq}) $$), 5),
  c.code, 'SRV-31: approval refused for ' || c.actor
)
FROM (VALUES ('marko', 'ZD403'), ('ana', 'ZD403'), ('iva', 'ZD403'), ('petra', 'ZD403'),
             ('tomo', 'ZD403'), ('anon', 'ZD401')) AS c (actor, code);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.approve_mentorship_request_once(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1407: only the application role and the owner execute the idempotent approval'
);
SELECT ok(has_function_privilege('ductus_app', 'app.approve_mentorship_request_once(uuid)', 'EXECUTE'),
  'SRV-1407: the application role can call the idempotent approval');
SELECT is(
  left(pg_temp.ask(c.actor, $$ SELECT app.approve_mentorship_request_once({rq}) $$), 5),
  c.code, 'SRV-1407: idempotent approval refused for ' || c.actor
)
FROM (VALUES ('marko', 'ZD403'), ('ana', 'ZD403'), ('iva', 'ZD403'), ('petra', 'ZD403'),
             ('tomo', 'ZD403'), ('anon', 'ZD401')) AS c (actor, code);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT institution.decline_mentorship_request({rq}, NULL)::text $$), 1, 5), c.outcome,
  format('SRV-28: %s declines Ana''s request to Vesna: %s', c.actor, c.outcome)
)
FROM (VALUES (1, 'marko', 'ZD403'), (2, 'ana', 'ZD403'), (3, 'iva', 'ZD403'), (4, 'petra', 'ZD403'),
             (5, 'tomo', 'ZD403'), (6, 'vesna', 'true')) AS c (n, actor, outcome)
ORDER BY c.n;
-- SRV-1414: the student's own requests and the teachers a student may ask.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.student_mentorship_requests()', 'app.student_mentor_candidates()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1414: only the application role and the owner execute the student mentorship reads'
);
SELECT ok(has_function_privilege('ductus_app', 'app.student_mentorship_requests()', 'EXECUTE')
       AND has_function_privilege('ductus_app', 'app.student_mentor_candidates()', 'EXECUTE'),
  'SRV-1414: the application role can call both student mentorship reads');
-- IDN-17-SRV: the refusal is for a teacher without the student status, which
-- the fixture gives to everyone; a person who is both is in 520.
CREATE TEMP TABLE held_status AS SELECT * FROM identity.student_affiliation
 WHERE user_id IN (pg_temp.id('vesna'), pg_temp.id('marko'), pg_temp.id('petra'));
DELETE FROM identity.student_affiliation a USING held_status h WHERE a.user_id = h.user_id;
SELECT is(
  pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(state, ','), '') FROM app.student_mentorship_requests()
                          WHERE request_id = {rq} $$),
  c.result, format('SRV-1414: %s reads Ana''s request among the own: %s', c.actor, c.result)
)
FROM (VALUES ('ana', 'declined'), ('dora', ''), ('boris', ''), ('iva', ''), ('nina', ''), ('tomo', ''),
             ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);
SELECT is(
  pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(p.name, ',' ORDER BY p.name), '')
                          FROM app.student_mentor_candidates() m JOIN person p ON p.id = m.teacher_id $$),
  c.result, format('SRV-1414: %s may ask: %s', c.actor, c.result)
)
FROM (VALUES ('ana', 'marko,vesna'), ('boris', 'marko,vesna'), ('nina', 'marko,vesna'), ('tomo', 'petra'),
             ('vesna', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);
INSERT INTO identity.student_affiliation SELECT * FROM held_status;

-- 1e. SRV-7B: the sources of a work (institution.work_source) only through
-- its three RPCs; the web role has no privilege or policy on the table. One
-- cell per actor on Z1 of K1 and Z3 of fak-b; the rest of the matrix (record
-- shape, DOI and ISBN, the bound, a teacher's source, seminar group,
-- collaborator, mentor) is in 149-work-source.sql.
CREATE FUNCTION pg_temp.source_json() RETURNS text LANGUAGE sql AS $$
  SELECT '{"id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "type": "book", "year": 2024, '
         '"authors": [{"kind": "person", "family": "Izmišljenić", "given": "Mara"}], '
         '"title": "Kućno kompostiranje", "place": "Zagreb", "publisher": "Izmišljena naklada"}'
$$;
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM institution.save_work_source(%s, %L::jsonb)',
                                     c.assignment, pg_temp.source_json())), 1, 5),
  c.outcome, format('SRV-7B: %s saves a source on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ok'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'),
  ('lea', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'), ('petra', '{z3}', 'ZD403'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.work_sources(%s, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('SRV-7B: %s reads the sources of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', '1'), ('ana', '{z1}', '{ana}', '1'), ('vesna', '{z1}', '{ana}', '1'),
  ('dora', '{z1}', '{ana}', 'ZD403'), ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'),
  ('boris', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('petra', '{z3}', '{tomo}', '1'),
  ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
-- ED-POB-26-SRV: the two RPCs of the same table for a v5 record, one cell per actor; the source
-- saved on Z1 above is changed in place. The rest is in 520-work-source-records.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM institution.save_work_source_record(%s, %L::jsonb, NULL, NULL, false, false)',
                                     c.assignment, pg_temp.source_json())), 1, 5),
  c.outcome, format('ED-POB-26: %s saves a v5 source on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ok'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'),
  ('lea', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'), ('petra', '{z3}', 'ZD403'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.work_source_records(%s)', c.assignment)), 1, 5),
  c.result, format('ED-POB-26: %s reads the v5 sources of the own work on %s: %s', c.actor, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', '1'), ('dora', '{z1}', '1'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('petra', '{z3}', 'ZD403'),
  ('tomo', '{z3}', '1'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, result);
-- ED-FAK-04-SRV: the same for the two RPCs of every type. The rest is in 555-work-source-entries.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM institution.save_work_source_entry(%s, %L::jsonb, NULL, NULL, false, false)',
                                     c.assignment, pg_temp.source_json())), 1, 5),
  c.outcome, format('ED-FAK-04: %s saves a source of any type on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ok'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'),
  ('lea', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'), ('petra', '{z3}', 'ZD403'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.work_source_entries(%s)', c.assignment)), 1, 5),
  c.result, format('ED-FAK-04: %s reads every source of the own work on %s: %s', c.actor, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', '1'), ('dora', '{z1}', '1'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('petra', '{z3}', 'ZD403'),
  ('tomo', '{z3}', '1'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, result);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT institution.delete_work_source({z1}, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')::text $$), 1, 5),
  c.outcome, format('SRV-7B: %s removes the source on Z1: %s', c.actor, c.outcome)
)
FROM (VALUES (1, 'vesna', 'ZD403'), (2, 'marko', 'ZD403'), (3, 'dora', 'true'), (4, 'dora', 'false'))
  AS c (n, actor, outcome)
ORDER BY c.n;
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT ''ok'' FROM institution.save_teacher_work_source(%s, %s, %L::jsonb, ''required'')',
    c.assignment, c.student, replace(pg_temp.source_json(), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                                     'cccccccc-cccc-4ccc-8ccc-cccccccccccc'))), 1, 5),
  c.outcome, format('SRV-7B: %s adds a required source to the work of %s on %s: %s', c.actor, c.student, c.assignment, c.outcome)
)
FROM (VALUES
  ('vesna', '{z1}', '{ana}', 'ok'), ('marko', '{z1}', '{ana}', 'ZD403'), ('ana', '{z1}', '{ana}', 'ZD403'),
  ('dora', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('nina', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('petra', '{z3}', '{tomo}', 'ok'),
  ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT institution.delete_teacher_work_source({z1}, {ana}, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')::text $$), 1, 5),
  c.outcome, format('SRV-7B: %s removes the required source of Ana on Z1: %s', c.actor, c.outcome)
)
FROM (VALUES (1, 'ana', 'ZD403'), (2, 'marko', 'ZD403'), (3, 'vesna', 'true'), (4, 'vesna', 'false'))
  AS c (n, actor, outcome)
ORDER BY c.n;

-- 1f. SRV-9A: the versions of a work only through app.read_work_versions; its
-- reader of the evidence rows is never the web role's. This fixture has no
-- work, so every signed-in actor gets the one answer for a missing document;
-- the owner, the teacher, the cut, the pages and the access log are in
-- 152-work-versions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_work_versions(text,bigint)', 'app.read_shown_versions(text,boolean,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_version_rows(text,bigint)', 'app.shown_checkpoint_matches(text,bigint,boolean,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-9A: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  ARRAY[
    substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.read_work_versions('doc-nema') $$), 1, 9),
    substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.read_shown_versions('doc-nema', false, repeat('a',64)) $$), 1, 9)
  ],
  ARRAY[c.outcome, c.outcome], format('SRV-9A: %s reads the versions of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f2. SRV-1310: the source of the DOCX export of a work only through
-- app.read_work_export; its reader of the evidence rows is never the web
-- role's. The owner, the teacher, the version and the access log are in
-- 153-work-export.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_work_export(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_export_rows(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1310: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.read_work_export('doc-nema') $$), 1, 9),
  c.outcome, format('SRV-1310: %s reads the export source of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-bis. INT-21 C: the record of a restore (evidence.revision_restore) only
-- through app.record_revision_restore; the table has forced RLS and no right
-- for a runtime role, and the helper that writes is never the web role's. This
-- fixture has no work, so every signed-in actor gets the one answer for a
-- missing document, as for a malformed id; the owner (recorded,
-- already_recorded, no_matching_revision), the teacher, another student and
-- an owner of another work are in 227-revision-restore.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                         'ductus_identity', 'public']) r
               WHERE has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) = '{}'
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'evidence' AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_evidence'::name] AND p.cmd = 'ALL') = ARRAY['evidence_revision_restore_owner']
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'evidence' AND p.tablename = c.relname) = 1,
  'INT-21 C: evidence.revision_restore has forced RLS and only the evidence owner has access')
  FROM pg_class c WHERE c.oid = to_regclass('evidence.revision_restore');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.record_revision_restore(text,bigint)',
                            'app.record_revision_restore(text,bigint,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.revision_restore_record(text,bigint)',
                            'app.revision_restore_record(text,bigint,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'INT-21 C: only ductus_app and the owner execute the record; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore('doc-nema', 1) $$), 1, 9),
  c.outcome, format('INT-21 C: %s records a restore of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(
  pg_temp.ask('ana', format($$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore(%L, 1) $$, d.id)),
  'not_found', 'INT-21 C: a malformed id gets the answer for a missing work: ' || d.label)
FROM (VALUES ('', 'empty'), (' doc-nema', 'a blank at its edge'), ('doc' || chr(1), 'a control character'))
  AS d (id, label);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore('doc-nema', 0) $$),
  'ZD422: invalid input', 'INT-21 C: a revision below 1 is refused before the access');

-- The exact-revision entry has the same closed authority as the legacy entry.
-- Successful exact bindings and repeated hashes are exercised in 227.
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore('doc-nema', 1, 2) $$), 1, 9),
  c.outcome, format('INT-21 C exact: %s records a restore of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(
  pg_temp.ask('ana', format($$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore(%L, 1, 2) $$, d.id)),
  'not_found', 'INT-21 C exact: a malformed id gets the answer for a missing work: ' || d.label)
FROM (VALUES ('', 'empty'), (' doc-nema', 'a blank at its edge'), ('doc' || chr(1), 'a control character'))
  AS d (id, label);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore('doc-nema', 0, 2) $$),
  'ZD422: invalid input', 'INT-21 C exact: a source below 1 is refused before the access');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(outcome, ',') FROM app.record_revision_restore('doc-nema', 1, 1) $$),
  'ZD422: invalid input', 'INT-21 C exact: the target must follow the source');

-- 1f-bis-2. 3-R19: the record of one restored paragraph
-- (evidence.paragraph_restore), written only through
-- app.record_paragraph_restore and read only through
-- app.read_replay_paragraph_restores. This fixture has no work, so every
-- signed-in actor gets the answer for a missing document and reads no row;
-- the owner, the teacher, another student and the cut are in
-- 589-paragraph-restore.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                         'ductus_identity', 'public']) r
               WHERE has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) = '{}'
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'evidence' AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_evidence'::name] AND p.cmd = 'ALL') = ARRAY['evidence_paragraph_restore_owner']
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'evidence' AND p.tablename = c.relname) = 1,
  '3-R19: evidence.paragraph_restore has forced RLS and only the evidence owner has access')
  FROM pg_class c WHERE c.oid = to_regclass('evidence.paragraph_restore');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.record_paragraph_restore(text,bigint,bigint,uuid)',
                            'app.read_replay_paragraph_restores(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.paragraph_restore_record(text,bigint,bigint,uuid)',
                            'app.replay_paragraph_restore_marks(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute app.paragraph_content'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_evidence'
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.paragraph_content(jsonb,uuid)', 'EXECUTE') $$,
  '3-R19: only ductus_app and the owner execute the entries; only the identity role and the owner the helpers'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.record_paragraph_restore(
    'doc-nema', 1, 2, '00000000-0000-4000-8000-00000000b001') $$), 1, 9),
  c.outcome, format('3-R19: %s records a restored paragraph of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(
  pg_temp.ask('ana', format($$ SELECT string_agg(outcome, ',') FROM app.record_paragraph_restore(
    %L, 1, 2, '00000000-0000-4000-8000-00000000b001') $$, d.id)),
  'not_found', '3-R19: a malformed id gets the answer for a missing work: ' || d.label)
FROM (VALUES ('', 'empty'), (' doc-nema', 'a blank at its edge'), ('doc' || chr(1), 'a control character'))
  AS d (id, label);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(outcome, ',') FROM app.record_paragraph_restore('doc-nema', 1, 2, NULL) $$),
  'ZD422: invalid input', '3-R19: no paragraph is refused before the access');
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_paragraph_restores('doc-nema') $$), 1, 9),
  c.outcome, format('3-R19: %s reads the restored paragraphs of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-quater. SRV-ED-VERZIJA-TOCKA: the names of saved points
-- (evidence.revision_point) only through app.record_revision_point and
-- app.read_work_version_points; the table has forced RLS and no right for a
-- runtime role, and the helpers are never the web role's. This fixture has
-- no work, so every signed-in actor gets the one answer for a missing
-- document; the owner, the teacher, another student and an owner of another
-- work are in 312-revision-point.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                         'ductus_identity', 'public']) r
               WHERE has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) = '{}'
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'evidence' AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_evidence'::name] AND p.cmd = 'ALL') = ARRAY['evidence_revision_point_owner']
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'evidence' AND p.tablename = c.relname) = 1,
  'SRV-ED-VERZIJA-TOCKA: evidence.revision_point has forced RLS and only the evidence owner has access')
  FROM pg_class c WHERE c.oid = to_regclass('evidence.revision_point');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.record_revision_point(text,text)', 'app.record_revision_point_with_key(text,uuid,text)',
                               'app.read_work_version_points(text,bigint[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.revision_point_record(text,text)', 'app.work_version_point_rows(text,bigint[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-ED-VERZIJA-TOCKA: only ductus_app and the owner execute the entries; only the identity role and the owner the helpers'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.record_revision_point('doc-nema', 'Točka') $$), 1, 9),
  c.outcome, format('SRV-ED-VERZIJA-TOCKA: %s names a point of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
-- ARH-S9b: the same with a request key; the works and the repeats are in 491-request-key-revision-point.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',')
    FROM app.record_revision_point_with_key('doc-nema', '00000000-0000-4000-8000-000000049100', 'Točka') $$), 1, 9),
  c.outcome, format('ARH-S9b: %s names a point of a missing work with a key: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT string_agg(outcome, ',') FROM app.read_work_version_points('doc-nema', ARRAY[1]::bigint[]) $$), 1, 9),
  c.outcome, format('SRV-ED-VERZIJA-TOCKA: %s reads the points of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', 'not_found'), ('dora', 'not_found'), ('vesna', 'not_found'), ('marko', 'not_found'),
  ('iva', 'not_found'), ('boris', 'not_found'), ('nina', 'not_found'), ('tomo', 'not_found'),
  ('lea', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(outcome, ',') FROM app.record_revision_point('doc-nema', ' ') $$),
  'ZD422: invalid input', 'SRV-ED-VERZIJA-TOCKA: a malformed name is refused before the access');

-- 1f-ter. F4-EDI-R05-SRV (B1): the resolution of a revision committed over a
-- conflict (evidence.revision_resolution) is written only through the
-- 11-argument app.commit_evidence_segment and read only through
-- app.read_replay_resolutions; the table has forced RLS and no right for a
-- runtime role. This fixture has no work, so every signed-in actor reads no
-- row; the owner, the teacher, a stranger and the cut are in
-- 289-evidence-revision-resolution.sql.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                         'ductus_identity', 'public']) r
               WHERE has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) = '{}'
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'evidence' AND p.tablename = c.relname
        AND p.roles = ARRAY['ductus_evidence'::name] AND p.cmd = 'ALL') = ARRAY['evidence_revision_resolution_owner']
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'evidence' AND p.tablename = c.relname) = 1,
  'F4-EDI-R05-SRV: evidence.revision_resolution has forced RLS and only the evidence owner has access')
  FROM pg_class c WHERE c.oid = to_regclass('evidence.revision_resolution');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_resolutions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_resolution_marks(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'F4-EDI-R05-SRV: only ductus_app and the owners execute the commit and the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_resolutions('doc-nema') $$), 1, 9),
  c.outcome, format('F4-EDI-R05-SRV: %s reads the resolutions of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- OPORAVAK-SLANJA: the mark that earlier steps were not received before a
-- revision (evidence.steps_not_received) is written only through the
-- 12-argument app.commit_evidence_segment and read by nobody yet; the table has
-- forced RLS and no right for a runtime role (533-evidence-steps-not-received.sql).
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                         'ductus_identity', 'public']) r
               WHERE has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) = '{}'
    AND ARRAY(SELECT p.policyname || ' ' || p.cmd || ' ' || p.roles::text FROM pg_policies p
      WHERE p.schemaname = 'evidence' AND p.tablename = c.relname)
      = ARRAY['evidence_steps_not_received_owner ALL {ductus_evidence}'],
  'OPORAVAK-SLANJA: evidence.steps_not_received has forced RLS and only the evidence owner has access')
  FROM pg_class c WHERE c.oid = to_regclass('evidence.steps_not_received');

-- 1f-quater. REPRO-SESIJE-SRV: the writing sessions of a record (session and
-- acceptance minute of evidence.segment) are read only through
-- app.read_replay_sessions; no table and no right on one changes. This
-- fixture has no work, so every signed-in actor reads no row; the owner, the
-- teacher, a stranger and the cut are in 327-replay-sessions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_sessions(text)', 'app.read_replay_sessions_with_arrivals(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_segment_sessions(text,text[])', 'app.replay_arrival_flags(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'REPRO-SESIJE-SRV: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_sessions('doc-nema') $$), 1, 9),
  c.outcome, format('REPRO-SESIJE-SRV: %s reads the sessions of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-quater-a. IP-13: the author of every segment of a record is read only
-- through app.read_replay_authors; no table and no right on one changes. This
-- fixture has no work, so every signed-in actor reads no row; the members of
-- a team, its teacher, a stranger and hidden names are in
-- 508-replay-authors.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_authors(text)', 'app.replay_author_notice(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_segment_authors(text,text[])', 'app.replay_sender_starts(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'IP-13: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_authors('doc-nema') $$), 1, 9),
  c.outcome, format('IP-13: %s reads the authors of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(app.replay_author_notice('doc-nema')::text, '-') $$), 1, 9),
  c.outcome, format('IP-14: %s reads the notice of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_sessions_with_arrivals('doc-nema') $$), 1, 9),
  c.outcome, format('REPRO-SESIJE-SRV: %s reads the arrivals of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-quinquies. SRV-PRIJEDLOG-DNEVNIK: the accepted teacher's suggestions of
-- a record are read only through app.read_replay_suggestions; no table and no
-- right on one changes. This fixture has no work, so every signed-in actor
-- reads no row; the owner, the teacher, a stranger, the hashes and the cut
-- are in 365-replay-suggestions.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_suggestions(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_segment_revisions(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-PRIJEDLOG-DNEVNIK: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_suggestions('doc-nema') $$), 1, 9),
  c.outcome, format('SRV-PRIJEDLOG-DNEVNIK: %s reads the accepted suggestions of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-sexies. SRV-VRACANJE-VERZIJE-DNEVNIK: the restores of a record
-- (evidence.revision_restore joined to its segments) are read only through
-- app.read_replay_restores; no table and no right on one changes. This
-- fixture has no work, so every signed-in actor reads no row; the owner, the
-- teacher, a stranger and the cut are in 365-replay-restores.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_restores(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_restore_marks(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-VRACANJE-VERZIJE-DNEVNIK: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_restores('doc-nema') $$), 1, 9),
  c.outcome, format('SRV-VRACANJE-VERZIJE-DNEVNIK: %s reads the restores of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-sexies-2. OPORAVAK-SLANJA: the client's statement of a segment
-- (evidence.steps_not_received) is read only through
-- app.read_replay_steps_not_received; no table and no right on one changes.
-- This fixture has no work, so every signed-in actor reads no row; the owner,
-- the teacher, a stranger and the cut are in 535-replay-steps-not-received.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_replay_steps_not_received(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
     UNION ALL
     SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.replay_steps_not_received_marks(text,text[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'OPORAVAK-SLANJA: only ductus_app and the owner execute the read; only the identity role and the owner the helper'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_replay_steps_not_received('doc-nema') $$), 1, 9),
  c.outcome, format('OPORAVAK-SLANJA: %s reads the statements of a missing work: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-septies. VR-2b: the same marks for the process summary, only through
-- app.read_process_summary_restores; the owner, the teacher, a stranger, the
-- cut and the access log are in 509-process-summary-restores.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute the read'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.read_process_summary_restores(text)', 'EXECUTE') $$,
  'VR-2b: only ductus_app and the owner execute the read'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_process_summary_restores('doc-nema') $$), 1, 9),
  c.outcome, format('VR-2b: %s reads the restores of a missing work for its summary: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1f-octies. OS-2: the client's statement of a segment for the process summary,
-- only through app.read_process_summary_steps_not_received; the owner, the
-- teacher, a stranger, the cut and the access log are in
-- 541-process-summary-steps-not-received.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute the read'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.read_process_summary_steps_not_received(text,text)', 'EXECUTE') $$,
  'OS-2: only ductus_app and the owner execute the read'
);
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(segment_hash, ','), '-') FROM app.read_process_summary_steps_not_received('doc-nema', 'process_summary') $$), 1, 9),
  c.outcome, format('OS-2: %s reads the statements of a missing work for its summary: %s', c.actor, c.outcome)
)
FROM (VALUES
  ('ana', '-'), ('dora', '-'), ('vesna', '-'), ('marko', '-'),
  ('iva', '-'), ('boris', '-'), ('nina', '-'), ('tomo', '-'),
  ('lea', '-'), ('petra', '-'), ('anon', 'ZD401: no')
) AS c (actor, outcome);

-- 1g. SRV-10B: the attachments of a work (institution.work_attachment) only
-- through its three RPCs; the web role has no privilege or policy on the
-- table. One cell per actor on Z1 of K1 and Z3 of fak-b; the rest (shape,
-- bounds, the same bytes twice, append-only, seminar group, collaborator,
-- mentor) is in 156-work-attachment.sql. No submission or share exists for
-- these attachments; 603 and 604 test the respective disclosure paths.
CREATE FUNCTION pg_temp.attach(p_actor text, p_assignment text, p_sha text) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.add_work_attachment(%s, ''image/png'', 2048, %L, %L, 640, 480)',
    p_assignment, p_sha, 'privitci/' || p_sha)), 1, 5)
$$;
SELECT is(pg_temp.attach(c.actor, c.assignment, repeat(c.digit, 64)), c.outcome,
  format('SRV-10B: %s adds an attachment on %s: %s', c.actor, c.assignment, c.outcome))
FROM (VALUES
  ('ana', '{z1}', 'a', 'ok'), ('dora', '{z1}', 'b', 'ok'), ('vesna', '{z1}', 'c', 'ZD403'),
  ('marko', '{z1}', 'c', 'ZD403'), ('iva', '{z1}', 'c', 'ZD403'), ('boris', '{z1}', 'c', 'ZD403'),
  ('nina', '{z1}', 'c', 'ZD403'), ('tomo', '{z1}', 'c', 'ZD403'), ('lea', '{z1}', 'c', 'ZD403'),
  ('tomo', '{z3}', 'd', 'ok'), ('petra', '{z3}', 'c', 'ZD403'), ('anon', '{z1}', 'c', 'ZD401')
) AS c (actor, assignment, digit, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.work_attachments(%s, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('SRV-10B: %s reads the attachments of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', '1'), ('ana', '{z1}', '{ana}', '1'), ('vesna', '{z1}', '{ana}', '0'),
  ('dora', '{z1}', '{ana}', 'ZD403'), ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'),
  ('boris', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('petra', '{z3}', '{tomo}', '0'),
  ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
INSERT INTO ref VALUES ('att_ana', pg_temp.ask('ana', $$ SELECT id::text FROM institution.work_attachments({z1}) $$)),
                       ('att_tomo', pg_temp.ask('tomo', $$ SELECT id::text FROM institution.work_attachments({z3}) $$));
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT sha256 FROM institution.read_work_attachment(%s)', c.att)), 1, 5),
  c.result, format('SRV-10B: %s reads attachment %s by id: %s', c.actor, c.att, c.result)
)
FROM (VALUES
  ('ana', '{att_ana}', 'aaaaa'), ('vesna', '{att_ana}', 'ZD403'), ('dora', '{att_ana}', 'ZD403'),
  ('marko', '{att_ana}', 'ZD403'), ('iva', '{att_ana}', 'ZD403'), ('boris', '{att_ana}', 'ZD403'),
  ('nina', '{att_ana}', 'ZD403'), ('lea', '{att_ana}', 'ZD403'), ('petra', '{att_ana}', 'ZD403'),
  ('tomo', '{att_ana}', 'ZD403'), ('petra', '{att_tomo}', 'ZD403'), ('vesna', '{att_tomo}', 'ZD403'),
  ('ana', '''eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee''', 'ZD403'), ('anon', '{att_ana}', 'ZD401')
) AS c (actor, att, result);

-- 1g1. ED-POB-142-SRV: the blurred copy of a picture
-- (institution.work_attachment_blur) only through its two RPCs; the web role
-- has no privilege or policy on the table. Only the author links a copy and
-- lists the links. An authorized reader of a shared or submitted picture
-- gets the appropriate copy. A private picture and its blur stay private.
-- The rest (submitted versions, teams, mentors) is in
-- 583-work-attachment-blur.sql.
SELECT is(pg_temp.attach('ana', '{z1}', repeat('e', 64)), 'ok', 'ED-POB-142: ana adds the copy');
INSERT INTO ref SELECT 'copy_ana', id::text FROM institution.work_attachment WHERE sha256 = repeat('e', 64);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT created::text FROM institution.add_attachment_blur({z1}, {copy_ana}, %s)', c.original)), 1, 5),
  c.result, format('ED-POB-142: %s links the copy to %s on Z1: %s', c.actor, c.original, c.result))
FROM (VALUES
  (1, 'dora', '{att_ana}', 'ZD403'), (2, 'vesna', '{att_ana}', 'ZD403'), (3, 'marko', '{att_ana}', 'ZD403'),
  (4, 'iva', '{att_ana}', 'ZD403'), (5, 'boris', '{att_ana}', 'ZD403'), (6, 'nina', '{att_ana}', 'ZD403'),
  (7, 'tomo', '{att_ana}', 'ZD403'), (8, 'lea', '{att_ana}', 'ZD403'), (9, 'petra', '{att_ana}', 'ZD403'),
  (10, 'anon', '{att_ana}', 'ZD401'), (11, 'ana', '{att_tomo}', 'ZD403'), (12, 'ana', '{att_ana}', 'true'),
  (13, 'ana', '{att_ana}', 'false')
) AS c (n, actor, original, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.my_attachment_blurs({z1})'), 1, 5), c.result,
  format('ED-POB-142: %s lists their own copies on Z1: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('dora', '0'), ('vesna', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403'),
  ('nina', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT left(sha256, 1) || blurred::text FROM institution.read_work_attachment(%s)', c.att)), 1, 5),
  c.result, format('ED-POB-142: %s reads %s: %s', c.actor, c.att, c.result))
FROM (VALUES
  ('ana', '{att_ana}', 'afals'), ('ana', '{copy_ana}', 'etrue'), ('vesna', '{att_ana}', 'ZD403'), ('vesna', '{copy_ana}', 'ZD403'),
  ('dora', '{att_ana}', 'ZD403'), ('marko', '{att_ana}', 'ZD403'), ('iva', '{att_ana}', 'ZD403'), ('boris', '{att_ana}', 'ZD403'),
  ('nina', '{att_ana}', 'ZD403'), ('lea', '{att_ana}', 'ZD403'), ('petra', '{att_ana}', 'ZD403'), ('tomo', '{att_ana}', 'ZD403'),
  ('anon', '{att_ana}', 'ZD401')
) AS c (actor, att, result);

-- 1g1a. TEH-88: what the file of a picture said about itself
-- (institution.work_attachment_origin) only through its two RPCs; the web role
-- has no privilege or policy on the table. Only the author adds and lists it,
-- whoever else reads the picture. The rest is in 598-work-attachment-origin.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT created::text FROM institution.add_attachment_origin(%s, repeat(''b'', 64), ''2026-11-14 16:32:05'', ARRAY[''time''])', c.att)), 1, 5),
  c.result, format('TEH-88: %s adds the origin of %s: %s', c.actor, c.att, c.result))
FROM (VALUES
  (1, 'dora', '{att_ana}', 'ZD403'), (2, 'vesna', '{att_ana}', 'ZD403'), (3, 'marko', '{att_ana}', 'ZD403'),
  (4, 'iva', '{att_ana}', 'ZD403'), (5, 'boris', '{att_ana}', 'ZD403'), (6, 'nina', '{att_ana}', 'ZD403'),
  (7, 'tomo', '{att_ana}', 'ZD403'), (8, 'lea', '{att_ana}', 'ZD403'), (9, 'petra', '{att_ana}', 'ZD403'),
  (10, 'anon', '{att_ana}', 'ZD401'), (11, 'ana', '{att_tomo}', 'ZD403'), (12, 'ana', '{att_ana}', 'true'),
  (13, 'ana', '{att_ana}', 'false')
) AS c (n, actor, att, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.my_attachment_origins({z1})'), 1, 5), c.result,
  format('TEH-88: %s lists the origins of their own pictures on Z1: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('dora', '0'), ('vesna', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403'),
  ('nina', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);

-- 1g2. SRV-PRILOZI-ISTR: the research attachments of a work
-- (institution.research_attachment and its descriptions) only through their
-- five RPCs; the web role has no privilege or policy on the tables. One cell
-- per actor on Z1 of K1 and Z3 of fak-b; the rest (shape, bounds, the same
-- bytes twice, append-only, the lock and the package of a submission) is in
-- 341-research-attachment.sql. These works have no confirmed submission.
CREATE FUNCTION pg_temp.research(p_actor text, p_assignment text, p_sha text) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.add_research_attachment(%s, ''dataset'', ''anketa.csv'', ''text/csv'', 64, %L, %L, ''Izmišljena anketa'', ARRAY[''Horvat, A.''], 2026, NULL, NULL, NULL, true)',
    p_assignment, p_sha, 'prilozi/' || left(p_sha, 8))), 1, 5)
$$;
SELECT is(pg_temp.research(c.actor, c.assignment, repeat(c.digit, 64)), c.outcome,
  format('SRV-PRILOZI-ISTR: %s adds a research attachment on %s: %s', c.actor, c.assignment, c.outcome))
FROM (VALUES
  ('ana', '{z1}', 'a', 'ok'), ('dora', '{z1}', 'b', 'ok'), ('vesna', '{z1}', 'c', 'ZD403'),
  ('marko', '{z1}', 'c', 'ZD403'), ('iva', '{z1}', 'c', 'ZD403'), ('boris', '{z1}', 'c', 'ZD403'),
  ('nina', '{z1}', 'c', 'ZD403'), ('tomo', '{z1}', 'c', 'ZD403'), ('lea', '{z1}', 'c', 'ZD403'),
  ('tomo', '{z3}', 'd', 'ok'), ('petra', '{z3}', 'c', 'ZD403'), ('anon', '{z1}', 'c', 'ZD401')
) AS c (actor, assignment, digit, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.research_attachments(%s, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('SRV-PRILOZI-ISTR: %s reads the research attachments of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', '1'), ('vesna', '{z1}', '{ana}', '0'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('nina', '{z1}', '{ana}', 'ZD403'), ('lea', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', '0'), ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT state FROM institution.research_attachment_package(%s, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('SRV-PRILOZI-ISTR: %s reads the submission package of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', 'none'), ('vesna', '{z1}', '{ana}', 'none'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('tomo', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', 'none'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
INSERT INTO ref VALUES ('ra_ana', pg_temp.ask('ana', $$ SELECT id::text FROM institution.research_attachments({z1}) $$)),
                       ('ra_tomo', pg_temp.ask('tomo', $$ SELECT id::text FROM institution.research_attachments({z3}) $$));
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT sha256 FROM institution.read_research_attachment(%s)', c.att)), 1, 5),
  c.result, format('SRV-PRILOZI-ISTR: %s reads research attachment %s by id: %s', c.actor, c.att, c.result)
)
FROM (VALUES
  ('ana', '{ra_ana}', 'aaaaa'), ('vesna', '{ra_ana}', 'ZD403'), ('dora', '{ra_ana}', 'ZD403'),
  ('marko', '{ra_ana}', 'ZD403'), ('iva', '{ra_ana}', 'ZD403'), ('lea', '{ra_ana}', 'ZD403'),
  ('petra', '{ra_ana}', 'ZD403'), ('tomo', '{ra_ana}', 'ZD403'), ('petra', '{ra_tomo}', 'ZD403'),
  ('vesna', '{ra_tomo}', 'ZD403'), ('anon', '{ra_ana}', 'ZD401')
) AS c (actor, att, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT version::text FROM institution.describe_research_attachment(%s, 1, ''Izmišljena anketa'', ARRAY[''Horvat, A.''], 2026, NULL, NULL, NULL, false)',
    c.att)), 1, 5),
  c.result, format('SRV-PRILOZI-ISTR: %s describes research attachment %s: %s', c.actor, c.att, c.result)
)
FROM (VALUES
  ('vesna', '{ra_ana}', 'ZD403'), ('dora', '{ra_ana}', 'ZD403'), ('marko', '{ra_ana}', 'ZD403'),
  ('petra', '{ra_ana}', 'ZD403'), ('tomo', '{ra_ana}', 'ZD403'), ('anon', '{ra_ana}', 'ZD401'),
  ('ana', '{ra_ana}', '2'), ('petra', '{ra_tomo}', 'ZD403'), ('tomo', '{ra_tomo}', '2')
) AS c (actor, att, result);

-- 1g3. PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work (institution.work_drawing
-- and its versions) only through their four RPCs; the web role has no
-- privilege or policy on the tables. One cell per actor on Z1 of K1 and Z3 of
-- fak-b; the rest (shape, bounds, the same drawing twice, append-only, the
-- evidence record and the lock of a submission) is in 408-work-drawing.sql.
CREATE FUNCTION pg_temp.drawing(p_actor text, p_assignment text, p_sha text) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.add_work_drawing(%s, ''Tlocrt'', NULL, ''tlocrt.dwg'', ''image/vnd.dwg'', 64, %L, %L, ''application/pdf'', 32, %L, %L)',
    p_assignment, p_sha, 'crtezi/' || left(p_sha, 8), repeat('0', 64), 'crtezi/p' || left(p_sha, 8))), 1, 5)
$$;
SELECT is(pg_temp.drawing(c.actor, c.assignment, repeat(c.digit, 64)), c.outcome,
  format('PRILOG-CRTEZ-VERZIJE-SRV: %s adds a drawing on %s: %s', c.actor, c.assignment, c.outcome))
FROM (VALUES
  ('ana', '{z1}', 'a', 'ok'), ('dora', '{z1}', 'b', 'ok'), ('vesna', '{z1}', 'c', 'ZD403'),
  ('marko', '{z1}', 'c', 'ZD403'), ('iva', '{z1}', 'c', 'ZD403'), ('boris', '{z1}', 'c', 'ZD403'),
  ('nina', '{z1}', 'c', 'ZD403'), ('tomo', '{z1}', 'c', 'ZD403'), ('lea', '{z1}', 'c', 'ZD403'),
  ('tomo', '{z3}', 'd', 'ok'), ('petra', '{z3}', 'c', 'ZD403'), ('anon', '{z1}', 'c', 'ZD401')
) AS c (actor, assignment, digit, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.work_drawings(%s, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('PRILOG-CRTEZ-VERZIJE-SRV: %s reads the drawings of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', '1'), ('vesna', '{z1}', '{ana}', '0'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('nina', '{z1}', '{ana}', 'ZD403'), ('lea', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', '0'), ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
INSERT INTO ref VALUES
  ('dw_ana', pg_temp.ask('ana', $$ SELECT drawing_id::text FROM institution.work_drawings({z1}) $$)),
  ('dv_ana', pg_temp.ask('ana', $$ SELECT version_id::text FROM institution.work_drawings({z1}) $$)),
  ('dw_tomo', pg_temp.ask('tomo', $$ SELECT drawing_id::text FROM institution.work_drawings({z3}) $$)),
  ('dv_tomo', pg_temp.ask('tomo', $$ SELECT version_id::text FROM institution.work_drawings({z3}) $$));
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT sha256 FROM institution.read_work_drawing_version(%s)', c.ver)), 1, 5),
  c.result, format('PRILOG-CRTEZ-VERZIJE-SRV: %s reads drawing version %s by id: %s', c.actor, c.ver, c.result)
)
FROM (VALUES
  ('ana', '{dv_ana}', 'aaaaa'), ('vesna', '{dv_ana}', 'ZD403'), ('dora', '{dv_ana}', 'ZD403'),
  ('marko', '{dv_ana}', 'ZD403'), ('iva', '{dv_ana}', 'ZD403'), ('lea', '{dv_ana}', 'ZD403'),
  ('petra', '{dv_ana}', 'ZD403'), ('tomo', '{dv_ana}', 'ZD403'), ('petra', '{dv_tomo}', 'ZD403'),
  ('vesna', '{dv_tomo}', 'ZD403'), ('anon', '{dv_ana}', 'ZD401')
) AS c (actor, ver, result);
-- TEH-135: the public check of a printed drawing answers everybody the same (582).
SELECT is(pg_temp.ask(c.actor, format('SELECT institution.public_work_drawing_match({dv_ana}, %L)::text', c.sha)), c.result,
  format('TEH-135: %s checks a printed drawing: %s', c.actor, c.result))
FROM (VALUES
  ('anon', repeat('a', 64), 'true'), ('ana', repeat('a', 64), 'true'), ('vesna', repeat('a', 64), 'true'),
  ('dora', repeat('a', 64), 'true'), ('petra', repeat('a', 64), 'true'), ('anon', repeat('d', 64), 'false'),
  ('ana', repeat('d', 64), 'false'), ('petra', repeat('d', 64), 'false')
) AS c (actor, sha, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT max(version)::text FROM institution.add_work_drawing_version(%s, 1, ''Izmjena.'', ''tlocrt.dwg'', ''image/vnd.dwg'', 64, %L, %L, ''application/pdf'', 32, %L, %L)',
    c.dw, repeat('e', 64), 'crtezi/e', repeat('0', 64), 'crtezi/pe')), 1, 5),
  c.result, format('PRILOG-CRTEZ-VERZIJE-SRV: %s adds a version to drawing %s: %s', c.actor, c.dw, c.result)
)
FROM (VALUES
  ('vesna', '{dw_ana}', 'ZD403'), ('dora', '{dw_ana}', 'ZD403'), ('marko', '{dw_ana}', 'ZD403'),
  ('petra', '{dw_ana}', 'ZD403'), ('tomo', '{dw_ana}', 'ZD403'), ('anon', '{dw_ana}', 'ZD401'),
  ('ana', '{dw_ana}', '2'), ('petra', '{dw_tomo}', 'ZD403'), ('tomo', '{dw_tomo}', '2')
) AS c (actor, dw, result);

-- 1h. SRV-1102: the proofs of a source (institution.source_proof) only
-- through its three RPCs; the web role has no privilege or policy on the
-- table. One cell per actor on source A of Z1 of K1 and of Z3 of fak-b; the
-- rest (shape, a whole PDF, bounds, the removed source, seminar group,
-- mentor) is in 160-source-proof-access.sql.
INSERT INTO ref VALUES ('pf_src', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
SELECT is(substr(pg_temp.ask(c.actor, format('SELECT ''ok'' FROM institution.save_work_source(%s, %L::jsonb)',
                                             c.assignment, pg_temp.source_json())), 1, 5), 'ok',
  format('SRV-1102 fixture: %s has source A on %s', c.actor, c.assignment))
FROM (VALUES ('ana', '{z1}'), ('tomo', '{z3}')) AS c (actor, assignment);
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT ''ok'' FROM institution.add_source_proof(%s, {pf_src}, ''14'', NULL, ''\xffd8ffe0ffd9''::bytea)',
    c.assignment)), 1, 5),
  c.outcome, format('SRV-1102: %s attaches a proof to source A on %s: %s', c.actor, c.assignment, c.outcome)
)
FROM (VALUES
  ('ana', '{z1}', 'ok'), ('dora', '{z1}', 'ZD403'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
  ('iva', '{z1}', 'ZD403'), ('boris', '{z1}', 'ZD403'), ('nina', '{z1}', 'ZD403'), ('tomo', '{z1}', 'ZD403'),
  ('lea', '{z1}', 'ZD403'), ('tomo', '{z3}', 'ok'), ('petra', '{z3}', 'ZD403'), ('anon', '{z1}', 'ZD401')
) AS c (actor, assignment, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.source_proofs(%s, {pf_src}, %s)',
                                     c.assignment, c.student)), 1, 5), c.result,
  format('SRV-1102: %s reads the proofs of %s on %s: %s', c.actor, c.student, c.assignment, c.result)
)
FROM (VALUES
  ('ana', '{z1}', 'NULL', '1'), ('vesna', '{z1}', '{ana}', '1'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('iva', '{z1}', '{ana}', 'ZD403'), ('boris', '{z1}', '{ana}', 'ZD403'),
  ('nina', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('lea', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z3}', '{tomo}', '1'), ('vesna', '{z3}', '{tomo}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, result);
INSERT INTO ref VALUES ('pf_ana', pg_temp.ask('ana', $$ SELECT id::text FROM institution.source_proofs({z1}, {pf_src}) $$));
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT sha256 FROM institution.read_source_proof_image({z1}, {pf_src}, {pf_ana}, %s)', c.student)), 1, 5),
  c.result, format('SRV-1102: %s reads the image of Ana''s proof: %s', c.actor, c.result)
)
FROM (VALUES
  ('ana', 'NULL', left(encode(sha256('\xffd8ffe0ffd9'::bytea), 'hex'), 5)),
  ('vesna', '{ana}', left(encode(sha256('\xffd8ffe0ffd9'::bytea), 'hex'), 5)),
  ('dora', '{ana}', 'ZD403'), ('dora', 'NULL', 'ZD403'), ('marko', '{ana}', 'ZD403'), ('iva', '{ana}', 'ZD403'),
  ('petra', '{ana}', 'ZD403'), ('lea', '{ana}', 'ZD403'), ('anon', '{ana}', 'ZD401')
) AS c (actor, student, result);
-- SRV-ED-IZVOR-POTVRDA-UKLONI (C-40): only the student of the work removes a
-- proof, once; a reader does not. The rest (softness, the audit trail, the
-- bound) is in 160-source-proof-access.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT ''ok'' FROM institution.remove_source_proof({z1}, {pf_src}, {pf_ana})'), 1, 5),
  c.result, format('C-40 (%s): %s removes Ana''s proof: %s', c.n, c.actor, c.result)
)
FROM (VALUES
  (1, 'dora', 'ZD403'), (2, 'vesna', 'ZD403'), (3, 'marko', 'ZD403'), (4, 'iva', 'ZD403'), (5, 'boris', 'ZD403'),
  (6, 'nina', 'ZD403'), (7, 'petra', 'ZD403'), (8, 'lea', 'ZD403'), (9, 'tomo', 'ZD403'), (10, 'anon', 'ZD401'),
  (11, 'ana', 'ok'), (12, 'ana', 'ZD403')
) AS c (n, actor, result) ORDER BY c.n;
-- 1i. SRV-1108: deadline extensions (institution.deadline_extension) only
-- through their RPCs; the web role has no privilege or policy on the table.
-- One cell per actor on Z1 of K1; the rest (scope, effective deadline,
-- reasons, privacy of the reason, append-only) is in 166-deadline-extension-access.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT ''ok'' FROM institution.extend_assignment_deadline({z1}, {ana}, now() + interval %L, ''justified'')',
    c.days || ' days')), 1, 5), c.outcome,
  format('SRV-1108: %s extends the deadline of Ana on Z1: %s', c.actor, c.outcome))
FROM (VALUES
  ('vesna', 400, 'ok'), ('marko', 401, 'ZD403'), ('iva', 401, 'ZD403'), ('ana', 401, 'ZD403'),
  ('dora', 401, 'ZD403'), ('boris', 401, 'ZD403'), ('nina', 401, 'ZD403'), ('tomo', 401, 'ZD403'),
  ('lea', 401, 'ZD403'), ('petra', 401, 'ZD403'), ('anon', 401, 'ZD401')
) AS c (actor, days, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.deadline_extensions({z1})'), 1, 5), c.result,
  format('SRV-1108: %s lists the extensions of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '1'), ('marko', 'ZD403'), ('ana', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401'))
  AS c (actor, result);

-- 1i2. SRV-NF4-IZNIMKA-ZAPIS: the exception of a late submission for one
-- student (institution.late_submission_exception) only through its RPCs; the
-- teacher of Z1 grants and lists, only Ana reads her own, everyone else is the
-- same refusal. The rest is in 252-late-submission-exception.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT ''ok'' FROM institution.grant_late_submission_exception({z1}, {ana}, now() + interval ''500 days'', ''justified'')'), 1, 5), c.outcome,
  format('SRV-NF4-IZNIMKA-ZAPIS: %s grants Ana a late-submission exception on Z1: %s', c.actor, c.outcome))
FROM (VALUES
  ('vesna', 'ok'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'),
  ('dora', 'ZD403'), ('boris', 'ZD403'), ('nina', 'ZD403'), ('tomo', 'ZD403'),
  ('lea', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, outcome);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.late_submission_exceptions({z1})'), 1, 5), c.result,
  format('SRV-NF4-IZNIMKA-ZAPIS: %s lists the late-submission exceptions of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '1'), ('marko', 'ZD403'), ('ana', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401'))
  AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.student_late_submission_exceptions({z1})'), 1, 5), c.result,
  format('SRV-NF4-IZNIMKA-ZAPIS: %s reads only the own late-submission exceptions of Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', '1'), ('dora', '0'), ('vesna', 'ZD403'), ('marko', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401'))
  AS c (actor, result);

-- 1i3. SRV-V19-GRUPA-BAZA: teams on an assignment (institution.assignment_team_setting,
-- work_team, work_team_member_event) only through the app.* RPCs. The teachers of Z1 read
-- and set the setting and list the teams, the students of Z1 read only their own state;
-- everyone else is the same refusal (ZD404: another course, another institution, no
-- relation). The rest is in 248-work-team.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT enabled::text FROM app.assignment_team_setting({z1})'), 1, 5), c.result,
  format('SRV-V19-GRUPA-BAZA: %s reads the team setting of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'false'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.teacher_teams({z1})'), 1, 5), c.result,
  format('SRV-V19-GRUPA-BAZA: %s lists the teams of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '2'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT row_kind FROM app.student_team({z1})'), 1, 5), c.result,
  format('SRV-V19-GRUPA-BAZA: %s reads the own team state on Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'disab'), ('dora', 'disab'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'),
             ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.set_assignment_team_setting({z1}, false, 2, 6, ''student_choice'')'), 1, 5), c.result,
  format('SRV-V19-GRUPA-BAZA: %s sets the team setting of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '1'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.team_action({z1}, ''leave'', NULL)'), 1, 5), c.result,
  format('SRV-V19-GRUPA-BAZA: only a student of Z1 acts on a team (%s): %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD409'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('boris', 'ZD404'),
             ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
-- NF-S-TIM-DOK-SRV-1: the document mode and the shared document of a team
-- (institution.work_team_document, work_team_document_change). The rest is in
-- 347-work-team-document.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT app.assignment_team_document_mode({z1})'), 1, 5), c.result,
  format('NF-S-TIM-DOK-SRV-1: %s reads the document mode of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'separ'), ('ana', 'separ'), ('dora', 'separ'), ('marko', 'ZD404'), ('iva', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.set_assignment_team_setting({z1}, false, 2, 6, ''student_choice'', NULL)'), 1, 5), c.result,
  format('NF-S-TIM-DOK-SRV-1: %s sets the team setting of Z1 with a mode: %s', c.actor, c.result))
FROM (VALUES ('vesna', '1'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM app.team_document_changes({z1}, %L)',
    (SELECT t.id FROM institution.work_team t WHERE t.assignment_id = pg_temp.id('z1') ORDER BY t.id LIMIT 1))), 1, 5), c.result,
  format('NF-S-TIM-DOK-SRV-1: %s reads the document of a team of Z1: %s', c.actor, c.result))
-- The matrix has no team of Z1, so every caller with a session reads 404 here;
-- the reads of a teacher, a member and a stranger of a real team are in 347.
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('boris', 'ZD404'), ('nina', 'ZD404'),
             ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT app.team_document_record_change({z1}, sha256(''a''::bytea))::text'), 1, 5), c.result,
  format('NF-S-TIM-DOK-SRV-1: only a member of a team of Z1 in a shared document writes (%s): %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD409'), ('dora', 'ZD409'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);

-- 1i3b. SRV-V19-RECENZIJA-BAZA: anonymous peer review (institution.peer_review_round,
-- peer_review_allocation, peer_review, peer_review_withdrawal) only through the app.* RPCs.
-- The teachers of Z1 set the round, allocate, read the overview and withdraw; the students
-- of Z1 read only their own tasks and the reviews of their own work; everyone else is the
-- same refusal (ZD404: another course, another institution, no relation; an unknown task).
-- The rest is in 249-peer-review.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT state FROM app.peer_review_round({z1})'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s reads the review round of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'none'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.set_peer_review_round({z1}, now(), now() + interval ''1 day'', 0, ''[]'')'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s sets the review round of Z1 (refused input, the relation first): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD422'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.peer_review_overview({z1})'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s reads the review overview of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.allocate_peer_review({z1})'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s allocates the review of Z1 (no round yet): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.withdraw_peer_review({z1}, gen_random_uuid(), ''Razlog.'')'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s withdraws a review of Z1 (an unknown one): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT round_state FROM app.peer_review_tasks({z1})'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s reads the own review tasks of Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'none'), ('dora', 'none'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'),
             ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.peer_reviews_received({z1})'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s reads the received reviews of Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', '0'), ('dora', '0'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'),
             ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.peer_review_work(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s reads the work of an unknown review task: %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD404'), ('dora', 'ZD404'), ('boris', 'ZD404'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.add_peer_review(gen_random_uuid(), ''[]'', NULL)'), 1, 5), c.result,
  format('SRV-V19-RECENZIJA-BAZA: %s writes a review of an unknown task: %s', c.actor, c.result))
FROM (VALUES ('ana', 'ZD404'), ('dora', 'ZD404'), ('boris', 'ZD404'), ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);

-- 1i3c. SRV-V18-UPITNIK-BAZA: questionnaires (institution.questionnaire, questionnaire_question,
-- questionnaire_response, questionnaire_answer, questionnaire_participation) only through the app.*
-- RPCs. The teachers of K1 make and read; the students of K1 answer once; everyone else, an unknown
-- id and a questionnaire that is not open for a student are the same refusal (ZD404). The rest,
-- including the sheet that carries no person, is in 247-questionnaire.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.teacher_questionnaires({k1})'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s lists the questionnaires of K1: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.create_questionnaire({k1}, ''Naslov'', ''[]'')'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s makes a questionnaire in K1 (refused input, the relation first): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD422'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.teacher_questionnaire(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s reads an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.update_questionnaire(gen_random_uuid(), ''Naslov'', ''[]'')'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s edits an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.set_questionnaire_state(gen_random_uuid(), ''open'')'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s sets the state of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.manual_questionnaire_response(gen_random_uuid(), ''[]'')'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s enters a sheet into an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.questionnaire_answer_rows(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s reads the answers of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.questionnaire_response_ids(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s reads the sheets of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.student_questionnaire(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s reads the form of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.submit_questionnaire_response(gen_random_uuid(), ''[]'')'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s answers an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.student_questionnaires()'), 1, 5), c.result,
  format('SRV-V18-UPITNIK-BAZA: %s lists open questionnaires: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('ana', '0'), ('dora', '0'), ('boris', '0'), ('nina', '0'),
             ('tomo', '0'), ('lea', '0'), ('petra', '0'), ('anon', 'ZD401')) AS c (actor, result);
-- STE-UPI-1-SRV: the published results; who reads which, and the totals, are in 513-questionnaire-results.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.publish_questionnaire_results(gen_random_uuid())'), 1, 5), c.result,
  format('STE-UPI-1-SRV: %s publishes the results of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.withdraw_questionnaire_results(gen_random_uuid())'), 1, 5), c.result,
  format('STE-UPI-1-SRV: %s withdraws the results of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.student_questionnaire_results(gen_random_uuid())'), 1, 5), c.result,
  format('STE-UPI-1-SRV: %s reads the results of an unknown questionnaire: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.student_questionnaire_results_list()'), 1, 5), c.result,
  format('STE-UPI-1-SRV: %s lists published results: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('ana', '0'), ('dora', '0'), ('boris', '0'), ('nina', '0'),
             ('tomo', '0'), ('lea', '0'), ('petra', '0'), ('anon', 'ZD401')) AS c (actor, result);

-- 1i3d. SRV-V18-KODIRANJE-BAZA: the coding material, the codebook and the marked passages of a
-- person (institution.qual_material, qual_code, qual_segment) only through the app.* RPCs, and
-- only the owner's: nobody has anything of another's, so the lists are empty, an unknown id is the
-- same refusal (ZD404) and refused input is told only to a person with a session. The rest
-- (the owner's own cells, the order of the codebook, the anchor) is in 248-qualitative-coding.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.qual_materials()'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s lists their coding materials: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('ana', '0'), ('dora', '0'),
             ('boris', '0'), ('nina', '0'), ('tomo', '0'), ('lea', '0'), ('petra', '0'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.qual_codes()'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s lists their codebook: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('ana', '0'), ('dora', '0'),
             ('boris', '0'), ('nina', '0'), ('tomo', '0'), ('lea', '0'), ('petra', '0'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.qual_export_segments(NULL)'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s exports their marked passages: %s', c.actor, c.result))
FROM (VALUES ('vesna', '0'), ('marko', '0'), ('iva', '0'), ('ana', '0'), ('dora', '0'),
             ('boris', '0'), ('nina', '0'), ('tomo', '0'), ('lea', '0'), ('petra', '0'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.create_qual_material('''', ''note'', ''Tekst'')'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s keeps a material with no title (refused input, the session first): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD422'), ('marko', 'ZD422'), ('iva', 'ZD422'), ('ana', 'ZD422'), ('dora', 'ZD422'),
             ('boris', 'ZD422'), ('nina', 'ZD422'), ('tomo', 'ZD422'), ('lea', 'ZD422'), ('petra', 'ZD422'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.create_qual_code('''', '''')'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s makes a code with no name (refused input, the session first): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD422'), ('marko', 'ZD422'), ('iva', 'ZD422'), ('ana', 'ZD422'), ('dora', 'ZD422'),
             ('boris', 'ZD422'), ('nina', 'ZD422'), ('tomo', 'ZD422'), ('lea', 'ZD422'), ('petra', 'ZD422'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.qual_material(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s reads an unknown coding material: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.delete_qual_material(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s deletes an unknown coding material: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.update_qual_code(gen_random_uuid(), ''Naziv'', '''')'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s renames an unknown code: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.move_qual_code(gen_random_uuid(), 1)'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s moves an unknown code: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.set_qual_code_parent(gen_random_uuid(), NULL)'), 1, 5), c.result,
  format('STE-KOD-2-SRV: %s puts an unknown code at the top: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.delete_qual_code(gen_random_uuid(), true)'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s deletes an unknown code: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.create_qual_segment(gen_random_uuid(), gen_random_uuid(), 0, 0, 1, ''x'', NULL)'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s marks a passage of an unknown material: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.qual_segments(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s reads the passages of an unknown material: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.delete_qual_segment(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s removes an unknown passage: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT 1 FROM app.qual_export_segments(gen_random_uuid())'), 1, 5), c.result,
  format('SRV-V18-KODIRANJE-BAZA: %s exports an unknown material: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD404'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD404'), ('dora', 'ZD404'),
             ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'),
             ('anon', 'ZD401')) AS c (actor, result);

-- 1i3e. SRV-V21-KOD-TESTOVI-DB: the code tests of an assignment (institution.assignment_code_tests)
-- only through the app.* RPCs: the teacher of K1 and its students read those of z1 (none yet),
-- everyone else, another course, another institution and no role read the same ZD404; a student
-- does not write (ZD403), the teacher is told refused input (ZD422), and nothing is written here.
-- The rest (revisions, a mentored assignment, an ended membership) is in 254-assignment-code-tests.sql.
SELECT is(
  pg_temp.ask(c.actor, format('SELECT coalesce(string_agg(revision_no::text, '',''), ''none'') FROM app.get_assignment_code_tests(%L::uuid)', pg_temp.id('z1'))) LIKE c.result || '%', true,
  format('SRV-V21-KOD-TESTOVI-DB: %s reads the code tests of z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'none'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'none'), ('dora', 'none'), ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format('SELECT revision_no::text FROM app.set_assignment_code_tests(%L::uuid, ''javascript'', ''{}''::jsonb)', pg_temp.id('z1'))), 1, 5), c.result,
  format('SRV-V21-KOD-TESTOVI-DB: %s writes code tests for z1 (refused input): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD422'), ('marko', 'ZD404'), ('iva', 'ZD404'), ('ana', 'ZD403'), ('dora', 'ZD403'), ('boris', 'ZD404'), ('nina', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('petra', 'ZD404'), ('anon', 'ZD401')) AS c (actor, result);

-- 1i3f. SRV-ASIST-PREKIDAC: the assistant switch per course
-- (institution.course_assistant_setting) only through its RPCs: the teacher of
-- K1 reads and sets it, the students of Z1 read only the availability, everyone
-- else is refused. The rest is in 255-assistant-course-switch.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT enabled::text FROM app.course_assistant_switch_read({k1})'), 1, 5), c.result,
  format('SRV-ASIST-PREKIDAC: %s reads the assistant switch of K1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'true'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
             ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT enabled::text FROM app.course_assistant_switch({k1}, true)'), 1, 5), c.result,
  format('SRV-ASIST-PREKIDAC: %s sets the assistant switch of K1 (to the value in force): %s', c.actor, c.result))
FROM (VALUES ('vesna', 'true'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
             ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT outcome FROM app.my_assistant_available({z1})'), 1, 9), c.result,
  format('SRV-ASIST-PREKIDAC: %s reads the assistant availability of Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'found'), ('dora', 'found'), ('vesna', 'not_found'), ('marko', 'not_found'), ('boris', 'not_found'),
             ('iva', 'not_found'), ('tomo', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')) AS c (actor, result);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.course_assistant_switch(uuid,boolean)', 'app.course_assistant_switch_read(uuid)',
       'app.my_assistant_available(uuid)', 'app.assistant_cost_published(uuid)', 'app.course_assistant_on(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-ASIST-PREKIDAC: only ductus_app and the owner execute the switch RPCs'
);
SELECT ok((SELECT bool_and(p.prosecdef AND has_function_privilege('ductus_app', f, 'EXECUTE') = (f NOT IN ('app.assistant_cost_published(uuid)', 'app.course_assistant_on(uuid)')))
             FROM unnest(ARRAY['app.course_assistant_switch(uuid,boolean)', 'app.course_assistant_switch_read(uuid)',
               'app.my_assistant_available(uuid)', 'app.assistant_cost_published(uuid)', 'app.course_assistant_on(uuid)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-ASIST-PREKIDAC: the web role calls the three RPCs, not the two workers; all SECURITY DEFINER');

-- 1i3g. SRV-ASIST-BROJAC: the daily request limit; only the students of Z1 read
-- {limit, used}, everyone else is refused; the operator procedure and its
-- workers belong to no role. The rest is in 256-assistant-request-limit.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT outcome FROM app.my_assistant_requests({z1})'), 1, 9), c.result,
  format('SRV-ASIST-BROJAC: %s reads the request count of Z1: %s', c.actor, c.result))
FROM (VALUES ('ana', 'found'), ('dora', 'found'), ('vesna', 'not_found'), ('marko', 'not_found'), ('boris', 'not_found'),
             ('iva', 'not_found'), ('tomo', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401: no')) AS c (actor, result);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['assistant.publish_request_limit(uuid,integer,integer,text)', 'assistant.requests_today(uuid,uuid)',
       'assistant.write_config_version_requests(uuid,integer,bigint,text,bigint,bigint,bigint,integer,uuid,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-ASIST-BROJAC: the operator procedure and the workers belong to no role but the owner'
);
SELECT ok((SELECT p.prosecdef AND has_function_privilege('ductus_app', 'app.my_assistant_requests(uuid)', 'EXECUTE')
             FROM pg_proc p WHERE p.oid = 'app.my_assistant_requests(uuid)'::regprocedure),
  'SRV-ASIST-BROJAC: the web role calls the reader, SECURITY DEFINER');

-- 1i3h. SRV-ASIST-LIMIT-ADMIN: only an administrator reads (and sets) the
-- request limit of the own institution; everyone else is refused. The rest is
-- in 257-assistant-request-limit-admin.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT ''read'' FROM assistant.read_request_limit()'), 1, 5), c.result,
  format('SRV-ASIST-LIMIT-ADMIN: %s reads the request limit: %s', c.actor, c.result))
FROM (VALUES ('iva', 'read'), ('lea', 'read'), ('ana', 'ZD403'), ('dora', 'ZD403'), ('vesna', 'ZD403'),
             ('marko', 'ZD403'), ('boris', 'ZD403'), ('nina', 'ZD403'), ('tomo', 'ZD403'), ('petra', 'ZD403'),
             ('anon', 'ZD401')) AS c (actor, result);
SELECT ok((SELECT bool_and(p.prosecdef AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')) FROM pg_proc p
            WHERE p.oid IN ('assistant.read_request_limit()'::regprocedure,
                            'assistant.set_request_limit(integer,integer)'::regprocedure)),
  'SRV-ASIST-LIMIT-ADMIN: the web role calls both, SECURITY DEFINER');

-- 1i. SRV-1108C: the effective deadline through app.student_effective_due_at
-- only for a student of the assignment, and only the caller's own (Ana's was
-- extended in 1h); null for everyone else. The rest is in
-- 167-submission-effective-due.sql.
SELECT is(
  coalesce(pg_temp.ask(c.actor, 'SELECT (app.student_effective_due_at({z1}) - now())::text'), 'null'), c.result,
  format('SRV-1108C: %s reads the own effective deadline of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '400 days'), ('dora', '30 days'), ('vesna', 'null'), ('marko', 'null'), ('iva', 'null'),
  ('boris', 'null'), ('nina', 'null'), ('tomo', 'null'), ('lea', 'null'), ('petra', 'null'), ('anon', 'null')
) AS c (actor, result);

-- 1i. SRV-1903: the withdrawal switch of an assignment
-- (institution.submission_withdrawal_setting) only through its RPCs, only for
-- the teacher of the assignment. The rest is in 205-submission-withdrawal.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT allowed::text FROM institution.submission_withdrawal_setting({z1})'), 1, 5),
  c.result, format('SRV-1903: %s reads the withdrawal switch of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'true'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT allowed::text FROM institution.set_submission_withdrawal({z1}, true)'), 1, 5),
  c.result, format('SRV-1903: %s sets the withdrawal switch of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'true'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);

-- 1i2. PIL-K-IZJAVA-SRV: the declaration switch of an assignment
-- (institution.assignment.declaration_required, its trail in
-- audit.declaration_required_event) only through its RPCs, only for the
-- teacher of the assignment. The rest is in 228-declaration-required.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT required::text FROM institution.declaration_required_setting({z1})'), 1, 5),
  c.result, format('PIL-K-IZJAVA-SRV: %s reads the declaration switch of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'false'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT required::text FROM institution.set_declaration_required({z1}, false)'), 1, 5),
  c.result, format('PIL-K-IZJAVA-SRV: %s sets the declaration switch of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'false'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);

-- 1i2a. SRV-ED-PROFIL-ALATI: the extra tools of an assignment's profile
-- (institution.assignment.profile_tools, its trail in audit.profile_tools_event)
-- only through its RPCs: the teacher of the assignment reads and sets them, a
-- student of the assignment reads them. The rest is in 314-profile-tools.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT tools::text FROM institution.profile_tools_setting({z1})'), 1, 5),
  c.result, format('SRV-ED-PROFIL-ALATI: %s reads the profile tools setting of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', '{}'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT tools::text FROM institution.set_profile_tools({z1}, ''{}'')'), 1, 5),
  c.result, format('SRV-ED-PROFIL-ALATI: %s sets the profile tools of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', '{}'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT tools::text FROM institution.student_profile_tools({z1})'), 1, 5),
  c.result, format('SRV-ED-PROFIL-ALATI: %s reads the profile tools of Z1 as a student: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', '{}'), ('dora', '{}'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);

-- 1i2b. KOL-SRV-MODEL: the course page (institution.course_profile, course_teaching_hours,
-- course_assessment, course_assessment_element, course_grade_band) only through its reader: an open
-- student member, the holder or a team member of the course reads it, within their institution;
-- nobody writes at runtime. The rest is in 323-course-page.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor, format('SELECT relation FROM institution.course_page({%s})', c.course)), ':', 1),
  c.result, format('KOL-SRV-MODEL: %s reads the course page of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('ana', 'k1', 'student'), ('dora', 'k1', 'student'), ('vesna', 'k1', 'teacher'), ('marko', 'k1', 'ZD403'),
  ('iva', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD403'),
  ('petra', 'k1', 'ZD403'), ('anon', 'k1', 'ZD401'), ('ana', 'k2', 'ZD403'), ('ana', 'k3', 'ZD403'),
  ('tomo', 'k3', 'student'), ('petra', 'k3', 'teacher')
) AS c (actor, course, result);

-- 1i2d. KOL-SILABUS-SRV: an open student member reads the syllabus of the course; the holder or a team
-- member enters it; nobody writes at runtime. Another relation, another institution and an unknown
-- course read ZD404; on the write anyone else of the institution is ZD403. The rest is in 333-course-syllabus.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor, format('SELECT relation FROM institution.read_course_syllabus({%s})', c.course)), ':', 1),
  c.result, format('KOL-SILABUS-SRV: %s reads the syllabus of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('ana', 'k1', 'student'), ('dora', 'k1', 'student'), ('vesna', 'k1', 'teacher'), ('marko', 'k1', 'ZD404'),
  ('iva', 'k1', 'ZD404'), ('boris', 'k1', 'ZD404'), ('nina', 'k1', 'ZD404'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('ana', 'k2', 'ZD404'), ('ana', 'k3', 'ZD404'),
  ('tomo', 'k3', 'student'), ('petra', 'k3', 'teacher')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format($q$ SELECT institution.set_course_syllabus({%s},
      '{"summary": null, "outcomes": [], "units": [], "gradingNote": null}')::text $q$, c.course)), ':', 1),
  c.result, format('KOL-SILABUS-SRV: %s sets the syllabus of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'false'), ('marko', 'k1', 'ZD403'), ('iva', 'k1', 'ZD403'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('vesna', 'nobody', 'ZD404'),
  ('petra', 'k3', 'false')
) AS c (actor, course, result);

-- 1i2c. KOL-SRV-PRAVILA: only the holder or a team member of the course enters its rules, within
-- their institution; anyone else of the institution is ZD403, a course outside it ZD404. Empty rules
-- on a course without rules change nothing (false). The rest is in 324-course-passing-rules.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor, format('SELECT institution.course_rules_editor({%s})', c.course)), ':', 1),
  c.result, format('KOL-SRV-PRAVILA: %s may enter the rules of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'teacher'), ('marko', 'k1', 'ZD403'), ('iva', 'k1', 'ZD403'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('vesna', 'nobody', 'ZD404'),
  ('petra', 'k3', 'teacher'), ('marko', 'k2', 'teacher')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format($q$ SELECT institution.set_course_passing_rules({%s},
      '{"elements": [], "gradeScale": [], "passThreshold": null, "passThresholdUnit": null, "signatureCondition": null,
        "examCondition": null, "partialValidity": null}')::text $q$, c.course)), ':', 1),
  c.result, format('KOL-SRV-PRAVILA: %s sets the rules of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'false'), ('marko', 'k1', 'ZD403'), ('iva', 'k1', 'ZD403'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('vesna', 'nobody', 'ZD404'),
  ('petra', 'k3', 'false')
) AS c (actor, course, result);

-- 1i2d. NF-KOL-TJEDNI-SRV: the weekly plan of a course (institution.course_week,
-- course_week_material, course_week_assignment) only through its definers. An open student member,
-- the holder or a team member of the course reads it, within their institution; anyone else is
-- ZD404. Only the holder or a teacher of the course itself writes; anyone else of the institution
-- is ZD403, a course outside it ZD404. The rest is in 334-course-weekly-plan.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor, format('SELECT relation FROM institution.course_weekly_plan({%s})', c.course)), ':', 1),
  c.result, format('NF-KOL-TJEDNI-SRV: %s reads the weekly plan of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('ana', 'k1', 'student'), ('dora', 'k1', 'student'), ('vesna', 'k1', 'teacher'), ('marko', 'k1', 'ZD404'),
  ('iva', 'k1', 'ZD404'), ('boris', 'k1', 'ZD404'), ('nina', 'k1', 'ZD404'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('ana', 'k2', 'ZD404'), ('ana', 'k3', 'ZD404'),
  ('tomo', 'k3', 'student'), ('petra', 'k3', 'teacher'), ('vesna', 'nobody', 'ZD404')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    'SELECT institution.set_course_week({%s}, 60, NULL, NULL, NULL, ''{}'')::text', c.course)), ':', 1),
  c.result, format('NF-KOL-TJEDNI-SRV: %s writes a week of %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'true'), ('marko', 'k1', 'ZD403'), ('iva', 'k1', 'ZD403'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('vesna', 'nobody', 'ZD404'),
  ('petra', 'k3', 'true'), ('vesna', 'k1', 'false')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format($q$ SELECT (institution.add_course_week_material({%s}, 60, 'literature',
      'Izmišljeni članak', NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/clanak') IS NOT NULL)::text $q$,
      c.course)), ':', 1),
  c.result, format('NF-KOL-TJEDNI-SRV: %s adds a material to %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'true'), ('marko', 'k1', 'ZD403'), ('iva', 'k1', 'ZD403'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD403'), ('nina', 'k1', 'ZD403'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('petra', 'k3', 'true')
) AS c (actor, course, result);
-- A stored file of K1's week 60, written as the owner (the server stores bytes before the row).
INSERT INTO ref VALUES ('wm1', '00000000-0000-4000-8000-00000000f0a1');
INSERT INTO institution.course_week_material
  (id, institution_id, course_id, week_id, kind, title, file_name, media_type, byte_size, sha256, storage_ref, added_by)
SELECT pg_temp.id('wm1'), w.institution_id, w.course_id, w.id, 'presentation', 'Predavanje', 'predavanje.pdf',
       'application/pdf', 10, repeat('a', 64), '00000000-0000-4000-8000-00000000f0a1', pg_temp.id('vesna')
  FROM institution.course_week w WHERE w.course_id = pg_temp.id('k1') AND w.week_number = 60;
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    'SELECT sha256 FROM institution.read_course_week_material({%s}, {%s})', c.course, c.material)), ':', 1),
  c.result, format('NF-KOL-TJEDNI-SRV: %s reads file %s of %s: %s', c.actor, c.material, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'wm1', repeat('a', 64)), ('ana', 'k1', 'wm1', repeat('a', 64)), ('dora', 'k1', 'wm1', repeat('a', 64)),
  ('marko', 'k1', 'wm1', 'ZD404'), ('boris', 'k1', 'wm1', 'ZD404'), ('tomo', 'k1', 'wm1', 'ZD404'),
  ('tomo', 'k3', 'wm1', 'ZD404'), ('anon', 'k1', 'wm1', 'ZD401')
) AS c (actor, course, material, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    'SELECT institution.remove_course_week_material({%s}, {%s})::text', c.course, c.material)), ':', 1),
  c.result, format('NF-KOL-TJEDNI-SRV: %s removes material %s of %s: %s', c.actor, c.material, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'z1', 'ZD404'), ('ana', 'k1', 'wm1', 'ZD403'), ('marko', 'k1', 'wm1', 'ZD403'),
  ('tomo', 'k1', 'wm1', 'ZD404'), ('petra', 'k3', 'wm1', 'ZD404'), ('anon', 'k1', 'wm1', 'ZD401'),
  ('vesna', 'k1', 'wm1', ''), ('vesna', 'k1', 'wm1', 'ZD404')
) AS c (actor, course, material, result);

-- 1i2e. NF-N-OBJAVA-SRV: announcements of a course (institution.course_announcement) only through
-- its definers. The holder or a teacher of the course itself posts to the whole course; a student of
-- the course is ZD403, anyone without a relation to it (another's is the same as none) ZD404. The holder or the teaching team reads every
-- announcement; an open student member reads the course's (and their group's); anyone else, the
-- administrator included, is ZD404. The rest is in 336-course-announcement.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    $q$ SELECT (institution.post_course_announcement({%s}, NULL, 'Obavijest', 'Izmišljeni tekst.', NULL) IS NOT NULL)::text $q$,
    c.course)), ':', 1),
  c.result, format('NF-N-OBJAVA-SRV: %s posts to %s: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', 'true'), ('marko', 'k1', 'ZD404'), ('iva', 'k1', 'ZD404'), ('ana', 'k1', 'ZD403'),
  ('dora', 'k1', 'ZD403'), ('boris', 'k1', 'ZD404'), ('nina', 'k1', 'ZD404'), ('tomo', 'k1', 'ZD404'),
  ('petra', 'k1', 'ZD404'), ('anon', 'k1', 'ZD401'), ('vesna', 'k3', 'ZD404'), ('vesna', 'nobody', 'ZD404'),
  ('petra', 'k3', 'true')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    'SELECT count(*)::text FROM institution.teacher_course_announcements({%s}, NULL)', c.course)), ':', 1),
  c.result, format('NF-N-OBJAVA-SRV: %s reads the announcements of %s as a teacher: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('vesna', 'k1', '1'), ('marko', 'k1', 'ZD404'), ('iva', 'k1', 'ZD404'), ('ana', 'k1', 'ZD404'),
  ('boris', 'k1', 'ZD404'), ('nina', 'k1', 'ZD404'), ('tomo', 'k1', 'ZD404'), ('petra', 'k1', 'ZD404'),
  ('anon', 'k1', 'ZD401'), ('petra', 'k3', '1'), ('vesna', 'nobody', 'ZD404')
) AS c (actor, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, format(
    'SELECT count(*)::text FROM institution.student_course_announcements({%s}, NULL)', c.course)), ':', 1),
  c.result, format('NF-N-OBJAVA-SRV: %s reads the announcements of %s as a student: %s', c.actor, c.course, c.result))
FROM (VALUES
  ('ana', 'k1', '1'), ('dora', 'k1', '1'), ('vesna', 'k1', 'ZD404'), ('marko', 'k1', 'ZD404'),
  ('iva', 'k1', 'ZD404'), ('boris', 'k1', 'ZD404'), ('nina', 'k1', 'ZD404'), ('tomo', 'k1', 'ZD404'),
  ('anon', 'k1', 'ZD401'), ('ana', 'k2', 'ZD404'), ('tomo', 'k3', '1'), ('petra', 'k3', 'ZD404')
) AS c (actor, course, result);

-- 1i2f. PORUKE-SRV: conversations between the users of one institution (institution.conversation,
-- conversation_member, conversation_message, conversation_read) only through their definers. Any
-- account starts one with any account of its own institution, whatever the role; an account of
-- another institution is the same as none (ZD404). Only a member reads, writes and marks a
-- conversation; anyone else, the administrator included, is ZD404. The rest is in
-- 353-conversation-messages.sql.
-- Marko (in no course with Nina) takes messages from the whole institution: the default,
-- courses_and_mentors, would refuse Nina (405-conversation-allow-from.sql); removed below.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('marko'), 'messages.allow_from', '"institution"');
INSERT INTO ref SELECT 'conv1', pg_temp.ask('ana', format(
  $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljena poruka.') $q$,
  pg_temp.id('vesna')));
SELECT is(
  (SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE split_part(a, ':', 1) END FROM pg_temp.ask(c.actor, format(
    $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[{%s}]::uuid[], NULL, 'Izmišljeno.') $q$,
    c.other)) a),
  c.result, format('PORUKE-SRV: %s starts a conversation with %s: %s', c.actor, c.other, c.result))
FROM (VALUES
  ('dora', 'vesna', 'ok'), ('iva', 'boris', 'ok'), ('nina', 'marko', 'ok'), ('petra', 'tomo', 'ok'),
  ('lea', 'petra', 'ok'), ('ana', 'petra', 'ZD404'), ('tomo', 'iva', 'ZD404'), ('lea', 'iva', 'ZD404'),
  ('anon', 'ana', 'ZD401'), ('ana', 'ana', 'ZD422')
) AS c (actor, other, result);
DELETE FROM settings.value
 WHERE key = 'messages.allow_from' AND level = 'personal' AND user_id = pg_temp.id('marko');
SELECT is(
  (SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE split_part(a, ':', 1) END FROM pg_temp.ask(c.actor,
    $q$ SELECT institution.post_conversation_message({conv1}, 'Izmišljen odgovor.')::text $q$) a),
  c.result, format('PORUKE-SRV: %s writes to the conversation of Ana and Vesna: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'ok'), ('vesna', 'ok'), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('boris', 'ZD404'),
  ('nina', 'ZD404'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(pg_temp.ask(c.actor,
    'SELECT count(*)::text FROM institution.conversation_messages({conv1}, NULL)'), ':', 1),
  c.result, format('PORUKE-SRV: %s reads the conversation of Ana and Vesna: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '3'), ('vesna', '3'), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('boris', 'ZD404'),
  ('nina', 'ZD404'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.my_conversations(NULL)'), ':', 1),
  c.result, format('PORUKE-SRV: %s lists their own conversations: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('vesna', '2'), ('dora', '1'), ('iva', '1'), ('boris', '1'), ('nina', '1'), ('marko', '1'),
  ('petra', '2'), ('tomo', '1'), ('lea', '1'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(coalesce(pg_temp.ask(c.actor, 'SELECT institution.read_conversation({conv1})::text'), 'null'), ':', 1),
  c.result, format('PORUKE-SRV: %s marks the conversation of Ana and Vesna read: %s', c.actor, c.result))
FROM (VALUES
  ('ana', ''), ('vesna', ''), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('petra', 'ZD404'),
  ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);
-- POST-SRV-PORUKE-UTISAJ: a member mutes and archives a conversation for themselves only
-- (institution.conversation_member_setting); anyone else is ZD404, as an unknown id. The rest is in
-- 403-conversation-mute-archive.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor,
    $q$ SELECT muted::text FROM institution.mute_conversation({conv1}, 'week') $q$), ':', 1),
  c.result, format('POST-SRV-PORUKE-UTISAJ: %s mutes the conversation of Ana and Vesna: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'true'), ('vesna', 'true'), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('boris', 'ZD404'),
  ('nina', 'ZD404'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(pg_temp.ask(c.actor,
    'SELECT archived::text FROM institution.archive_conversation({conv1}, true)'), ':', 1),
  c.result, format('POST-SRV-PORUKE-UTISAJ: %s archives the conversation of Ana and Vesna: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'true'), ('vesna', 'true'), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('boris', 'ZD404'),
  ('nina', 'ZD404'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(pg_temp.ask(c.actor,
    'SELECT count(*)::text FROM institution.my_conversation_settings(ARRAY[{conv1}]::uuid[])'), ':', 1),
  c.result, format('POST-SRV-PORUKE-UTISAJ: %s reads their own state of the conversation of Ana and Vesna: %s',
                   c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('vesna', '1'), ('dora', '0'), ('iva', '0'), ('marko', '0'), ('boris', '0'),
  ('nina', '0'), ('petra', '0'), ('tomo', '0'), ('lea', '0'), ('anon', 'ZD401')
) AS c (actor, result);
-- POST-SRV-ODSUTNOST: the away state of the other members and the notes shown, for a member only;
-- nobody of the fixture is away here. The rest is in 410-user-away.sql.
SELECT is(
  split_part(pg_temp.ask(c.actor,
    'SELECT count(*)::text FROM institution.my_conversation_away(ARRAY[{conv1}]::uuid[])'), ':', 1),
  c.result, format('POST-SRV-ODSUTNOST: %s reads who is away in the conversation of Ana and Vesna: %s',
                   c.actor, c.result))
FROM (VALUES
  ('ana', '0'), ('vesna', '0'), ('dora', '0'), ('iva', '0'), ('marko', '0'), ('boris', '0'),
  ('nina', '0'), ('petra', '0'), ('tomo', '0'), ('lea', '0'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  split_part(pg_temp.ask(c.actor,
    $q$ SELECT count(*)::text FROM institution.conversation_away_notices({conv1}, '{}') $q$), ':', 1),
  c.result, format('POST-SRV-ODSUTNOST: %s reads the away notes of the conversation of Ana and Vesna: %s',
                   c.actor, c.result))
FROM (VALUES
  ('ana', '0'), ('vesna', '0'), ('dora', 'ZD404'), ('iva', 'ZD404'), ('marko', 'ZD404'), ('boris', 'ZD404'),
  ('nina', 'ZD404'), ('petra', 'ZD404'), ('tomo', 'ZD404'), ('lea', 'ZD404'), ('anon', 'ZD401')
) AS c (actor, result);

-- PAR-POR-KONTEKST-SRV: a conversation about a course is started only when every member, the caller
-- included, is a student of the course or of its teaching team; anyone else, a course of another
-- institution and an unknown one read ZD404, the same as an unknown account. Every cell is rolled
-- back. The contexts of the caller's own conversations are read by a member only; the conversation
-- of Ana and Vesna names none. Works and the rest are in 412-conversation-context.sql.
CREATE FUNCTION pg_temp.context_cell(p_actor text, p_other text, p_course text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = (
      SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE split_part(a, ':', 1) END
        FROM pg_temp.ask(p_actor, format(
          $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljeno.', %L, NULL) $q$,
          pg_temp.id(p_other), pg_temp.id(p_course))) a);
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    RETURN SQLERRM;
  END;
END
$$;
SELECT is(pg_temp.context_cell(c.actor, c.other, c.course), c.result,
  format('PAR-POR-KONTEKST-SRV: %s starts a conversation with %s about %s: %s', c.actor, c.other, c.course, c.result))
FROM (VALUES
  ('ana', 'dora', 'k1', 'ok'), ('vesna', 'dora', 'k1', 'ok'), ('dora', 'vesna', 'k1', 'ok'),
  ('marko', 'dora', 'k1', 'ZD404'), ('iva', 'dora', 'k1', 'ZD404'), ('boris', 'dora', 'k1', 'ZD404'),
  ('nina', 'dora', 'k1', 'ZD404'), ('ana', 'marko', 'k2', 'ZD404'), ('ana', 'dora', 'k3', 'ZD404'),
  ('ana', 'dora', 'nobody', 'ZD404'), ('petra', 'tomo', 'k1', 'ZD404'), ('anon', 'dora', 'k1', 'ZD401')
) AS c (actor, other, course, result);
SELECT is(
  split_part(pg_temp.ask(c.actor,
    'SELECT count(*)::text FROM institution.my_conversation_contexts(ARRAY[{conv1}]::uuid[])'), ':', 1),
  c.result, format('PAR-POR-KONTEKST-SRV: %s reads the context of the conversation of Ana and Vesna: %s',
                   c.actor, c.result))
FROM (VALUES
  ('ana', '0'), ('vesna', '0'), ('dora', '0'), ('iva', '0'), ('marko', '0'), ('boris', '0'),
  ('nina', '0'), ('petra', '0'), ('tomo', '0'), ('lea', '0'), ('anon', 'ZD401')
) AS c (actor, result);

-- 1i2f2. POST-SRV-PORUKE-POSTAVKE: the recipient's messages.allow_from (institution,
-- courses_and_mentors, staff) decides who may start a conversation with them; a refused sender reads
-- ZD404, the same as an unknown account. Boris (in no course) and Ana (a student of K1) set each value
-- in turn (the row written as the test's own role); every cell is rolled back. The mandatory paths (teacher and student of a course, mentor
-- and mentee, official messages) and the rest are in 405-conversation-allow-from.sql.
CREATE FUNCTION pg_temp.allow_from_cell(p_recipient text, p_setting text, p_sender text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    -- The row as settings.set_value writes it (its route is tested in 405, not called here).
    INSERT INTO settings.value (level, institution_id, user_id, key, value)
    SELECT 'personal', p.institution_id, p.id, 'messages.allow_from', to_jsonb(p_setting)
      FROM person p WHERE p.name = p_recipient;
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = (
      SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE split_part(a, ':', 1) END
        FROM pg_temp.ask(p_sender, format(
          $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljeno.') $q$,
          pg_temp.id(p_recipient))) a);
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    RETURN SQLERRM;
  END;
END
$$;
SELECT is(pg_temp.allow_from_cell(c.recipient, c.setting, c.sender), c.result,
  format('POST-SRV-PORUKE-POSTAVKE: %s with allow_from %s, %s starts a conversation: %s',
         c.recipient, c.setting, c.sender, c.result))
FROM (VALUES
  ('boris', 'institution', 'dora', 'ok'), ('boris', 'institution', 'vesna', 'ok'),
  ('boris', 'institution', 'marko', 'ok'), ('boris', 'institution', 'ana', 'ok'),
  ('boris', 'institution', 'nina', 'ok'), ('boris', 'institution', 'tomo', 'ZD404'),
  ('boris', 'institution', 'lea', 'ZD404'), ('boris', 'institution', 'anon', 'ZD401'),
  ('boris', 'courses_and_mentors', 'dora', 'ZD404'), ('boris', 'courses_and_mentors', 'vesna', 'ZD404'),
  ('boris', 'courses_and_mentors', 'marko', 'ZD404'), ('boris', 'courses_and_mentors', 'ana', 'ZD404'),
  ('boris', 'courses_and_mentors', 'nina', 'ZD404'), ('boris', 'courses_and_mentors', 'tomo', 'ZD404'),
  ('boris', 'staff', 'dora', 'ZD404'), ('boris', 'staff', 'vesna', 'ok'), ('boris', 'staff', 'marko', 'ok'),
  ('boris', 'staff', 'ana', 'ZD404'), ('boris', 'staff', 'nina', 'ZD404'), ('boris', 'staff', 'tomo', 'ZD404'),
  ('boris', 'staff', 'petra', 'ZD404'),
  ('ana', 'courses_and_mentors', 'dora', 'ok'), ('ana', 'courses_and_mentors', 'marko', 'ZD404'),
  ('ana', 'courses_and_mentors', 'boris', 'ZD404'), ('ana', 'courses_and_mentors', 'nina', 'ZD404'),
  ('ana', 'courses_and_mentors', 'iva', 'ok'),
  ('ana', 'staff', 'dora', 'ZD404'), ('ana', 'staff', 'marko', 'ok'), ('ana', 'staff', 'boris', 'ZD404'),
  ('ana', 'staff', 'iva', 'ok'), ('ana', 'staff', 'petra', 'ZD404')
) AS c (recipient, setting, sender, result);
SELECT is((SELECT count(*)::int FROM settings.value WHERE key = 'messages.allow_from'), 0,
  'POST-SRV-PORUKE-POSTAVKE: the cells left no setting behind');

-- 1i2g. SRV-PUSH: the Web Push subscriptions, switches and queue (institution.push_subscription,
-- push_preference, push_delivery) only through four RPCs of the web role and three of the worker; the
-- web role has no privilege on the tables. An account subscribes, reads and sets only its own; the
-- endpoint of another account is false and stays. Every endpoint and key is invented. The rest
-- (endpoint list, keys, replacement, the ten newest, the queue by trigger, the worker) is in
-- 358-web-push.sql.
CREATE FUNCTION pg_temp.push_sub(p_actor text, p_endpoint text) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.subscribe_push(%L, %L, %L)',
    p_endpoint, 'B' || repeat('A', 86), repeat('A', 22))), 1, 5)
$$;
SELECT is(pg_temp.push_sub(c.actor, c.endpoint), c.result,
  format('SRV-PUSH: %s subscribes %s: %s', c.actor, c.endpoint, c.result))
FROM (VALUES
  ('ana', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', 'ok'),
  ('dora', 'https://fcm.googleapis.com/fcm/send/demo-dora-1', 'ok'),
  ('vesna', 'https://updates.push.services.mozilla.com/wpush/v2/demo-vesna-1', 'ok'),
  ('tomo', 'https://web.push.apple.com/demo-tomo-1', 'ok'),
  ('anon', 'https://fcm.googleapis.com/fcm/send/demo-anon-1', 'ZD401'),
  ('ana', 'https://evil.invalid/demo', 'ZD422')
) AS c (actor, endpoint, result);
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', format(
    'SELECT count(*)::text FROM institution.push_subscription WHERE user_id = %L AND endpoint = %L',
    pg_temp.id(c.actor), c.endpoint)), c.result,
  format('SRV-PUSH: the row of %s for %s is %s', c.endpoint, c.actor, c.result))
FROM (VALUES
  ('ana', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', '1'),
  ('dora', 'https://fcm.googleapis.com/fcm/send/demo-dora-1', '1'),
  ('vesna', 'https://updates.push.services.mozilla.com/wpush/v2/demo-vesna-1', '1'),
  ('tomo', 'https://web.push.apple.com/demo-tomo-1', '1'),
  ('ana', 'https://fcm.googleapis.com/fcm/send/demo-dora-1', '0')
) AS c (actor, endpoint, result);
SELECT is(substr(pg_temp.ask(c.actor, format('SELECT institution.unsubscribe_push(%L)::text', c.endpoint)), 1, 5),
  c.result, format('SRV-PUSH: %s drops %s: %s', c.actor, c.endpoint, c.result))
FROM (VALUES
  ('dora', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', 'false'),
  ('vesna', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', 'false'),
  ('tomo', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', 'false'),
  ('ana', 'https://fcm.googleapis.com/fcm/send/demo-unknown-1', 'false'),
  ('anon', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', 'ZD401')
) AS c (actor, endpoint, result);
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
    'SELECT count(*)::text FROM institution.push_subscription WHERE endpoint = ''https://fcm.googleapis.com/fcm/send/demo-ana-1'''),
  '1', 'SRV-PUSH: the subscription of Ana is still there after the others tried to drop it');
SELECT is(substr(pg_temp.ask('ana', $q$ SELECT institution.unsubscribe_push('https://fcm.googleapis.com/fcm/send/demo-ana-1')::text $q$), 1, 5),
  'true', 'SRV-PUSH: Ana drops her own subscription');
SELECT is(substr(pg_temp.ask('ana', $q$ SELECT institution.unsubscribe_push('https://fcm.googleapis.com/fcm/send/demo-ana-1')::text $q$), 1, 5),
  'false', 'SRV-PUSH: dropping it again is false');
SELECT is(split_part(pg_temp.ask(c.actor,
    'SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences()'), ':', 1),
  c.result, format('SRV-PUSH: %s reads the switches before any is set: %s', c.actor, c.result))
FROM (VALUES ('ana', 'truetruetrue'), ('dora', 'truetruetrue'), ('vesna', 'truetruetrue'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(split_part(pg_temp.ask(c.actor, format(
    'SELECT revision::text || deadline::text || mentor_comment::text FROM institution.set_push_preferences(%s)', c.args)), ':', 1),
  c.result, format('SRV-PUSH: %s sets the switches %s: %s', c.actor, c.args, c.result))
FROM (VALUES
  ('ana', 'true, false, true', 'truefalsetrue'),
  ('vesna', 'true, true, false', 'truetruefalse'),
  ('ana', 'NULL, false, true', 'ZD422'),
  ('anon', 'true, true, true', 'ZD401')
) AS c (actor, args, result);
SELECT is(split_part(pg_temp.ask(c.actor,
    'SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences()'), ':', 1),
  c.result, format('SRV-PUSH: %s reads only their own switches: %s', c.actor, c.result))
FROM (VALUES ('ana', 'truefalsetrue'), ('vesna', 'truetruefalse'), ('dora', 'truetruetrue')) AS c (actor, result);
SELECT is_empty($$ SELECT t || ' ' || p FROM unnest(ARRAY['institution.push_subscription', 'institution.push_preference', 'institution.push_delivery']) AS t
    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
    WHERE has_table_privilege('ductus_app', t, p) OR has_table_privilege('ductus_worker', t, p) $$,
  'SRV-PUSH: neither the web role nor the worker has a privilege on the three tables');
SELECT bag_eq($$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) AS r
    CROSS JOIN unnest(ARRAY['app.worker_push_deadline_reminders()', 'app.worker_claim_push_deliveries(integer)',
                            'app.worker_record_push_delivery(uuid,text)', 'institution.subscribe_push(text,text,text)',
                            'institution.unsubscribe_push(text)', 'institution.push_preferences()',
                            'institution.set_push_preferences(boolean,boolean,boolean)']) AS f
    WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_worker app.worker_push_deadline_reminders()'), ('ductus_worker app.worker_claim_push_deliveries(integer)'),
            ('ductus_worker app.worker_record_push_delivery(uuid,text)'), ('ductus_app institution.subscribe_push(text,text,text)'),
            ('ductus_app institution.unsubscribe_push(text)'), ('ductus_app institution.push_preferences()'),
            ('ductus_app institution.set_push_preferences(boolean,boolean,boolean)') $$,
  'SRV-PUSH: the web role runs the four web functions, only the worker the three of the worker, public none');

-- 1i3. SRV-V13-MIG-VRSTA: the kind of document of an assignment
-- (institution.assignment.document_kind, evidence.document.document_kind).
-- Read like the rest of the assignment, written by nobody at runtime; a
-- foreign assignment is no row at all. The work rows are in
-- 046-evidence-open-work.sql.
SELECT is(
  pg_temp.ask(c.actor, $q$ SELECT coalesce((SELECT a.document_kind FROM institution.assignment a WHERE a.id = {z1}), 'no row') $q$),
  c.result, format('SRV-V13-MIG-VRSTA: %s reads the document kind of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'text'), ('marko', 'no row'), ('iva', 'no row'), ('ana', 'text'),
  ('dora', 'text'), ('tomo', 'no row'), ('petra', 'no row'), ('boris', 'no row')
) AS c (actor, result);
SELECT ok(pg_temp.ask(c.actor, $q$ UPDATE institution.assignment SET document_kind = 'slides' WHERE id = {z1} $q$)
    LIKE '42501: permission denied%',
  format('SRV-V13-MIG-VRSTA: %s cannot set the document kind of Z1', c.actor))
FROM (VALUES ('vesna'), ('iva')) AS c (actor);
SELECT is(
  (SELECT a.attnotnull::text || ' ' || pg_get_expr(d.adbin, d.adrelid) || ' ' || pg_get_constraintdef(k.oid)
     FROM pg_attribute a
     JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     JOIN pg_constraint k ON k.conrelid = a.attrelid AND k.conname = t.constraint_name
    WHERE a.attrelid = t.relation::regclass AND a.attname = 'document_kind'),
  $$true 'text'::text CHECK ((document_kind = ANY (ARRAY['text'::text, 'slides'::text, 'spreadsheet'::text])))$$,
  format('SRV-V13-MIG-VRSTA, SRV-V14-KIND: %s.document_kind is text, slides or spreadsheet, never null, text by default', t.relation))
FROM (VALUES ('institution.assignment', 'assignment_document_kind_check'),
             ('evidence.document', 'document_document_kind_check')) AS t (relation, constraint_name);
SELECT ok(NOT has_column_privilege('ductus_app', 'evidence.document'::regclass, 'document_kind', 'INSERT,UPDATE')
    AND NOT has_column_privilege('ductus_app', 'institution.assignment'::regclass, 'document_kind', 'INSERT,UPDATE'),
  'SRV-V13-MIG-VRSTA: the application role cannot write a document kind of an assignment or of a work');
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig)
    AND has_function_privilege('ductus_evidence', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE'),
  'SRV-V13-MIG-VRSTA: app.assignment_document_kind is a definer bridge for the evidence role only')
  FROM pg_proc p WHERE p.oid = 'app.assignment_document_kind(uuid)'::regprocedure;
SELECT is(app.assignment_document_kind(pg_temp.id('z1')) || ' ' || app.assignment_document_kind(gen_random_uuid()),
  'text text', 'SRV-V13-MIG-VRSTA: the bridge answers text for a text assignment and for an unknown one');

-- 1i3a. SRV-V14-KIND: 'spreadsheet' is a third kind. The application role
-- cannot write it; written by the table owner (inside this rolled-back transaction)
-- it is read like any other kind: by the student and teacher of Z1 only, and
-- a foreign assignment is no row at all (the same as 404 on the wire). A name
-- outside the three is refused by the CHECK.
SELECT ok(pg_temp.ask(c.actor, $q$ UPDATE institution.assignment SET document_kind = 'spreadsheet' WHERE id = {z1} $q$)
    LIKE '42501: permission denied%',
  format('SRV-V14-KIND: %s cannot set the spreadsheet kind of Z1', c.actor))
FROM (VALUES ('vesna'), ('iva'), ('ana'), ('marko')) AS c (actor);
SELECT throws_ok($q$ UPDATE institution.assignment SET document_kind = 'sheet' WHERE id = $q$ || quote_literal(pg_temp.id('z1')),
  '23514', NULL, 'SRV-V14-KIND: a kind outside text, slides and spreadsheet is refused');
SELECT lives_ok($q$ UPDATE institution.assignment SET document_kind = 'spreadsheet' WHERE id = $q$ || quote_literal(pg_temp.id('z1')),
  'SRV-V14-KIND: the spreadsheet kind is accepted by the CHECK');
SELECT is(
  pg_temp.ask(c.actor, $q$ SELECT coalesce((SELECT a.document_kind FROM institution.assignment a WHERE a.id = {z1}), 'no row') $q$),
  c.result, format('SRV-V14-KIND: %s reads the spreadsheet kind of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'spreadsheet'), ('marko', 'no row'), ('iva', 'no row'), ('ana', 'spreadsheet'),
  ('dora', 'spreadsheet'), ('tomo', 'no row'), ('petra', 'no row'), ('boris', 'no row')
) AS c (actor, result);
SELECT is(app.assignment_document_kind(pg_temp.id('z1')), 'spreadsheet',
  'SRV-V14-KIND: the bridge answers spreadsheet for a spreadsheet assignment');
UPDATE institution.assignment SET document_kind = 'text' WHERE id = pg_temp.id('z1');
SELECT is(app.assignment_document_kind(pg_temp.id('z1')), 'text', 'SRV-V14-KIND: and text again once restored');

-- 1i2a. SRV-NF4-KASNA-POLJE: whether a submission after the deadline is
-- allowed (institution.assignment.late_submission_allowed) is set only by the
-- teacher of the assignment and read only by a student of its course. The
-- rest is in 248-assignment-late-submission.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT late_submission_allowed::text FROM institution.set_late_submission_allowed({z1}, true)'), 1, 5),
  c.result, format('SRV-NF4-KASNA-POLJE: %s sets late submission of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'true'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  pg_temp.ask(c.actor, 'SELECT outcome FROM app.my_assignment_late_submission({z1})'),
  c.result, format('SRV-NF4-KASNA-POLJE: %s reads late submission of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'found'), ('dora', 'found'), ('vesna', 'not_found'), ('marko', 'not_found'), ('boris', 'not_found'),
  ('iva', 'not_found'), ('tomo', 'not_found'), ('petra', 'not_found')
) AS c (actor, result);
-- F4-NAS-R01: only the teacher of the assignment reads it back; another
-- teacher, a student and anyone else read not_found (20261220320000).
SELECT is(
  split_part(pg_temp.ask(c.actor, 'SELECT outcome FROM app.teacher_assignment_late_submission({z1})'), ':', 1),
  c.result, format('F4-NAS-R01: %s reads late submission of Z1 as teacher: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'found'), ('marko', 'not_found'), ('boris', 'not_found'), ('iva', 'not_found'), ('ana', 'not_found'),
  ('dora', 'not_found'), ('tomo', 'not_found'), ('petra', 'not_found'), ('anon', 'ZD401')
) AS c (actor, result);
-- 1i2b. SRV-NF4-KASNA-PROVEDBA: request_submission reads the field through
-- app.student_late_submission_allowed, as the evidence role, only for a
-- student of the assignment; null for everyone else. The rest is in
-- 249-late-submission-enforcement.sql.
SELECT is(
  coalesce(pg_temp.ask_as('ductus_evidence', c.actor, 'SELECT app.student_late_submission_allowed({z1})::text'), 'null'),
  c.result, format('SRV-NF4-KASNA-PROVEDBA: %s reads late submission of Z1 through the bridge: %s', c.actor, c.result))
FROM (VALUES
  ('ana', 'true'), ('dora', 'true'), ('vesna', 'null'), ('marko', 'null'), ('iva', 'null'),
  ('tomo', 'null'), ('petra', 'null'), ('anon', 'null')
) AS c (actor, result);
-- 1i2c. SRV-NF4-IZNIMKA-PREDAJA: request_submission (the evidence role) and
-- student.assignment-work.get (the web role) read the caller's own latest
-- late-submission exception through app.student_late_exception_until, only
-- for a student of the assignment (Ana's was recorded above); null for
-- everyone else, Dora included. The rest is in
-- 253-late-submission-exception-honoured.sql.
SELECT is(
  coalesce(pg_temp.ask_as(r.role, c.actor, 'SELECT (app.student_late_exception_until({z1}) > now())::text'), 'null'),
  c.result, format('SRV-NF4-IZNIMKA-PREDAJA: %s reads the own exception of Z1 as %s: %s', c.actor, r.role, c.result))
FROM (VALUES
  ('ana', 'true'), ('dora', 'null'), ('vesna', 'null'), ('marko', 'null'), ('iva', 'null'),
  ('tomo', 'null'), ('petra', 'null'), ('anon', 'null')
) AS c (actor, result)
CROSS JOIN (VALUES ('ductus_evidence'), ('ductus_app')) AS r (role);

-- 1i3. SRV-IZJAVA-PITANJE: the teacher's question with the declaration
-- (audit.declaration_question_event) only through its RPCs, only for the
-- teacher of the assignment; the answer (declaration.question_answer) only
-- for the teacher or mentor of the student's work, the owner reads hers in
-- read_statement. The rest is in 232-declaration-question.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT coalesce(question_text, ''none'') FROM institution.declaration_question_setting({z1})'), 1, 5),
  c.result, format('SRV-IZJAVA-PITANJE: %s reads the declaration question of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'none'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT coalesce(question_text, ''none'') FROM institution.set_declaration_question({z1}, NULL)'), 1, 5),
  c.result, format('SRV-IZJAVA-PITANJE: %s sets the declaration question of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'none'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT coalesce(answer::text, ''none'') FROM app.teacher_declaration_answer({z1}, {ana})'), 1, 5),
  c.result, format('SRV-IZJAVA-PITANJE: %s reads the declaration answer of Ana in Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'none'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);
-- AI-IZJAVA-UVIJEK-SRV: the reflection has the readers of the answer.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT coalesce(app.teacher_declaration_reflection({z1}, {ana}), ''none'')'), 1, 5),
  c.result, format('AI-IZJAVA-UVIJEK-SRV: %s reads the reflection of Ana in Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'none'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('tomo', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401')
) AS c (actor, result);

SELECT is(pg_temp.ask(c.actor, 'SELECT count(*) FROM institution.student_deadline_history({z1})'), c.result,
  format('SRV-1509: %s reads only the own history of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('ana', '1'), ('dora', '0'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
  ('iva', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('tomo', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated')
) AS c (actor, result);

-- 1j. SRV-1110: the Merlin package (institution.merlin_package and the record
-- of its downloads, institution.merlin_package_download) only through their
-- RPCs; the web role has no privilege or policy on either table. One cell per
-- actor asking for the package of Z1 of K1; building, reading, downloading,
-- expiry and the append-only record are in 167-merlin-package-access.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, 'SELECT state FROM institution.request_merlin_package({z1}, ''kljuc-matrica'')'), 1, 6),
  c.result, format('SRV-1110: %s asks for the Merlin package of Z1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'queued'), ('marko', 'ZD403:'), ('iva', 'ZD403:'), ('ana', 'ZD403:'), ('dora', 'ZD403:'),
  ('boris', 'ZD403:'), ('nina', 'ZD403:'), ('tomo', 'ZD403:'), ('lea', 'ZD403:'), ('petra', 'ZD403:'),
  ('anon', 'ZD401:')
) AS c (actor, result);

-- 1k. SRV-1904 (P-D4): copying an assignment only through
-- institution.copy_assignment, which needs the caller to teach the source and
-- the target course. One cell per actor copying Z1 into K1; Vesna's opening
-- after the deadline passes the relation check and stops at the input, so the
-- matrix writes no assignment. The copy itself is in 206-assignment-copy.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT institution.copy_assignment({z1}, {k1}, gen_random_uuid(), now() + interval '2 days', now() + interval '1 day') $$), 1, 5),
  c.result, format('SRV-1904: %s copies Z1 into K1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD422'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('boris', 'ZD403'), ('nina', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('petra', 'ZD403'),
  ('anon', 'ZD401')
) AS c (actor, result);

-- 1k2. FUN-KOPIJA-BAZA: copying every assignment of a course only through
-- institution.copy_course_assignments, which needs the caller to teach both
-- courses. One cell per actor copying K1 into K1; Vesna passes the relation
-- check and stops at the input (the same course twice), so the matrix writes
-- no assignment. The copy itself is in 302-course-assignments-copy.sql.
SELECT is(
  substr(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM institution.copy_course_assignments({k1}, {k1}, gen_random_uuid(), 0) $$), 1, 5),
  c.result, format('FUN-KOPIJA-BAZA: %s copies the assignments of K1 into K1: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD422'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'),
  ('boris', 'ZD403'), ('nina', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('petra', 'ZD403'),
  ('anon', 'ZD401')
) AS c (actor, result);

-- SRV-1103: actor-level cases are in 161-work-milestone-access.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_work_milestones(text)', 'app.set_work_milestone_due(text,uuid,timestamptz)',
       'app.read_work_milestone_states(text)', 'app.submit_work_milestone(text,uuid)',
       'app.request_work_milestone_revision(text,uuid,text,timestamptz)', 'app.approve_work_milestone(text,uuid,text)',
       'app.change_work_milestone(text,uuid,text,timestamptz)', 'app.delete_work_milestone(text,uuid)',
       'app.read_milestone_template()', 'app.publish_milestone_template(integer,boolean,jsonb)',
       'app.read_work_milestone_plan(text)', 'app.add_work_milestone(text,text,timestamptz,text)',
       'app.apply_milestone_template_to_work(text)',
       'app.read_assignment_milestones(uuid)', 'app.replace_assignment_milestones(uuid,jsonb)',
       'app.read_assignment_rubric_teacher(uuid)', 'app.read_assignment_rubric_student(uuid)',
       'app.publish_scaled_assignment_rubric(uuid,integer,jsonb,jsonb)', 'app.read_assignment_rubric_scale(uuid,text)',
       'app.publish_assignment_rubric(uuid,integer,jsonb)', 'app.assignment_rubric_stats(uuid)', 'app.list_assignment_rubric_changes(uuid,text)',
       'app.read_work_template(text)', 'app.publish_work_template(text,integer,jsonb,jsonb,text)',
       'app.read_styled_work_template(text)', 'app.publish_styled_work_template(text,integer,jsonb,jsonb,text)',
       'app.set_assignment_template(uuid,boolean)', 'app.read_assignment_template(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-1103: only ductus_app and the owner execute the milestone RPCs'
);

-- F4-NAS-R16-SRV: actor-level cases are in 261-work-revision-due.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.read_work_revision_due(text)'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.read_work_revision_due(text)', 'EXECUTE') $$,
  'F4-NAS-R16-SRV: only ductus_app and the owner execute the revision due read'
);
-- SRV-MENTOR-2: actor-level cases are in 234-thesis-forms-consent.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_thesis_forms()', 'app.publish_thesis_form(text,text,text[],boolean)',
       'app.read_thesis_setting()', 'app.set_thesis_setting(boolean)',
       'app.read_work_thesis_forms(text)', 'app.set_work_thesis_form_state(text,text,text)',
       'app.read_work_mentor_consent(text)', 'app.read_work_mentor_consent_events(text)',
       'app.set_work_mentor_consent(text,boolean,text)', 'app.read_work_thesis_stage(text)',
       'app.set_work_thesis_stage(text,text,timestamptz)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-MENTOR-2: only ductus_app and the owner execute the thesis form, consent and stage RPCs'
);
-- SRV-V16-TEMA-PRIJEDLOG: actor-level cases are in 247-thesis-topic.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_work_thesis_topic(text)', 'app.read_work_thesis_topic_history(text)',
       'app.set_work_thesis_topic(text,text,text)', 'app.decide_work_thesis_topic(text,integer,text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V16-TEMA-PRIJEDLOG: only ductus_app and the owner execute the thesis topic RPCs'
);
-- SRV-V16-POVJERENSTVO-ZAPIS: actor-level cases are in 248-thesis-committee.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_work_thesis_committee(text)', 'app.set_work_thesis_committee(text,jsonb)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V16-POVJERENSTVO-ZAPIS: only ductus_app and the owner execute the thesis committee RPCs'
);
-- SRV-V16-POPIS-FAKULTET: actor-level cases are in 249-thesis-overview.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_thesis_overview(text,integer,boolean,timestamptz,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V16-POPIS-FAKULTET: only ductus_app and the owner execute the thesis overview RPC'
);
-- NF-A-IZVJESCE-DEKANAT-SRV: actor-level cases are in 250-thesis-report.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_thesis_report(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'NF-A-IZVJESCE-DEKANAT-SRV: only ductus_app and the owner execute the thesis report RPC'
);
-- SRV-IZVJESCA-USTANOVE-DODATAK: actor-level cases are in 366-institution-reports-admin-only.sql
-- and 386-thesis-report-filtered.sql.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.read_thesis_report_filtered(text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-IZVJESCA-USTANOVE-DODATAK: only ductus_app and the owner execute the filtered thesis report RPC'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.thesis_work_documents'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public' UNION ALL SELECT 'ductus_app') AS r
     WHERE has_function_privilege(r.rolname, 'app.thesis_work_documents()', 'EXECUTE') $$,
  'SRV-V16-POPIS-FAKULTET: only the identity owner and the evidence owner execute the document helper'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.open_practice_placement(uuid,text,date,date)',
       'app.add_practice_entry(uuid,date,numeric,text,uuid)', 'app.sign_practice_entries(uuid,date,text)',
       'app.practice_placements()', 'app.practice_entries(uuid)', 'app.practice_signoffs(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V19-DNEVNIK-BAZA: only ductus_app and the owner execute the practice journal RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.open_practice_placement(uuid,text,date,date)',
               'app.add_practice_entry(uuid,date,numeric,text,uuid)', 'app.sign_practice_entries(uuid,date,text)',
               'app.practice_placements()', 'app.practice_entries(uuid)', 'app.practice_signoffs(uuid)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V19-DNEVNIK-BAZA: the web role calls the practice journal RPCs, all SECURITY DEFINER');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.set_assignment_team_setting(uuid,boolean,integer,integer,text)',
       'app.assignment_team_setting(uuid)', 'app.team_action(uuid,text,uuid)', 'app.student_team(uuid)',
       'app.teacher_teams(uuid)', 'app.teacher_create_team(uuid)', 'app.teacher_team_member(uuid,uuid,uuid,text)',
       'app.set_assignment_team_setting(uuid,boolean,integer,integer,text,text)', 'app.assignment_team_document_mode(uuid)',
       'app.team_document_changes(uuid,uuid)', 'app.team_document_record_change(uuid,bytea)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V19-GRUPA-BAZA: only ductus_app and the owner execute the team RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.set_assignment_team_setting(uuid,boolean,integer,integer,text)',
               'app.assignment_team_setting(uuid)', 'app.team_action(uuid,text,uuid)', 'app.student_team(uuid)',
               'app.teacher_teams(uuid)', 'app.teacher_create_team(uuid)', 'app.teacher_team_member(uuid,uuid,uuid,text)',
       'app.set_assignment_team_setting(uuid,boolean,integer,integer,text,text)', 'app.assignment_team_document_mode(uuid)',
       'app.team_document_changes(uuid,uuid)', 'app.team_document_record_change(uuid,bytea)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V19-GRUPA-BAZA: the web role calls the team RPCs, all SECURITY DEFINER');
-- The helper that reads the state of a part from the evidence is the identity role's alone.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute the team part-state helper'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.work_team_part_states(uuid,uuid[])', 'EXECUTE') $$,
  'SRV-V19-GRUPA-BAZA: only the identity role and its owner execute the part-state helper'
);

SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.set_peer_review_round(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb)',
       'app.peer_review_round(uuid)', 'app.allocate_peer_review(uuid)', 'app.peer_review_tasks(uuid)',
       'app.peer_review_work(uuid)', 'app.add_peer_review(uuid,jsonb,text)', 'app.peer_reviews_received(uuid)',
       'app.peer_review_overview(uuid)', 'app.withdraw_peer_review(uuid,uuid,text)',
       'app.set_peer_review_round_v2(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb,boolean)',
       'app.peer_review_round_v2(uuid)',
       'app.add_peer_review_v2(uuid,jsonb,text,uuid)',
       'app.moderate_peer_review(uuid,uuid,text,text)',
       'app.respond_peer_review(uuid,uuid,text)',
       'app.peer_review_overview_v2(uuid)',
       'app.peer_review_detail(uuid,uuid)',
       'app.peer_review_tasks_v2(uuid)',
       'app.peer_review_task_info(uuid)',
       'app.peer_reviews_received_v2(uuid)',
       'app.add_peer_review_calibration_sample(uuid,text,text,jsonb)',
       'app.peer_review_calibration_samples(uuid)',
       'app.rate_peer_review_calibration(uuid,uuid,jsonb)',
       'app.peer_review_usefulness_received(uuid)',
       'app.rate_peer_review_usefulness(uuid,uuid,integer)',
       'app.peer_review_calibration_overview(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V19-RECENZIJA-BAZA: only ductus_app and the owner execute the review RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.set_peer_review_round(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb)',
       'app.peer_review_round(uuid)', 'app.allocate_peer_review(uuid)', 'app.peer_review_tasks(uuid)',
       'app.peer_review_work(uuid)', 'app.add_peer_review(uuid,jsonb,text)', 'app.peer_reviews_received(uuid)',
       'app.peer_review_overview(uuid)', 'app.withdraw_peer_review(uuid,uuid,text)',
       'app.set_peer_review_round_v2(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb,boolean)',
       'app.peer_review_round_v2(uuid)',
       'app.add_peer_review_v2(uuid,jsonb,text,uuid)',
       'app.moderate_peer_review(uuid,uuid,text,text)',
       'app.respond_peer_review(uuid,uuid,text)',
       'app.peer_review_overview_v2(uuid)',
       'app.peer_review_detail(uuid,uuid)',
       'app.peer_review_tasks_v2(uuid)',
       'app.peer_review_task_info(uuid)',
       'app.peer_reviews_received_v2(uuid)',
       'app.add_peer_review_calibration_sample(uuid,text,text,jsonb)',
       'app.peer_review_calibration_samples(uuid)',
       'app.rate_peer_review_calibration(uuid,uuid,jsonb)',
       'app.peer_review_usefulness_received(uuid)',
       'app.rate_peer_review_usefulness(uuid,uuid,integer)',
       'app.peer_review_calibration_overview(uuid)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V19-RECENZIJA-BAZA: the web role calls the review RPCs, all SECURITY DEFINER');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.create_questionnaire(uuid,text,jsonb)', 'app.update_questionnaire(uuid,text,jsonb)', 'app.set_questionnaire_state(uuid,text)', 'app.teacher_questionnaires(uuid)', 'app.teacher_questionnaire(uuid)', 'app.student_questionnaires()', 'app.student_questionnaire(uuid)', 'app.submit_questionnaire_response(uuid,jsonb)', 'app.manual_questionnaire_response(uuid,jsonb)', 'app.questionnaire_answer_rows(uuid)', 'app.questionnaire_response_ids(uuid)',
       'app.publish_questionnaire_results(uuid)', 'app.withdraw_questionnaire_results(uuid)', 'app.student_questionnaire_results_list()', 'app.student_questionnaire_results(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V18-UPITNIK-BAZA: only ductus_app and the owner execute the questionnaire RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.create_questionnaire(uuid,text,jsonb)', 'app.update_questionnaire(uuid,text,jsonb)', 'app.set_questionnaire_state(uuid,text)', 'app.teacher_questionnaires(uuid)', 'app.teacher_questionnaire(uuid)', 'app.student_questionnaires()', 'app.student_questionnaire(uuid)', 'app.submit_questionnaire_response(uuid,jsonb)', 'app.manual_questionnaire_response(uuid,jsonb)', 'app.questionnaire_answer_rows(uuid)', 'app.questionnaire_response_ids(uuid)',
       'app.publish_questionnaire_results(uuid)', 'app.withdraw_questionnaire_results(uuid)', 'app.student_questionnaire_results_list()', 'app.student_questionnaire_results(uuid)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V18-UPITNIK-BAZA: the web role calls the questionnaire RPCs, all SECURITY DEFINER');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.create_qual_material(text,text,text)', 'app.qual_materials()', 'app.qual_material(uuid)', 'app.delete_qual_material(uuid)', 'app.create_qual_code(text,text)', 'app.qual_codes()', 'app.update_qual_code(uuid,text,text)', 'app.move_qual_code(uuid,integer)', 'app.delete_qual_code(uuid,boolean)', 'app.create_qual_segment(uuid,uuid,integer,integer,integer,text,text)', 'app.qual_segments(uuid)', 'app.delete_qual_segment(uuid)', 'app.qual_export_segments(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V18-KODIRANJE-BAZA: only ductus_app and the owner execute the coding RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.create_qual_material(text,text,text)', 'app.qual_materials()', 'app.qual_material(uuid)', 'app.delete_qual_material(uuid)', 'app.create_qual_code(text,text)', 'app.qual_codes()', 'app.update_qual_code(uuid,text,text)', 'app.move_qual_code(uuid,integer)', 'app.delete_qual_code(uuid,boolean)', 'app.create_qual_segment(uuid,uuid,integer,integer,integer,text,text)', 'app.qual_segments(uuid)', 'app.delete_qual_segment(uuid)', 'app.qual_export_segments(uuid)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V18-KODIRANJE-BAZA: the web role calls the coding RPCs, all SECURITY DEFINER');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.get_assignment_code_tests(uuid)', 'app.set_assignment_code_tests(uuid,text,jsonb)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V21-KOD-TESTOVI-DB: only ductus_app and the owner execute the code tests RPCs'
);
SELECT ok((SELECT bool_and(has_function_privilege('ductus_app', f, 'EXECUTE') AND p.prosecdef)
             FROM unnest(ARRAY['app.get_assignment_code_tests(uuid)', 'app.set_assignment_code_tests(uuid,text,jsonb)']) f
             JOIN pg_proc p ON p.oid = f::regprocedure),
  'SRV-V21-KOD-TESTOVI-DB: the web role calls the code tests RPCs, all SECURITY DEFINER');
-- The helpers that read the submissions and the text from the evidence are the identity role's alone.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.peer_review_submitted(uuid)', 'app.peer_review_blocks(uuid,uuid)',
                             'app.peer_review_document(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'SRV-V19-RECENZIJA-BAZA: only the identity role and its owner execute the evidence helpers of the review'
);

-- 2. Role by table by operation, as it is migrated. Each cell runs the
-- statement as that role and reports why it stopped.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_table text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_column text;
  v_result text;
BEGIN
  SELECT attname INTO STRICT v_column FROM pg_attribute
   WHERE attrelid = ('institution.' || p_table)::regclass AND attnum = 1;
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN format('SELECT ''rows='' || count(*) FROM institution.%I', p_table)
    WHEN 'INSERT' THEN format(
      'WITH x AS (INSERT INTO institution.%I DEFAULT VALUES RETURNING 1) SELECT ''rows='' || count(*) FROM x', p_table)
    WHEN 'UPDATE' THEN format(
      'WITH x AS (UPDATE institution.%I SET %I = DEFAULT RETURNING 1) SELECT ''rows='' || count(*) FROM x', p_table, v_column)
    WHEN 'DELETE' THEN format(
      'WITH x AS (DELETE FROM institution.%I RETURNING 1) SELECT ''rows='' || count(*) FROM x', p_table)
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'refused by RLS'
    ELSE v_result
  END;
END
$$;

CREATE TEMP TABLE cell AS
SELECT r.role, t.tbl, o.op, r.n AS role_n, t.n AS tbl_n, o.n AS op_n
FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                  'ductus_migrator', 'ductus_test_stranger']) WITH ORDINALITY AS r (role, n)
CROSS JOIN unnest(ARRAY['institution_settings', 'institution_role', 'course', 'course_enrollment_code',
                        'course_member', 'enrollment_attempt', 'assignment', 'assignment_version',
                        'notice_acknowledgment', 'faculty_work_rule', 'mentorship', 'notification',
                        'course_holder', 'course_assistant', 'seminar_group', 'seminar_group_teacher', 'seminar_group_member',
                        'course_editor', 'team_substitution', 'work_grant', 'mentorship_request',
                        'faculty_rule_version', 'work_language_override', 'work_accommodation',
                        'notice_read', 'work_source', 'source_note', 'source_check', 'source_annotation', 'student_calendar_feed', 'work_rules_choice', 'work_citation_style_choice', 'work_attachment_blur', 'work_attachment_origin', 'work_profile', 'feedback_snippet', 'lekta_faculty_request', 'lekta_faculty_request_quota', 'lekta_editor_repair', 'work_attachment', 'research_attachment', 'research_attachment_version', 'work_drawing', 'work_drawing_version', 'source_proof', 'deadline_extension', 'late_submission_exception',
                        'merlin_package', 'merlin_package_download', 'consultation_slot', 'work_milestone',
                        'work_milestone_deadline', 'work_milestone_progress', 'work_milestone_event', 'milestone_template_version', 'assignment_rubric_version', 'assignment_rubric_change', 'work_template_version', 'assignment_template_pin', 'assignment_template_pin_change', 'faculty_unit', 'rules_profile', 'input_rhythm_unit_setting', 'retention_rule', 'faculty_ai_record', 'faculty_ai_record_check', 'mentor_note', 'mentor_working_style', 'course_copy_request', 'submission_withdrawal_setting',
                        'work_interview', 'work_interview_question', 'work_interview_explanation', 'work_interview_note',
                        'thesis_form', 'thesis_setting', 'work_thesis_form_event', 'work_mentor_consent_event', 'work_thesis_stage_event',
                        'mentorship_opening', 'work_thesis_topic_version', 'work_thesis_topic_decision', 'work_thesis_committee_change', 'work_thesis_committee_member', 'practice_placement', 'practice_entry', 'practice_signoff',
                        'assignment_team_setting', 'work_team', 'work_team_member_event', 'team_deadline_grant', 'peer_review_round', 'peer_review_allocation', 'peer_review', 'peer_review_withdrawal', 'peer_review_attempt', 'peer_review_decision', 'peer_review_response', 'peer_review_calibration_sample', 'peer_review_calibration_rating', 'peer_review_usefulness', 'questionnaire', 'questionnaire_question', 'questionnaire_response', 'questionnaire_answer', 'questionnaire_participation', 'qual_material', 'qual_code', 'qual_segment', 'assignment_code_tests',
                        'course_assistant_setting', 'notification_muted_kinds', 'push_subscription', 'push_preference', 'push_delivery', 'work_team_document', 'work_team_document_change',
                        'course_profile', 'course_teaching_hours', 'course_assessment', 'course_assessment_element', 'course_grade_band',
                        'course_week', 'course_week_material', 'course_week_assignment', 'course_announcement', 'course_syllabus',
                        'mentorship_transfer', 'mentorship_transfer_item', 'mentor_substitution', 'institution_announcement', 'notification_digest', 'person_offboarding', 'isvu_grade_export',
                        'conversation', 'conversation_member', 'conversation_message', 'conversation_read',
                        'conversation_member_setting', 'conversation_away_notice'])
                        WITH ORDINALITY AS t (tbl, n)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);

SELECT is(
  pg_temp.probe(role, 'anon', tbl, op),
  CASE WHEN role = 'ductus_app' AND op = 'SELECT' AND tbl NOT IN ('enrollment_attempt', 'faculty_work_rule', 'notification', 'work_source', 'source_note', 'source_check', 'source_annotation', 'student_calendar_feed', 'work_rules_choice', 'work_citation_style_choice', 'work_attachment_blur', 'work_attachment_origin', 'work_profile', 'feedback_snippet', 'lekta_faculty_request', 'lekta_faculty_request_quota', 'lekta_editor_repair', 'work_attachment', 'research_attachment', 'research_attachment_version', 'work_drawing', 'work_drawing_version', 'source_proof', 'deadline_extension', 'late_submission_exception', 'merlin_package', 'merlin_package_download', 'consultation_slot', 'work_milestone', 'work_milestone_deadline', 'work_milestone_progress', 'work_milestone_event', 'milestone_template_version', 'assignment_rubric_version', 'assignment_rubric_change', 'work_template_version', 'assignment_template_pin', 'assignment_template_pin_change', 'faculty_unit', 'rules_profile', 'input_rhythm_unit_setting', 'retention_rule', 'faculty_ai_record', 'faculty_ai_record_check', 'course_assistant', 'submission_withdrawal_setting', 'work_interview', 'work_interview_question', 'work_interview_explanation', 'work_interview_note', 'thesis_form', 'thesis_setting', 'work_thesis_form_event', 'work_mentor_consent_event', 'work_thesis_stage_event', 'work_thesis_topic_version', 'work_thesis_topic_decision', 'work_thesis_committee_change', 'work_thesis_committee_member', 'mentorship_opening', 'practice_placement', 'practice_entry', 'practice_signoff', 'assignment_team_setting', 'work_team', 'work_team_member_event', 'work_team_document', 'work_team_document_change', 'peer_review_round', 'peer_review_allocation', 'peer_review', 'peer_review_withdrawal', 'peer_review_attempt', 'peer_review_decision', 'peer_review_response', 'questionnaire', 'questionnaire_question', 'questionnaire_response', 'questionnaire_answer', 'questionnaire_participation', 'qual_material', 'qual_code', 'qual_segment', 'assignment_code_tests', 'course_assistant_setting', 'notification_muted_kinds', 'push_subscription', 'push_preference', 'push_delivery', 'mentor_working_style', 'course_copy_request', 'course_profile', 'course_teaching_hours', 'course_assessment', 'course_assessment_element', 'course_grade_band', 'course_week', 'course_week_material', 'course_week_assignment', 'course_announcement', 'course_syllabus', 'mentorship_transfer', 'mentorship_transfer_item', 'mentor_substitution', 'institution_announcement', 'notification_digest', 'person_offboarding', 'team_deadline_grant', 'isvu_grade_export', 'conversation', 'conversation_member', 'conversation_message', 'conversation_read', 'conversation_member_setting', 'conversation_away_notice', 'peer_review_calibration_sample', 'peer_review_calibration_rating', 'peer_review_usefulness') THEN 'rows=0'
       WHEN role IN ('ductus_app', 'ductus_migrator') THEN 'no table privilege'
       ELSE 'no schema privilege' END,
  format('%s: %s on %s', role, op, tbl)
)
FROM cell ORDER BY role_n, tbl_n, op_n;

-- The owner role holds every privilege and, with RLS forced, reads through
-- its own policy. It cannot log in; only the functions act as it.
SELECT ok(
  has_table_privilege('ductus_identity', ('institution.' || tbl)::regclass, op),
  format('ductus_identity (owner): %s on %s', op, tbl)
)
FROM cell WHERE role = 'ductus_app' ORDER BY tbl_n, op_n;
SELECT is(
  pg_temp.ask_as('ductus_identity', 'anon', 'SELECT count(*) FROM institution.course'), '3',
  'ductus_identity reads through the owner policy'
);

-- 3. Who sees what through ductus_app. One line per actor: every row the
-- session can read in the eight readable tables. A version reads as
-- assignment.number, an acknowledgment as assignment.number.student.
CREATE FUNCTION pg_temp.sees(p_actor text) RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT concat_ws(' | ',
      'courses: ' || coalesce((SELECT string_agg(c.name, ' ' ORDER BY c.name) FROM institution.course c), '-'),
      'members: ' || coalesce((
        SELECT string_agg(k.name || '.' || p.name || CASE WHEN m.member_to IS NULL THEN '' ELSE '(ended)' END,
                          ' ' ORDER BY k.name, p.name)
        FROM institution.course_member m
        JOIN ref k ON k.val = m.course_id::text
        JOIN person p ON p.id = m.user_id), '-'),
      'codes: ' || (SELECT count(*) FROM institution.course_enrollment_code),
      'roles: ' || coalesce((
        SELECT string_agg(p.name || '.' || r.role, ' ' ORDER BY p.name)
        FROM institution.institution_role r JOIN person p ON p.id = r.user_id), '-'),
      'settings: ' || coalesce((SELECT string_agg(s.display_name, ' ') FROM institution.institution_settings s), '-'),
      'assignments: ' || coalesce((
        SELECT string_agg(z.name, ' ' ORDER BY z.name)
        FROM institution.assignment a JOIN ref z ON z.val = a.id::text), '-'),
      'versions: ' || coalesce((
        SELECT string_agg(z.name || '.' || v.version_no, ' ' ORDER BY z.name, v.version_no)
        FROM institution.assignment_version v JOIN ref z ON z.val = v.assignment_id::text), '-'),
      'acks: ' || coalesce((
        SELECT string_agg(z.name || '.' || n.version_no || '.' || p.name, ' ' ORDER BY z.name, n.version_no, p.name)
        FROM institution.notice_acknowledgment n
        JOIN ref z ON z.val = n.assignment_id::text
        JOIN person p ON p.id = n.student_id), '-'))
  $q$)
$f$;
-- What a session with no part in any course reads of part 2.
CREATE FUNCTION pg_temp.none() RETURNS text
LANGUAGE sql AS $$ SELECT ' | assignments: - | versions: - | acks: -' $$;

SELECT is(pg_temp.sees(v.actor), v.expected, v.actor || ': ' || v.note)
FROM (VALUES
  (1, 'vesna', 'courses: K1 | members: k1.ana k1.dora k1.vesna | codes: 2 | roles: - | settings: -'
               ' | assignments: z1 | versions: z1.1 z1.2 | acks: z1.1.ana z1.1.dora z1.2.ana',
   'teacher of K1 sees K1, all its members, its codes, its assignment with both versions and every acknowledgment'),
  (2, 'marko', 'courses: K2 | members: k2.marko | codes: 1 | roles: - | settings: -'
               ' | assignments: z2 | versions: z2.1 | acks: -',
   'teacher of another course sees nothing of K1, its assignment included'),
  (3, 'ana', 'courses: K1 | members: k1.ana k1.vesna | codes: 0 | roles: - | settings: -'
             ' | assignments: z1 | versions: z1.1 z1.2 | acks: z1.1.ana z1.2.ana',
   'student sees the course, the teacher, the own membership, the assignment and the own acknowledgments, not Dora and no code'),
  (4, 'dora', 'courses: K1 | members: k1.dora k1.vesna | codes: 0 | roles: - | settings: -'
              ' | assignments: z1 | versions: z1.1 z1.2 | acks: z1.1.dora',
   'the other student likewise sees nothing of Ana, her acknowledgments included'),
  (5, 'boris', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(),
   'student of the same institution outside K1 sees nothing'),
  (6, 'nina', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(),
   'unconfirmed teacher role opens nothing, not even the own role row'),
  (7, 'iva', 'courses: - | members: - | codes: 0 | roles: iva.admin marko.teacher nina.teacher vesna.teacher | settings: Fakultet A (test)'
             || pg_temp.none(),
   'administrator sees roles and settings of the own institution, no course, member, assignment or acknowledgment'),
  (8, 'lea', 'courses: - | members: - | codes: 0 | roles: lea.admin petra.teacher | settings: Fakultet B (test)'
             || pg_temp.none(),
   'administrator of another institution sees nothing of fak-a'),
  (9, 'petra', 'courses: K3 | members: k3.petra k3.tomo | codes: 1 | roles: - | settings: -'
               ' | assignments: z3 | versions: z3.1 | acks: z3.1.tomo',
   'teacher at another institution sees only K3 and what belongs to it'),
  (10, 'tomo', 'courses: K3 | members: k3.petra k3.tomo | codes: 0 | roles: - | settings: -'
               ' | assignments: z3 | versions: z3.1 | acks: z3.1.tomo',
   'student at another institution sees only K3 and what belongs to it'),
  (11, 'anon', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(), 'no session sees nothing'),
  (12, 'expired', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(), 'expired session of Ana sees nothing'),
  (13, 'closed', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(), 'closed session of Ana sees nothing'),
  (14, 'unknown', 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(), 'token of no session sees nothing')
) AS v (n, actor, expected, note)
ORDER BY v.n;

-- The answer for a course one may not see is the answer for no course.
SELECT is(
  pg_temp.ask('boris', $$ SELECT count(*) FROM institution.course WHERE id = {k1} $$),
  pg_temp.ask('boris', $$ SELECT count(*) FROM institution.course WHERE id = {nobody} $$),
  'Boris: K1 by id reads the same as a course that does not exist'
);
SELECT is(
  pg_temp.ask('boris', $$ SELECT coalesce(institution.actor_course_role({k1}), 'null') $$),
  pg_temp.ask('boris', $$ SELECT coalesce(institution.actor_course_role({nobody}), 'null') $$),
  'Boris: actor_course_role is null for K1 and for a course that does not exist alike'
);
SELECT is(
  pg_temp.ask(v.actor, $$ SELECT concat_ws(' ', coalesce(institution.actor_course_role({k1}), 'null'),
                                 institution.actor_has_role('teacher')::text,
                                 institution.actor_has_role('admin')::text) $$),
  v.expected, v.actor || ': part in K1, teacher role, administrator role'
)
FROM (VALUES
  (1, 'vesna', 'teacher true false'), (2, 'ana', 'student false false'), (3, 'marko', 'null true false'),
  (4, 'iva', 'null false true'), (5, 'nina', 'null false false'), (6, 'lea', 'null false true'),
  (7, 'anon', 'null false false'), (8, 'expired', 'null false false'), (9, 'closed', 'null false false')
) AS v (n, actor, expected)
ORDER BY v.n;
-- The same for an assignment, its versions and its acknowledgments.
SELECT is(
  pg_temp.ask(v.actor, format($$ SELECT concat_ws(' ',
    (SELECT count(*) FROM institution.assignment WHERE id = %1$s),
    (SELECT count(*) FROM institution.assignment_version WHERE assignment_id = %1$s),
    (SELECT count(*) FROM institution.notice_acknowledgment WHERE assignment_id = %1$s),
    coalesce(institution.actor_assignment_role(%1$s), 'null'),
    institution.has_acknowledged_current(%1$s)::text) $$, v.assignment)),
  v.expected, format('%s: %s by id (assignment, versions, acknowledgments, part in it, current version acknowledged)', v.actor, v.assignment)
)
FROM (VALUES
  (1, 'vesna', '{z1}', '1 2 3 teacher false'), (2, 'ana', '{z1}', '1 2 2 student true'),
  (3, 'dora', '{z1}', '1 2 1 student false'), (4, 'boris', '{z1}', '0 0 0 null false'),
  (5, 'boris', '{nobody}', '0 0 0 null false'), (6, 'marko', '{z1}', '0 0 0 null false'),
  (7, 'iva', '{z1}', '0 0 0 null false'), (8, 'lea', '{z1}', '0 0 0 null false'),
  (9, 'tomo', '{z1}', '0 0 0 null false'), (10, 'ana', '{z2}', '0 0 0 null false'),
  (11, 'anon', '{z1}', '0 0 0 null false'), (12, 'expired', '{z1}', '0 0 0 null false'),
  (13, 'closed', '{z1}', '0 0 0 null false')
) AS v (n, actor, assignment, expected)
ORDER BY v.n;
SELECT is(
  pg_temp.ask('vesna', 'SELECT encode(code_hash, ''hex'') FROM institution.course_enrollment_code LIMIT 1'),
  '42501: permission denied for table course_enrollment_code',
  'Vesna: the hash of her own course''s code is not readable'
);

-- 4. Nobody raises the own role or writes a table directly (plan 10 and 13).
SELECT is(
  pg_temp.ask('ana', $$ UPDATE institution.course_member SET role = 'teacher' WHERE user_id = {ana} $$),
  '42501: permission denied for table course_member', 'Ana cannot make herself a teacher of K1'
);
SELECT is(
  pg_temp.ask('ana', $$ INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
                        VALUES ({fak_a}, {ana}, 'teacher', now()) $$),
  '42501: permission denied for table institution_role', 'Ana cannot give herself the teacher role'
);
SELECT is(
  pg_temp.ask('boris', $$ INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
                          VALUES ({k1}, {fak_a}, {boris}, 'student') $$),
  '42501: permission denied for table course_member', 'Boris cannot add himself to K1 without the code'
);
SELECT is(
  pg_temp.ask('vesna', $$ DELETE FROM institution.course_member WHERE user_id = {ana} $$),
  '42501: permission denied for table course_member', 'Vesna cannot delete a membership row; history stays'
);
SELECT is(
  pg_temp.ask(v.actor, v.statement), '42501: permission denied for table ' || v.tbl,
  v.actor || ' cannot ' || v.what
)
FROM (VALUES
  (1, 'dora', 'notice_acknowledgment', 'acknowledge by writing the row herself',
   $$ INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id) VALUES ({z1}, 2, {dora}) $$),
  (2, 'ana', 'notice_acknowledgment', 'take her acknowledgment back',
   $$ DELETE FROM institution.notice_acknowledgment WHERE student_id = {ana} $$),
  (3, 'vesna', 'notice_acknowledgment', 'acknowledge in the name of a student',
   $$ INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id) VALUES ({z1}, 2, {dora}) $$),
  (4, 'vesna', 'assignment_version', 'rewrite a version of her own assignment',
   $$ UPDATE institution.assignment_version SET title = 'Drugi naslov' WHERE assignment_id = {z1} $$),
  (5, 'vesna', 'assignment', 'move the pointer of her assignment back to the first version',
   $$ UPDATE institution.assignment SET current_version = 1 WHERE id = {z1} $$),
  (6, 'marko', 'assignment', 'put an assignment into a course of another teacher',
   $$ INSERT INTO institution.assignment (course_id, created_by) VALUES ({k1}, {marko}) $$)
) AS v (n, actor, tbl, what, statement)
ORDER BY v.n;

-- SRV-7E: the app's settings RPC reads the session institution and gives
-- each account only the settings it may see.
INSERT INTO settings.value (level, institution_id, key, value) VALUES
  ('institution', pg_temp.id('fak_a'), 'citation.style', '"apa"'),
  ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"demo-profile-a"'),
  ('institution', pg_temp.id('fak_a'), 'thresholds.paste_event_chars', '250'),
  ('institution', pg_temp.id('fak_b'), 'citation.style', '"chicago"');

SELECT is(pg_temp.ask(m.actor, $$
  SELECT string_agg(concat_ws(':', CASE WHEN editor_only THEN 'editor' ELSE 'full' END, key, value), ', ' ORDER BY key)
  FROM settings.read_institution_values()
$$), m.expected, format('SRV-7E: settings scope for %s', m.actor))
FROM (VALUES
  ('iva', 'full:citation.style:"apa", full:lekta.profile:"demo-profile-a", full:thresholds.paste_event_chars:250'),
  ('ana', 'editor:citation.style:"apa", editor:lekta.profile:"demo-profile-a"'),
  ('vesna', 'editor:citation.style:"apa", editor:lekta.profile:"demo-profile-a"'),
  ('lea', 'full:citation.style:"chicago"'),
  ('tomo', 'editor:citation.style:"chicago"'),
  ('nina', 'ZD403: not allowed'),
  ('boris', 'ZD403: not allowed'),
  ('closed', 'ZD401: not authenticated'),
  ('anon', 'ZD401: not authenticated')
) AS m(actor, expected);

SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND provolatile = 's'
                  AND proconfig = ARRAY['search_path=""']::text[]
           FROM pg_proc WHERE oid = 'settings.read_institution_values()'::regprocedure),
          'SRV-7E: settings RPC is a confined STABLE definer');

-- ARH-SRV-10: every live session reads messages.allow_from of its own institution, whatever the
-- role, and nothing without a session.
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(settings.read_institution_allow_from(), 'null') $$),
          m.expected, format('ARH-SRV-10: no stored allow_from, %s', m.actor))
FROM (VALUES ('iva', 'null'), ('ana', 'null'), ('closed', 'ZD401: not authenticated'),
             ('anon', 'ZD401: not authenticated')) AS m(actor, expected);
INSERT INTO settings.value (level, institution_id, key, value, bound) VALUES
  ('institution', pg_temp.id('fak_a'), 'messages.allow_from', '"institution"', '{"locked": true}');
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(settings.read_institution_allow_from(), 'null') $$),
          m.expected, format('ARH-SRV-10: allow_from stored by fak-a alone, %s', m.actor))
FROM (VALUES ('iva', 'institution'), ('ana', 'institution'), ('vesna', 'institution'),
             ('nina', 'institution'), ('boris', 'institution'), ('lea', 'null'), ('tomo', 'null'),
             ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'),
             ('unknown', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')) AS m(actor, expected);
-- A value that is not one of the three does not count, so it is not shown either.
UPDATE settings.value SET value = '"everyone"'
 WHERE level = 'institution' AND institution_id = pg_temp.id('fak_a') AND key = 'messages.allow_from';
SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(settings.read_institution_allow_from(), 'null') $$),
          'null', 'ARH-SRV-10: an unknown stored allow_from is not shown');
DELETE FROM settings.value
 WHERE level = 'institution' AND institution_id = pg_temp.id('fak_a') AND key = 'messages.allow_from';
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND provolatile = 's'
                  AND proconfig = ARRAY['search_path=""']::text[]
           FROM pg_proc WHERE oid = 'settings.read_institution_allow_from()'::regprocedure),
          'ARH-SRV-10: the allow_from reader is a confined STABLE definer');

-- ARH-E5: every live session reads the names of the keys its own institution locked, whatever
-- the role: no value, no key without a lock, nothing of another institution or of a personal row,
-- and nothing without a session.
INSERT INTO settings.value (level, institution_id, key, value, bound) VALUES
  ('institution', pg_temp.id('fak_a'), 'display.theme', '"system"', '{"locked": true}'),
  ('institution', pg_temp.id('fak_a'), 'thresholds.session_gap_minutes', '20', '{"min": 10}'),
  ('institution', pg_temp.id('fak_b'), 'sound.enabled', 'false', '{"locked": true}');
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(string_agg(k, ','), 'none') FROM settings.read_institution_locks() AS k $$),
          m.expected, format('ARH-E5: the locked keys of the own institution, %s', m.actor))
FROM (VALUES ('iva', 'display.theme'), ('ana', 'display.theme'), ('vesna', 'display.theme'),
             ('nina', 'display.theme'), ('boris', 'display.theme'),
             ('lea', 'sound.enabled'), ('tomo', 'sound.enabled'),
             ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'),
             ('unknown', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')) AS m(actor, expected);
DELETE FROM settings.value
 WHERE level = 'institution' AND key IN ('display.theme', 'thresholds.session_gap_minutes', 'sound.enabled');
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND provolatile = 's'
                  AND proconfig = ARRAY['search_path=""']::text[]
           FROM pg_proc WHERE oid = 'settings.read_institution_locks()'::regprocedure),
          'ARH-E5: the reader of the locks is a confined STABLE definer');

-- MAIN-FIX-ISTEK (Ductus#2063 c.7256306678): every live session reads the
-- idle limit network.session_idle_minutes, only that one value, and nothing
-- without a session. The stored row is the network_security one (no
-- institution, user or course); since ARH-S5 (O2) the session's own
-- institution row of the key comes first, and no other institution's.
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(settings.session_idle_minutes()::text, 'null') $$),
          m.expected, format('MAIN-FIX-ISTEK: no stored idle limit, %s', m.actor))
FROM (VALUES ('iva', 'null'), ('ana', 'null'), ('vesna', 'null'), ('nina', 'null'), ('boris', 'null'),
             ('lea', 'null'), ('tomo', 'null'), ('closed', 'ZD401: not authenticated'),
             ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
             ('anon', 'ZD401: not authenticated')) AS m(actor, expected);

INSERT INTO settings.value (level, institution_id, key, value) VALUES
  ('institution', pg_temp.id('fak_a'), 'network.session_idle_minutes', '45');
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(settings.session_idle_minutes()::text, 'null') $$),
          m.expected, format('ARH-S5: fak-a''s institution row alone, %s', m.actor))
FROM (VALUES ('iva', '45'), ('ana', '45'), ('boris', '45'), ('lea', 'null'), ('tomo', 'null')) AS m(actor, expected);
INSERT INTO settings.value (level, key, value, bound) VALUES
  ('network_security', 'network.session_idle_minutes', '60', '{"min": 15, "max": 120}');
SELECT is(pg_temp.ask(m.actor, $$ SELECT coalesce(settings.session_idle_minutes()::text, 'null') $$),
          m.expected, format('MAIN-FIX-ISTEK: stored idle limit 60, %s', m.actor))
FROM (VALUES ('iva', '45'), ('ana', '45'), ('vesna', '45'), ('nina', '45'), ('boris', '45'),
             ('lea', '60'), ('tomo', '60'), ('closed', 'ZD401: not authenticated'),
             ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
             ('anon', 'ZD401: not authenticated')) AS m(actor, expected);

-- ARH-S5: without fak-a's own row its sessions read the application-wide one.
DELETE FROM settings.value WHERE level = 'institution' AND key = 'network.session_idle_minutes';
SELECT is(pg_temp.ask('iva', $$ SELECT coalesce(settings.session_idle_minutes()::text, 'null') $$), '60',
          'ARH-S5: fak-a without its own row reads the application-wide limit');

-- A value that is not an integer is NULL (the server then applies 30).
CREATE TEMP TABLE idle_value_case (n int, value jsonb, expected text);
INSERT INTO idle_value_case VALUES
  (1, '60.0', '60'), (2, '"60"', 'null'), (3, '60.5', 'null'), (4, '1e20', 'null'),
  (5, 'true', 'null'), (6, 'null', 'null'), (7, NULL, 'null'), (8, '-1', '-1');
CREATE FUNCTION pg_temp.idle_minutes_for(p_value jsonb) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings.value SET value = p_value, bound = CASE WHEN p_value IS NULL THEN '{"locked": true}'::jsonb END
   WHERE level = 'network_security' AND key = 'network.session_idle_minutes';
  RETURN pg_temp.ask('ana', $q$ SELECT coalesce(settings.session_idle_minutes()::text, 'null') $q$);
END
$$;
SELECT is(pg_temp.idle_minutes_for(c.value), c.expected,
          format('MAIN-FIX-ISTEK: stored value %s gives %s', coalesce(c.value::text, 'none'), c.expected))
FROM idle_value_case c ORDER BY c.n;

SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND provolatile = 's'
                  AND proconfig = ARRAY['search_path=""']::text[] AND prorettype = 'integer'::regtype
                  AND NOT has_function_privilege('public', oid, 'EXECUTE')
           FROM pg_proc WHERE oid = 'settings.session_idle_minutes()'::regprocedure),
          'MAIN-FIX-ISTEK: the idle limit RPC is a confined STABLE definer returning one integer');
SELECT bag_eq($$ SELECT r.rolname::text FROM pg_roles r
  WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
    AND has_function_privilege(r.oid, 'settings.session_idle_minutes()', 'EXECUTE') $$,
  ARRAY['ductus_identity', 'ductus_app'], 'MAIN-FIX-ISTEK: only the app and the owner execute the idle limit RPC');
DELETE FROM settings.value WHERE key = 'network.session_idle_minutes';

-- ARH-S5g (Ductus#2077 c.7929043084): the server reads the seven request
-- limits without a session, so every actor, signed in or not, gets the same
-- global rows and nothing else: no other key, no other level, no row that
-- holds only a bound.
SELECT is(pg_temp.ask(m.actor, $$ SELECT count(*)::text FROM settings.rate_limits() $$), '0',
          format('ARH-S5g: no stored request limit, %s', m.actor))
FROM (VALUES ('iva'), ('anon')) AS m(actor);
INSERT INTO settings.value (level, institution_id, key, value, bound) VALUES
  ('network_security', NULL, 'network.rate_limit_login_per_ip', '20', '{"min": 1, "max": 100000}'),
  ('network_security', NULL, 'network.rate_limit_save_per_account', '60', NULL),
  ('network_security', NULL, 'network.rate_limit_default_per_ip', '"many"', NULL),
  ('network_security', NULL, 'network.rate_limit_enroll_per_ip', NULL, '{"locked": true}'),
  ('network_security', NULL, 'network.session_idle_minutes', '60', NULL),
  ('institution', pg_temp.id('fak_a'), 'network.rate_limit_enroll_per_account', '5', NULL);
SELECT is(pg_temp.ask(m.actor, $$
  SELECT string_agg(concat_ws('=', r.key, r.value), ', ' ORDER BY r.key) FROM settings.rate_limits() r $$),
  'network.rate_limit_default_per_ip="many", network.rate_limit_login_per_ip=20, network.rate_limit_save_per_account=60',
  format('ARH-S5g: only the stored global request limits, %s', m.actor))
FROM (VALUES ('iva'), ('ana'), ('vesna'), ('nina'), ('boris'), ('lea'), ('tomo'),
             ('closed'), ('expired'), ('unknown'), ('anon')) AS m(actor);
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND provolatile = 's'
                  AND proconfig = ARRAY['search_path=""']::text[] AND pronargs = 0
                  AND NOT has_function_privilege('public', oid, 'EXECUTE')
           FROM pg_proc WHERE oid = 'settings.rate_limits()'::regprocedure),
          'ARH-S5g: the request limits RPC is a confined STABLE definer without a parameter');
SELECT bag_eq($$ SELECT r.rolname::text FROM pg_roles r
  WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
    AND has_function_privilege(r.oid, 'settings.rate_limits()', 'EXECUTE') $$,
  ARRAY['ductus_identity', 'ductus_app'], 'ARH-S5g: only the app and the owner execute the request limits RPC');
DELETE FROM settings.value WHERE key LIKE 'network.%';

-- 5. Removal works at once: no cached decision (plan 19).
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana');
SELECT is(
  pg_temp.sees('ana'), 'courses: - | members: k1.ana(ended) | codes: 0 | roles: - | settings: -' || pg_temp.none(),
  'unenrolled student: K1, its teacher, its assignment and her acknowledgments are gone at once; only the own ended membership remains'
);
SELECT is(
  pg_temp.sees('vesna'), 'courses: K1 | members: k1.ana(ended) k1.dora k1.vesna | codes: 2 | roles: - | settings: -'
                         ' | assignments: z1 | versions: z1.1 z1.2 | acks: z1.1.ana z1.1.dora z1.2.ana',
  'the teacher still sees the ended membership and what that student acknowledged'
);
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('vesna');
SELECT is(
  pg_temp.sees('vesna'), 'courses: - | members: k1.vesna(ended) | codes: 0 | roles: - | settings: -' || pg_temp.none(),
  'removed teacher: course, members, codes, assignment, versions and acknowledgments are gone at once'
);
SELECT is(
  pg_temp.sees('dora'), 'courses: K1 | members: k1.dora | codes: 0 | roles: - | settings: -'
                        ' | assignments: z1 | versions: z1.1 z1.2 | acks: z1.1.dora',
  'a student no longer sees the removed teacher, and keeps the assignment'
);
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('marko');
SELECT is(
  pg_temp.sees('marko'), 'courses: - | members: k2.marko | codes: 0 | roles: - | settings: -' || pg_temp.none(),
  'teacher whose role the institution revoked: an open membership alone opens nothing, the assignment of K2 included'
);
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva');
SELECT is(
  pg_temp.sees('iva'), 'courses: - | members: - | codes: 0 | roles: - | settings: -' || pg_temp.none(),
  'administrator whose role was revoked sees nothing'
);

SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM settings.read_institution_values()'),
          'ZD403: not allowed', format('SRV-7E: settings denied immediately after revocation for %s', a.actor))
FROM unnest(ARRAY['ana', 'marko', 'iva']) AS a(actor);

-- 6. Grants by mistake (docs/TESTING.md 5). Every role gets the schema and
-- every privilege on every table; what still holds is RLS itself. Vesna is
-- made a teacher of K1 again so that her session has rows to aim at.
UPDATE institution.course_member SET member_to = NULL WHERE user_id = pg_temp.id('vesna');
GRANT USAGE ON SCHEMA institution
  TO ductus_app, ductus_worker, ductus_retention, ductus_auth, ductus_evidence, ductus_migrator, ductus_test_stranger;
GRANT ALL ON ALL TABLES IN SCHEMA institution
  TO ductus_app, ductus_worker, ductus_retention, ductus_auth, ductus_evidence, ductus_migrator, ductus_test_stranger;
-- A row trigger runs before RLS, and that of work_grant asks institution.role_in_force. A generic
-- plan checks the right to it at once, a plan for the values only when a row can match, so without
-- the right the answer would depend on the plan. With it, RLS alone refuses under either.
GRANT EXECUTE ON FUNCTION institution.role_in_force(institution.institution_role)
  TO ductus_app, ductus_worker, ductus_retention, ductus_auth, ductus_evidence, ductus_migrator, ductus_test_stranger;

SELECT is(
  pg_temp.probe(role, 'anon', tbl, op),
  CASE op WHEN 'INSERT' THEN 'refused by RLS' ELSE 'rows=0' END,
  format('mistaken grant, %s: %s on %s', role, op, tbl)
)
FROM cell ORDER BY role_n, tbl_n, op_n;
SELECT is(
  pg_temp.probe('ductus_app', 'boris', tbl, 'SELECT'), 'rows=0',
  format('mistaken grant, Boris: SELECT on %s still returns no row', tbl)
)
FROM cell WHERE role = 'ductus_app' AND op = 'SELECT' ORDER BY tbl_n;
SELECT is(
  pg_temp.probe('ductus_app', 'vesna', tbl, op),
  CASE op WHEN 'INSERT' THEN 'refused by RLS' ELSE 'rows=0' END,
  format('mistaken grant, Vesna as teacher of K1: %s on %s changes nothing', op, tbl)
)
FROM cell WHERE role = 'ductus_app' AND op <> 'SELECT' ORDER BY tbl_n, op_n;
REVOKE EXECUTE ON FUNCTION institution.role_in_force(institution.institution_role)
  FROM ductus_app, ductus_worker, ductus_retention, ductus_auth, ductus_evidence, ductus_migrator, ductus_test_stranger;
SELECT is(
  (SELECT concat_ws(' ', (SELECT count(*) FROM institution.institution_settings),
                         (SELECT count(*) FROM institution.institution_role),
                         (SELECT count(*) FROM institution.course),
                         (SELECT count(*) FROM institution.course_enrollment_code),
                         (SELECT count(*) FROM institution.course_member),
                         (SELECT count(*) FROM institution.assignment),
                         (SELECT count(*) FROM institution.assignment_version),
                         (SELECT count(*) FROM institution.notice_acknowledgment))),
  '2 6 3 4 6 3 4 4',
  'after every probe the fixture rows are all still there'
);

-- SRV-ED42-PRIJEDLOZI (20261220190000; behaviour in 260): a teacher's text
-- suggestions. Forced RLS with the owner's policy alone, no runtime grant on
-- the table; the three definer RPCs only for the web role, which decide the
-- relation (teacher creates, student owner decides, both list).
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'collaboration' AND p.tablename = 'suggestion') = ARRAY['suggestion_owner']
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'collaboration.suggestion: forced RLS, suggestion_owner ALL to ductus_identity, no runtime grant')
  FROM pg_class c WHERE c.oid = 'collaboration.suggestion'::regclass;
SELECT bag_eq($$ SELECT p.oid::regprocedure::text, r.rolname::text FROM pg_proc p CROSS JOIN pg_roles r
    WHERE p.oid IN ('collaboration.create_suggestion(text,jsonb,text,text)'::regprocedure,
                    'collaboration.list_suggestions(text)'::regprocedure,
                    'collaboration.decide_suggestion(uuid,text)'::regprocedure,
                    'collaboration.list_suggestions_v2(text)'::regprocedure,
                    'collaboration.reject_suggestion(uuid,text)'::regprocedure)
      AND p.prosecdef AND r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.oid <> p.proowner
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE') $$,
  $$ VALUES ('collaboration.create_suggestion(text,jsonb,text,text)', 'ductus_app'),
            ('collaboration.list_suggestions(text)', 'ductus_app'),
            ('collaboration.decide_suggestion(uuid,text)', 'ductus_app'),
            -- E27 (20261231010000; behaviour in 554): the reason of a rejection.
            ('collaboration.list_suggestions_v2(text)', 'ductus_app'),
            ('collaboration.reject_suggestion(uuid,text)', 'ductus_app') $$,
  'create, list, decide and reject of a suggestion: definer, executable only by the web role');

-- NAS-PROTO-PODRIJETLO-SRV (20261223230000; behaviour in 346): the application
-- of an accepted suggestion bound to its revision. Forced RLS with the owner's
-- policy alone, no runtime grant on the table; the three definer RPCs only for
-- the web role, the evidence helper only for the identity role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'collaboration' AND p.tablename = 'suggestion_application') = ARRAY['suggestion_application_owner']
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'collaboration.suggestion_application: forced RLS, suggestion_application_owner ALL to ductus_identity, no runtime grant')
  FROM pg_class c WHERE c.oid = 'collaboration.suggestion_application'::regclass;
SELECT bag_eq($$ SELECT p.oid::regprocedure::text, r.rolname::text FROM pg_proc p CROSS JOIN pg_roles r
    WHERE p.oid IN ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)'::regprocedure,
                    'collaboration.bind_suggestion_application(text,bigint)'::regprocedure,
                    'collaboration.suggestion_origin_ranges(text,bigint)'::regprocedure,
                    'app.suggestion_revision_hashes(text,bigint)'::regprocedure,
                    'app.suggestion_revision_signed(text,bigint)'::regprocedure)
      AND p.prosecdef AND r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.oid <> p.proowner
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE') $$,
  $$ VALUES ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)', 'ductus_app'),
            ('collaboration.bind_suggestion_application(text,bigint)', 'ductus_app'),
            ('collaboration.suggestion_origin_ranges(text,bigint)', 'ductus_app'),
            ('app.suggestion_revision_hashes(text,bigint)', 'ductus_identity'),
            ('app.suggestion_revision_signed(text,bigint)', 'ductus_identity') $$,
  'record/bind_suggestion_application and suggestion_origin_ranges: definer, web role only; the evidence helpers: identity role only');
SELECT is_empty($$ SELECT r.rolname FROM pg_roles r
    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
      AND r.rolname NOT IN ('ductus_identity', 'ductus_evidence')
      AND has_function_privilege(r.oid, 'app.suggestion_revision_signed(text,bigint)', 'EXECUTE')
    UNION ALL SELECT 'public' WHERE has_function_privilege('public', 'app.suggestion_revision_signed(text,bigint)', 'EXECUTE') $$,
  'signed suggestion eligibility adds no app, worker or PUBLIC execution right');

-- 7. F4S-PRISTUP: the state of the fixture again, for sections 7 to 9.
-- Section 5 ended Ana's membership and revoked the roles of Marko and Iva,
-- and section 6 gave every role every privilege on the tables; the definer
-- RPCs below do not read through those grants. Ana gets one invented work
-- on Z1, started now, as the evidence role writes it.
UPDATE institution.course_member SET member_to = NULL
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
UPDATE institution.institution_role SET revoked_at = NULL WHERE user_id IN (pg_temp.id('marko'), pg_temp.id('iva'));
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-doc-ana-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-ana-z1', pg_temp.id('fak_a'), 'project-doc-ana-z1', pg_temp.id('ana'),
        encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-ana-z1', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'));
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
VALUES ('doc-ana-z1', pg_temp.id('fak_a'), 0, 'Prvi odlomak.', encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'), now());
RESET ROLE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey IMMEDIATE;

-- 7a. The historical boundary of a course teacher (20261113090000) on the
-- writes and reads of one student's work (20261221010000). Marko becomes a
-- teacher of K1 an hour after Ana started her work, written straight into
-- the table as in 129 (no RPC writes a later membership). Dora has no work,
-- so nothing of hers is earlier. Vesna, the creator of K1, keeps every cell.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() + interval '1 hour');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.can('read', 'doc-ana-z1')::text $$), 'false',
  'F4S-PRISTUP: Marko, a later teacher of K1, does not read Ana''s earlier work');
SELECT is(
  coalesce(pg_temp.ask_as('ductus_evidence', c.actor, format(
    'SELECT coalesce(relation, ''none'') FROM app.work_return_context({z1}, {%s})', c.student)), 'no row'),
  c.result, format('F4S-PRISTUP: the return bridge gives %s on the work of %s: %s', c.actor, c.student, c.result))
FROM (VALUES ('vesna', 'ana', 'teacher'), ('marko', 'ana', 'none'), ('marko', 'dora', 'teacher'),
             ('ana', 'ana', 'owner'), ('dora', 'ana', 'none'), ('petra', 'ana', 'no row')) AS c (actor, student, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT ''ok'' FROM institution.grant_late_submission_exception({z1}, {%s}, now() + interval ''600 days'', ''technical'')',
    c.student)), 1, 5), c.outcome,
  format('F4S-PRISTUP: %s grants %s a late-submission exception on Z1: %s', c.actor, c.student, c.outcome))
FROM (VALUES (1, 'marko', 'ana', 'ZD403'), (2, 'marko', 'dora', 'ok'), (3, 'vesna', 'ana', 'ok')) AS c (n, actor, student, outcome)
ORDER BY c.n;
SELECT is(
  pg_temp.ask(c.actor, $$ SELECT string_agg(p.name, ',' ORDER BY p.name) FROM institution.late_submission_exceptions({z1}) e
                          JOIN person p ON p.id = e.student_id $$),
  c.result, format('F4S-PRISTUP: %s lists the late-submission exceptions of Z1 for: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ana,ana,dora'), ('marko', 'dora')) AS c (actor, result);
SELECT is(
  substr(pg_temp.ask(c.actor, format(
    'SELECT ''ok'' FROM institution.extend_assignment_deadline({z1}, %s, now() + interval %L, %L)',
    c.student, c.days || ' days', c.reason)), 1, 5), c.outcome,
  format('F4S-PRISTUP: %s extends the deadline of Z1 for %s: %s', c.actor, c.student, c.outcome))
FROM (VALUES (1, 'marko', '{ana}', 700, 'justified', 'ZD403'), (2, 'marko', '{dora}', 700, 'justified', 'ok'),
             (3, 'marko', 'NULL', 800, 'all', 'ok'), (4, 'vesna', '{ana}', 900, 'justified', 'ok'))
  AS c (n, actor, student, days, reason, outcome)
ORDER BY c.n;
SELECT is(
  pg_temp.ask(c.actor, $$ SELECT string_agg(coalesce(p.name, 'all'), ',' ORDER BY coalesce(p.name, 'all'))
                          FROM institution.deadline_extensions({z1}) e LEFT JOIN person p ON p.id = e.student_id $$),
  c.result, format('F4S-PRISTUP: %s lists the deadline extensions of Z1 for: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'all,ana,ana,dora'), ('marko', 'all,dora')) AS c (actor, result);
-- Marko's membership ends; the cells of section 8 are those of the fixture.
UPDATE institution.course_member SET member_to = now() + interval '1 hour'
 WHERE user_id = pg_temp.id('marko') AND course_id = pg_temp.id('k1') AND member_to IS NULL;

-- FUN-ASISTENT-POVRATNA-SRV: an invented practice assignment of K1 for the
-- switch's cell below; its feedback stays off, so nothing else sees it change.
INSERT INTO ref VALUES ('vjezba_k1', '00000000-0000-4000-8000-000000030f01');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
SELECT pg_temp.id('vjezba_k1'), c.id, c.institution_id, 1, pg_temp.id('vesna'), true
  FROM institution.course c WHERE c.id = pg_temp.id('k1');
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('vjezba_k1'), 1, 'Izmišljena vježba', 'Upute za izmišljenu vježbu.', 'essay', now(),
          now() + interval '30 days', 'partially_allowed', '{}', 'basic', true, pg_temp.id('vesna'));

-- 8. F4S-PRISTUP: one cell per actor for each RPC of the application that
-- had no row in this matrix or in 103 (SK-12 and twelve later ones). The
-- relation decides; the rest of each RPC is in its own file (named on the
-- row). '-' is a call that returned no value.
SELECT is(coalesce(substr(pg_temp.ask(a.actor, q.sql), 1, 40), '-'),
  CASE WHEN a.actor = 'anon' AND q.n NOT IN (6, 11) THEN 'ZD401: not authenticated'
       WHEN a.actor = ANY (q.allowed) THEN q.ok
       ELSE q.refused END,
  format('F4S-PRISTUP: %s, %s', q.fn, a.actor))
FROM (VALUES
  -- 247-assignment-follow-up.sql: the teacher of Z1 reads one row per student; nobody else reads a row.
  (1, 'app.assignment_follow_up', $$ SELECT count(*)::text FROM app.assignment_follow_up({z1}) $$,
      ARRAY['vesna'], '2', '0'),
  -- 168-student-working-criteria-access.sql: only the student owner of the work.
  (2, 'collaboration.student_working_criteria', $$ SELECT count(*)::text FROM collaboration.student_working_criteria('doc-ana-z1') $$,
      ARRAY['ana'], '0', 'ZD403: forbidden'),
  -- 261-teacher-declaration-conversation.sql: before a submission nobody reads a conversation.
  (3, 'app.teacher_declaration_conversation', $$ SELECT count(*)::text FROM app.teacher_declaration_conversation({z1}, {ana}, gen_random_uuid()) $$,
      ARRAY[]::text[], '', 'ZD403: forbidden'),
  -- 291-teacher-declaration-unbound-transfers.sql: only the teacher of the work (no declaration yet).
  (4, 'app.teacher_declaration_unbound', $$ SELECT app.teacher_declaration_unbound({z1}, {ana})::text $$,
      ARRAY['vesna'], '-', 'ZD403: forbidden'),
  -- 261-work-plan.sql: the plan is the student owner's; the teacher does not read it.
  (5, 'collaboration.get_work_plan', $$ SELECT count(*)::text FROM collaboration.get_work_plan('doc-ana-z1') $$,
      ARRAY['ana'], '0', 'ZD403: forbidden'),
  -- 20261223260000: the old unconditional write is closed; EXECUTE is revoked from the web role and PUBLIC, so
  -- no actor (anon included, the privilege is checked before the function runs) reaches it. The cell is cut
  -- at 40 characters, so the name of the function ends at "pu".
  (6, 'collaboration.put_work_plan', $$ SELECT count(*)::text FROM collaboration.put_work_plan('doc-ana-z1',
        'Kako se izmišljeni primjer mijenja?', '[]'::jsonb, '[]'::jsonb) $$,
      ARRAY[]::text[], '', '42501: permission denied for function pu'),
  -- 262-list-imports.sql: the student owner and the teacher of the work.
  (7, 'collaboration.list_imports', $$ SELECT count(*)::text FROM collaboration.list_imports('doc-ana-z1') $$,
      ARRAY['ana', 'vesna'], '0', 'ZD403: forbidden'),
  -- 163-consultation-record-access.sql: only the teacher passes the relation and stops at the input
  -- (revision 1 does not exist); everybody else is refused before it.
  (8, 'collaboration.create_consultation_record_v2', $$ SELECT 'ok' FROM collaboration.create_consultation_record_v2('doc-ana-z1',
        current_date, 1, 'Plan poglavlja', 'Poslati nacrt.', NULL) $$,
      ARRAY['vesna'], 'ZD422: invalid input', 'ZD403: forbidden'),
  (9, 'collaboration.list_consultation_records', $$ SELECT count(*)::text FROM collaboration.list_consultation_records('doc-ana-z1') $$,
      ARRAY['ana', 'vesna'], '0', 'ZD403: forbidden'),
  -- 261-comment-kind.sql: only the teacher writes a draft.
  (10, 'collaboration.create_comment_draft_v2', $$ SELECT 'ok' FROM collaboration.create_comment_draft_v2('doc-ana-z1',
         'Opći komentar o radu.', NULL, 'q') $$,
       ARRAY['vesna'], 'ok', 'ZD403: forbidden'),
  -- 155-public-receipt-verification.sql: public, the answer does not depend on who asks.
  (11, 'app.public_receipt_verification_by_code', $$ SELECT string_agg(outcome, ',') FROM app.public_receipt_verification_by_code('ABCD-EFGH-JKLM') $$,
       ARRAY[]::text[], '', 'no_match'),
  -- 281-student-mentorship-decline-reason.sql: only the student who asked (Vesna declined without a reason).
  (12, 'app.student_mentorship_decline_reason', $$ SELECT coalesce(app.student_mentorship_decline_reason({rq}), 'null') $$,
       ARRAY['ana'], 'null', 'ZD403: forbidden'),
  -- 262-submission-reconstruction.sql: only the own submission, and there is none: the same not_found for all.
  (13, 'app.my_submission_reconstruction', $$ SELECT string_agg(outcome, ',') FROM app.my_submission_reconstruction({z1}) $$,
       ARRAY[]::text[], '', 'not_found'),
  -- 301-assignment-milestones.sql: only the teacher of the course of Z1; everybody else as for no assignment.
  (14, 'app.read_assignment_milestones', $$ SELECT count(*)::text FROM app.read_assignment_milestones({z1}) $$,
       ARRAY['vesna'], '0', 'ZD404: not found'),
  (15, 'app.replace_assignment_milestones', $$ SELECT count(*)::text FROM app.replace_assignment_milestones({z1}, '[]'::jsonb) $$,
       ARRAY['vesna'], '0', 'ZD404: not found'),
  -- 303-assistant-practice-feedback.sql: only the teacher of the course reads and sets the switch (set to
  -- the value in force on the invented practice assignment, so nothing changes); the students of Z1, not a
  -- practice assignment, read the feedback as not available.
  (16, 'app.assignment_practice_feedback_read', $$ SELECT is_practice || '/' || enabled FROM app.assignment_practice_feedback_read({z1}) $$,
       ARRAY['vesna'], 'false/false', 'ZD403: forbidden'),
  (17, 'app.assignment_practice_feedback_switch', $$ SELECT enabled::text FROM app.assignment_practice_feedback_switch({vjezba_k1}, false) $$,
       ARRAY['vesna'], 'false', 'ZD403: forbidden'),
  (18, 'app.my_practice_feedback_available', $$ SELECT outcome || '/' || coalesce(available::text, '-') FROM app.my_practice_feedback_available({z1}) $$,
       ARRAY['ana', 'dora'], 'found/false', 'not_found/-'),
  -- 261-work-plan.sql (SRV-PLAN-VERZIJA): the conditional write of the plan, the student owner alone, at
  -- the version she reads; the reading is refused to everybody else first, as the write is.
  (19, 'collaboration.put_work_plan_v', $$ SELECT question FROM collaboration.put_work_plan_v('doc-ana-z1',
         'Kako se izmišljeni primjer mijenja?', '[]'::jsonb, '[]'::jsonb,
         (SELECT coalesce(max(state_version), 0) FROM collaboration.get_work_plan('doc-ana-z1'))) $$,
       ARRAY['ana'], 'Kako se izmišljeni primjer mijenja?', 'ZD403: forbidden'),
  -- 305-isvu-sync-status.sql: only the own session; with no ISVU import every signed-in caller reads
  -- no sync and is not unrecognised.
  (20, 'app.my_isvu_sync', $$ SELECT coalesce(synced_at::text, '-') || '/' || unrecognized FROM app.my_isvu_sync() $$,
       ARRAY[]::text[], '', '-/false'),
  -- V11: only the student owner can read the submitted round. Ana has no submission yet.
  (21, 'app.my_submitted_round', $$ SELECT coalesce(from_revision::text, '-') || '/' || coalesce(to_revision::text, '-')
                                    FROM app.my_submitted_round('doc-ana-z1') $$,
       ARRAY['ana'], '-/-', 'ZD403: forbidden'),
  -- 262-work-plan-dues.sql (SRV-ED-ROKOVI): the plan with the student's own chapter deadlines, read and
  -- written by the student owner alone; the teacher and the mentor read the same refusal as anyone.
  (22, 'collaboration.get_work_plan_state', $$ SELECT count(*)::text FROM collaboration.get_work_plan_state('doc-ana-z1') $$,
       ARRAY['ana'], '1', 'ZD403: forbidden'),
  (23, 'collaboration.put_work_plan_dues_v', $$ SELECT dues->0->>'dueOn' FROM collaboration.put_work_plan_dues_v('doc-ana-z1',
         'Kako se izmišljeni primjer mijenja?', '[]'::jsonb, '[]'::jsonb,
         '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-01-15"}]'::jsonb,
         (SELECT coalesce(max(state_version), 0) FROM collaboration.get_work_plan_state('doc-ana-z1'))) $$,
       ARRAY['ana'], '2027-01-15', 'ZD403: forbidden'),
  -- 328-status-export.sql (NF-N-IZVOZ-SRV): only the teacher of the course exports, one row per student;
  -- the cell names every refusal 'refused' (forbidden in fak-a, not_found in fak-b; 328 tells them apart).
  (24, 'app.assignment_status_export', $$ SELECT CASE WHEN bool_and(outcome = 'ok') THEN count(student_id)::text
                                                     ELSE string_agg(DISTINCT 'refused', ',') END
                                          FROM app.assignment_status_export({z1}, 'csv') $$,
       ARRAY['vesna'], '2', 'refused'),
  (25, 'app.course_status_export', $$ SELECT CASE WHEN bool_and(outcome = 'ok') THEN count(student_id)::text
                                                 ELSE string_agg(DISTINCT 'refused', ',') END
                                      FROM app.course_status_export({k1}, 'xlsx') $$,
       ARRAY['vesna'], '2', 'refused')
) AS q (n, fn, sql, allowed, ok, refused)
CROSS JOIN (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
                   (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY q.n, a.k;

-- 8b. SRV-ED-ZAPISNIK-POTVRDA (20261221450000, D17): the answer to a
-- consultation record. An invented record of Vesna on Ana's work, written
-- directly, so that the student owner can answer it (she comes first, and the
-- call is counted only when it returns); the rest is in 163.
INSERT INTO ref VALUES ('zapisnik_ana', '00000000-0000-4000-8000-000000030f02');
INSERT INTO collaboration.consultation_record
  (id, institution_id, document_id, assignment_id, owner_id, held_on, revision, topic, agreement, created_by)
VALUES (pg_temp.id('zapisnik_ana'), pg_temp.id('fak_a'), 'doc-ana-z1', pg_temp.id('z1'), pg_temp.id('ana'),
        current_date, 1, 'Izmišljena tema', 'Izmišljeni dogovor.', pg_temp.id('vesna'));
SELECT is(coalesce(substr(pg_temp.ask(a.actor, q.sql), 1, 40), '-'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated'
       WHEN a.actor = ANY (q.allowed) THEN q.ok
       ELSE q.refused END,
  format('F4S-PRISTUP: %s, %s', q.fn, a.actor))
FROM (VALUES
  -- 163-consultation-record-access.sql: the teacher of the work and the student owner read the answers.
  (1, 'collaboration.list_consultation_confirmations', $$ SELECT count(*)::text FROM collaboration.list_consultation_confirmations('doc-ana-z1') $$,
      ARRAY['ana', 'vesna'], '0', 'ZD403: forbidden'),
  -- Only the student owner answers; everybody else, the teacher included, reads a missing record.
  (2, 'collaboration.answer_consultation_record', $$ SELECT 'ok' FROM collaboration.answer_consultation_record('doc-ana-z1',
        {zapisnik_ana}, 'confirmed', NULL) $$,
      ARRAY['ana'], 'ok', 'ZD403: forbidden')
) AS q (n, fn, sql, allowed, ok, refused)
CROSS JOIN (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
                   (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY q.n, a.k;

-- 8b. 315-me-pins.sql (SRV-ME-PINS): the pinned places are each person's own.
-- Every signed-in person reads and writes only their own list, so each reads
-- an empty one first and then keeps one place; without a session ZD401. The
-- read runs as its own statement before the write.
SELECT is(pg_temp.ask(a.actor, 'SELECT identity.my_pins()::text'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '[]' END,
  format('F4S-PRISTUP: identity.my_pins, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT identity.set_my_pins('[{"href": "/kolegiji", "label": "Kolegiji"}]')::text $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '[{"href": "/kolegiji", "label": "Kolegiji"}]' END,
  format('F4S-PRISTUP: identity.set_my_pins, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8b2. 334-user-presence.sql (SRV-STANJE): the presence is each person's own.
-- Every signed-in person reads and sets only their own, so each reads none
-- first and then keeps one state; without a session ZD401.
SELECT is(pg_temp.ask(a.actor, 'SELECT coalesce(identity.my_presence(), ''none'')'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE 'none' END,
  format('F4S-PRISTUP: identity.my_presence, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT identity.set_my_presence('busy') $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE 'busy' END,
  format('F4S-PRISTUP: identity.set_my_presence, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 551-user-appearance.sql: a backup is owned by the account in every role.
SELECT is(pg_temp.ask(a.actor, 'SELECT revision FROM identity.my_appearance()'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '0' END,
  format('F4S-PRISTUP: identity.my_appearance, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT revision FROM identity.set_my_appearance(0, '{"version":1}') $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '1' END,
  format('F4S-PRISTUP: identity.set_my_appearance, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8b2a. 410-user-away.sql (POST-SRV-ODSUTNOST): the away period is each person's own. Every
-- signed-in person reads none first and then keeps a period that starts tomorrow (so no note is
-- shown by the cells after this); without a session ZD401.
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM identity.my_away()'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '0' END,
  format('F4S-PRISTUP: identity.my_away, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT active::text FROM identity.set_my_away(now() + interval '1 day',
                                    now() + interval '2 days', 'Izmišljeno: odsutnost.') $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE 'false' END,
  format('F4S-PRISTUP: identity.set_my_away, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8b3. 335-profile-photo.sql (SRV-SLIKA): the profile photo is each person's
-- own, in every role. Every signed-in person has none at first, sets one,
-- reads its bytes under its own hash and removes it; without a session ZD401.
-- Each call runs as its own statement, in this order.
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM identity.my_profile_photo()'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '0' END,
  format('F4S-PRISTUP: identity.my_profile_photo, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT media_type FROM identity.set_my_profile_photo(
    decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex'), 'image/png', 1, 1) $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE 'image/png' END,
  format('F4S-PRISTUP: identity.set_my_profile_photo, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, $$ SELECT count(*)::text FROM identity.my_profile_photo_bytes(
    encode(sha256(decode('89504e470d0a1a0a0000000d494844520000000100000001080600', 'hex')), 'hex')) $$),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE '1' END,
  format('F4S-PRISTUP: identity.my_profile_photo_bytes, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask(a.actor, 'SELECT identity.delete_my_profile_photo()::text'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' ELSE 'true' END,
  format('F4S-PRISTUP: identity.delete_my_profile_photo, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8c. 312-comment-confirmation.sql: Vesna's resolved must thread on Ana's
-- work. Only the teacher of the work passes the relation; the student owner
-- is refused, anybody else reads the thread as missing. Vesna sends it back
-- (it opens), resolves it again and confirms it; the details are in 312.
INSERT INTO ref SELECT 'potvrda', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-ana-z1', 'Izmišljeni obavezni komentar.', NULL, 'must') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-ana-z1') $$), '2',
  'F4S-PRISTUP: Vesna publishes a must comment on Ana''s work (with the draft of row 10)');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.resolve_thread({potvrda}::uuid)::text $$), NULL,
  'F4S-PRISTUP: and resolves it');
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT collaboration.send_back_comment_thread({potvrda}::uuid, NULL)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN ''
    WHEN 'ana' THEN 'ZD403: forbidden' ELSE 'ZD404: not found' END,
  format('F4S-PRISTUP: collaboration.send_back_comment_thread, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.resolve_thread({potvrda}::uuid)::text $$), NULL,
  'F4S-PRISTUP: Vesna resolves the thread again');
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT collaboration.confirm_comment_thread({potvrda}::uuid)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN ''
    WHEN 'ana' THEN 'ZD403: forbidden' ELSE 'ZD404: not found' END,
  format('F4S-PRISTUP: collaboration.confirm_comment_thread, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8c1. 572-student-resolves-comment.sql: the same thread, opened again. Only
-- the student owner takes the student's way; the teacher gets no row and no
-- resolution there, anybody else is refused; the details are in 572.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.reopen_thread({potvrda}::uuid)::text $$), NULL,
  'F4S-PRISTUP: Vesna reopens the thread');
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT document_id FROM collaboration.own_thread_to_resolve({potvrda}::uuid) $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN '-'
    WHEN 'ana' THEN 'doc-ana-z1' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.own_thread_to_resolve, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT collaboration.resolve_own_thread({potvrda}::uuid, true)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'ana' THEN '' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.resolve_own_thread, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8d. 313-comment-places.sql (SRV-ED-KOM-VISE-MJESTA, 20261221520000): the
-- further places of a thread. Forced RLS with the owner's policy alone and no
-- runtime grant on the table; only the teacher of the work adds a place
-- through the definer RPC, the student owner is refused, anybody else reads
-- the thread as missing. The details are in 313.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'collaboration' AND p.tablename = 'comment_thread_place') = ARRAY['comment_thread_place_owner']
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'collaboration.comment_thread_place: forced RLS, comment_thread_place_owner ALL to ductus_identity, no runtime grant')
  FROM pg_class c WHERE c.oid = 'collaboration.comment_thread_place'::regclass;
INSERT INTO ref SELECT 'mjesta', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-ana-z1', 'Izmišljeni komentar na više mjesta.',
       '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'::jsonb, 'sugg') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-ana-z1') $$), '1',
  'F4S-PRISTUP: Vesna publishes a comment with a place on Ana''s work');
SELECT is(coalesce(substr(pg_temp.ask(a.actor, format($q$ SELECT collaboration.add_comment_thread_place('doc-ana-z1', {mjesta}::uuid,
    '{"nodeId":"aaaaaaaa-0000-4000-8000-0000000000%s","quote":"drugo","prefix":"","suffix":"","startHint":0,"endHint":5}'::jsonb)::text $q$,
    lpad(a.k::text, 2, '0'))), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN ''
    WHEN 'ana' THEN 'ZD403: forbidden' ELSE 'ZD404: not found' END,
  format('F4S-PRISTUP: collaboration.add_comment_thread_place, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8d2. 591-comment-state-history.sql (PL-3R02, 20270102080000): when a thread
-- was resolved and opened again. Forced RLS with the owner's policy alone and
-- no runtime grant; only a trigger writes it. The read is in 591 and in 502.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'collaboration' AND p.tablename = 'comment_thread_state_change') = ARRAY['comment_thread_state_change_owner']
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
      AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'collaboration.comment_thread_state_change: forced RLS, comment_thread_state_change_owner ALL to ductus_identity, no runtime grant')
  FROM pg_class c WHERE c.oid = 'collaboration.comment_thread_state_change'::regclass;
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT (count(*) > 0)::text FROM app.read_replay_comment_states('doc-ana-z1') $$), 1, 40), '-'),
  CASE WHEN a.actor = 'anon' THEN 'ZD401: not authenticated' WHEN a.actor IN ('ana', 'vesna') THEN 'true' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: app.read_replay_comment_states, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8e. 321-comment-suggestion.sql (ED-D-PRIJEDLOG-SRV, 20261221710000): a
-- comment with a suggestion and the list with it. Anybody without a relation
-- to the work is refused by the comment (ZD403); the student owner passes the
-- comment and is refused by the suggestion (ZD403), and nothing stays. Ana's
-- work here has only revision 0, which no comment names, so Vesna stops at
-- the revision (ZD422); her suggestion is written, linked and listed in 321.
-- The list is the comments' own: the two sides of the work read it.
SELECT is(coalesce(substr(pg_temp.ask(a.actor, $$ SELECT collaboration.create_suggestion_comment('doc-ana-z1',
    'Izmišljeni komentar s prijedlogom.',
    '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"Prvi","prefix":"","suffix":"","startHint":0,"endHint":4}'::jsonb,
    NULL, 'Drugi', repeat('0', 64))::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.create_suggestion_comment, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_comments_v2('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_comments_v2, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- A kind on a published thread is restricted to the work's teacher.
-- This fixture has no revision 1. The teacher reaches the revision check.
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT collaboration.create_typed_comment('doc-ana-z1', 'Izmišljeni komentar.', NULL, 1, 'q', NULL, NULL)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.create_typed_comment, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT collaboration.guard_shown_comment('doc-ana-z1', 1, false, repeat('a',64))::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD409: conflict'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.guard_shown_comment, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- A comment on the title or on a whole node (ED-OGL-18-MJESTO-SRV, 20261227280000)
-- and the list with it: the teacher alone writes, and stops here at the
-- revision; the two sides of the work read. The details are in 431.
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT collaboration.create_placed_comment('doc-ana-z1', 'Izmišljeni komentar.',
         '{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"Prvi"}'::jsonb, 1, 'q')::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.create_placed_comment, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_comments_v3('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_comments_v3, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- A criterion on a comment thread and the two lists with it (OC-22,
-- 20270102030000): the teacher of the work alone links; the two sides of the
-- work read the comments, the teacher alone their drafts. The details are in 574.
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT collaboration.set_comment_thread_criterion('doc-ana-z1', {mjesta}::uuid, NULL, NULL)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN ''
    WHEN 'ana' THEN 'ZD403: forbidden' ELSE 'ZD404: not found' END,
  format('F4S-PRISTUP: collaboration.set_comment_thread_criterion, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_comments_v4('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_comments_v4, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_comment_drafts_v2('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_comment_drafts_v2, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- 8f. 356-teacher-editor-server-state.sql (SRV-ED-1, 20261223420000): the
-- comment template use count, the revision plans and the agreed task details.
-- The cells here are the refusals and the reads; the writes that succeed
-- (a plan, a step, a task with kind and deadline) are in 356. The template
-- functions answer the author alone and read a template of nobody as missing;
-- the plan and detail reads answer the two sides of the work and no one else;
-- a plan only the teacher of the work confirms, so the invalid revision stops
-- Vesna at ZD422 and every other actor at ZD403.
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT uses::text FROM collaboration.record_comment_template_use('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.record_comment_template_use, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_comment_template_usage()) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' ELSE 'ok' END,
  format('F4S-PRISTUP: collaboration.list_comment_template_usage, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_revision_plans('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_revision_plans, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_revision_plans_v2('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_revision_plans_v2, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT count(*)::text FROM collaboration.create_revision_plan('doc-ana-z1', 99, '[{"text": "Izmišljena stavka."}]'::jsonb) $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.create_revision_plan, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT step_seq::text FROM collaboration.add_revision_plan_step('doc-ana-z1',
         'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef', 'note', 'revised', NULL) $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    WHEN 'ana' THEN 'ZD422: invalid input' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.add_revision_plan_step, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT step_seq::text FROM collaboration.add_revision_plan_step_with_key('doc-ana-z1', '00000000-0000-4000-8000-000000049200',
         'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef', 'note', 'revised', NULL) $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD422: invalid input'
    WHEN 'ana' THEN 'ZD422: invalid input' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.add_revision_plan_step_with_key, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT published_body FROM collaboration.publish_work_conclusion_for_submission_with_key('doc-ana-z1',
         '00000000-0000-4000-8000-000000049000', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')  $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD409: conflict'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.publish_work_conclusion_for_submission_with_key, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT id::text FROM collaboration.publish_assessment_expecting('doc-ana-z1', true,
         'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', false, NULL, 0, '[]', 'Izmišljeno.')  $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD409: conflict'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.publish_assessment_expecting, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT id::text FROM collaboration.publish_assessment_with_key('doc-ana-z1',
         '00000000-0000-4000-8000-000000049001', true, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', false, NULL, 0, '[]', 'Izmišljeno.')  $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD409: conflict'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.publish_assessment_with_key, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT id::text FROM collaboration.publish_assessment_explained('doc-ana-z1',
         '00000000-0000-4000-8000-000000049001', true, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', false, NULL, 0, '[]', NULL,
         '[{"criterionId": "topic", "explanation": "Izmišljeno.", "notApplicable": true}]', false)  $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ZD409: conflict'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.publish_assessment_explained, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT collaboration.add_consultation_task_v2('doc-ana-z1', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
         'Izmišljeni zadatak.', 'agreement', NULL)::text $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.add_consultation_task_v2, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;
SELECT is(coalesce(substr(pg_temp.ask(a.actor,
    $$ SELECT 'ok' FROM (SELECT count(*) FROM collaboration.list_consultation_task_details('doc-ana-z1')) AS n $$), 1, 40), '-'),
  CASE a.actor WHEN 'anon' THEN 'ZD401: not authenticated' WHEN 'vesna' THEN 'ok' WHEN 'ana' THEN 'ok'
    ELSE 'ZD403: forbidden' END,
  format('F4S-PRISTUP: collaboration.list_consultation_task_details, %s', a.actor))
FROM (VALUES (1, 'ana'), (2, 'dora'), (3, 'boris'), (4, 'vesna'), (5, 'marko'), (6, 'iva'), (7, 'nina'),
             (8, 'petra'), (9, 'tomo'), (10, 'lea'), (11, 'anon')) AS a (k, actor)
ORDER BY a.k;

-- SRV-MENTOR-PRAVO: app.actor_mentorship_eligible answers only the caller's
-- own boolean. Ana gets a study row of the last undergraduate year; nobody
-- else of the fixture has one, so every other account reads false, and a
-- request without a live session ZD401 (346-student-study-status.sql).
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'isvu', 'undergraduate', 3, 3);
SELECT is(pg_temp.ask(a.actor, 'SELECT app.actor_mentorship_eligible()::text'), a.result,
  format('SRV-MENTOR-PRAVO: app.actor_mentorship_eligible, %s', a.actor))
FROM (VALUES (1, 'ana', 'true'), (2, 'dora', 'false'), (3, 'vesna', 'false'), (4, 'iva', 'false'),
             (5, 'tomo', 'false'), (6, 'closed', 'ZD401: unauthenticated'), (7, 'anon', 'ZD401: unauthenticated'))
  AS a (k, actor, result)
ORDER BY a.k;

-- A10: compare the keys without printing them in TAP output.
SELECT ok(pg_temp.ask('ana', 'SELECT length(app.my_journal_key())::text') = '64',
  'A10: authenticated owner has a draft key');
SELECT ok(pg_temp.ask('ana', 'SELECT app.my_journal_key()') <> pg_temp.ask('dora', 'SELECT app.my_journal_key()'),
  'A10: different accounts have different draft keys');
SELECT ok(pg_temp.ask('anon', 'SELECT app.my_journal_key()') IS NULL,
  'A10: an anonymous visitor has no draft key');
SELECT ok(pg_temp.ask('closed', 'SELECT app.my_journal_key()') IS NULL,
  'A10: an ended session has no draft key');
SELECT ok(NOT has_column_privilege('ductus_app', 'identity.user_account', 'journal_key', 'SELECT'),
  'A10: the application cannot select the keys directly');

-- 9. F4S-PRISTUP: every function the application may execute is called by
-- this file (track_functions, set at the top), or is on the list below of
-- those whose rows are elsewhere. A function granted to ductus_app later
-- fails here until it gets a row in this matrix (or, with a reason, a line
-- in the list). Nested calls count, so a helper reached only through an RPC
-- is covered by the RPC's row. The list only shrinks.
CREATE TEMP TABLE rpc_elsewhere (fn text PRIMARY KEY);
INSERT INTO rpc_elsewhere VALUES
  -- IP-13a: read only by app.student_workspace() and by the read policies of the submission
  -- records; the rows per person are in 503-team-document-records.sql.
  ('app.my_workspace_works()'), ('app.my_hidden_submission_records()'),
  -- The moderated round and its actor-level checks are in 382-peer-review-moderation.sql.
  ('app.set_peer_review_round_v2(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb,boolean)'),
  ('app.peer_review_round_v2(uuid)'),
  ('app.add_peer_review_v2(uuid,jsonb,text,uuid)'),
  ('app.moderate_peer_review(uuid,uuid,text,text)'),
  ('app.respond_peer_review(uuid,uuid,text)'),
  ('app.peer_review_overview_v2(uuid)'),
  ('app.peer_review_detail(uuid,uuid)'),
  ('app.peer_review_tasks_v2(uuid)'),
  ('app.peer_review_task_info(uuid)'),
  ('app.peer_reviews_received_v2(uuid)'),
  ('app.add_peer_review_calibration_sample(uuid,text,text,jsonb)'),
  ('app.peer_review_calibration_samples(uuid)'),
  ('app.rate_peer_review_calibration(uuid,uuid,jsonb)'),
  ('app.peer_review_usefulness_received(uuid)'),
  ('app.rate_peer_review_usefulness(uuid,uuid,integer)'),
  ('app.peer_review_calibration_overview(uuid)'),
  -- POST-SRV-MOJE-SESIJE: every refusal of app.close_my_session is above (a call that raises
  -- is not counted); the close that succeeds would end a session the cells below use, so it
  -- is in 351-profile-sessions.sql.
  ('app.close_my_session(uuid)'),
  -- KONZ-UREDJAJ-TRAJNI-SRV: the own session's label for every account, the anonymous
  -- caller and a session without a device are in 346-device-cookie.sql.
  ('app.session_device_label()'),
  -- NF-O-USTANOVE-SRV: the operator, every case and the own log of an administrator are in
  -- 345-institution-onboarding.sql; the refusals of every other account are above.
  ('app.operator_create_institution(text,text,text,text,integer,integer,integer,integer,text)'),
  ('app.operator_appoint_first_admin(text,text,text)'),
  ('app.operator_put_institution_branding(text,text,text,text,text,bytea,text,integer,integer,text,text)'),
  ('app.operator_institutions(integer)'), ('app.operator_institution_onboarding(integer)'),
  -- Operator session state and every role are covered by 381-operator-session-factor.sql.
  ('app.operator_session_state()'),
  -- ARH-S7c: the code for Aplication_server, every account, the session states and the
  -- trail are in 427-operator-aps-code.sql.
  ('app.operator_aps_code_issue(bytea,bytea)'),
  -- ARH-D3: the names beside the open proposals of the legal addendum, every account and the
  -- session states are in 428-addendum-institution-labels.sql.
  ('app.addendum_institution_labels(uuid[])'),
  -- IDE-2FA-SRV: the session status and every state are covered by 390-totp-second-factor.sql.
  ('app.my_second_factor()'),
  -- OC-85: the age of the confirmation, every factor state and the session states are in 586-fresh-second-factor.sql.
  ('app.fresh_second_factor_refusal()'),
  -- IDE-2FA-SRV-NASTAVNIK: the administrator, every refused account, the session
  -- states and the trail are in 397-teacher-second-factor-setting.sql.
  ('app.teacher_second_factor_read()'), ('app.teacher_second_factor_put(boolean)'),
  -- AI-RAZINE-FAKULTET-SRV: the administrator, the teacher's read, every refused account,
  -- the template and the trail are in 421-faculty-ai-level.sql.
  ('app.ai_levels()'), ('app.ai_level_create(text,text,text,text,text,text,text[],boolean,boolean,boolean)'),
  ('app.ai_level_rename(text,text,text,text,text)'), ('app.ai_level_retire(text)'),
  ('app.my_institution_onboarding(integer)'),
  -- SRV-DOPUSTENJE-INFRA: the operator, every grant and log case and the holder's check are in
  -- 334-infrastructure-permission.sql; the refusals of every other account are above.
  ('app.operator_infrastructure_grant(uuid)'), ('app.operator_infrastructure_revoke(uuid)'),
  ('app.operator_infrastructure_holders(integer)'), ('app.operator_infrastructure_events(integer)'),
  ('app.my_infrastructure_permission()'),
  -- APP-ADMIN-PRIJAVA: the application administrator and its answer are in
  -- 350-app-admin-login.sql; the refusals of every other account are above.
  ('app.my_app_admin()'),
  -- PRAVO-IZVOZ-USTANOVA: the operator, the reader and every state of an exit are in
  -- 345-institution-exit.sql; the refusals of every other account are above.
  ('app.operator_institution_exit_request(uuid,text,text)'), ('app.operator_institution_exits(integer)'),
  ('app.operator_institution_exit_start(uuid)'), ('app.operator_institution_exit_finish(uuid,timestamp with time zone,text,text)'),
  ('app.operator_institution_exit_rows(uuid,text,jsonb,integer)'),
  -- NF-O-ALARMI-SRV: the operator, the journal and the notices of either institution are in
  -- 336-ops-alarm-board.sql; the refusals of every other account are above.
  ('app.operator_ops_alarms(integer)'), ('app.operator_ops_alarm_acknowledge(uuid)'),
  ('app.operator_ops_incident_open(uuid,uuid,text,text,text)'), ('app.operator_ops_incident_update(uuid,text,text,text)'),
  ('app.operator_ops_incidents(integer)'), ('app.operator_ops_journal(integer)'),
  -- NF-O-DNEVNIK-SRV: the operator and the rows of either institution are in
  -- 345-operator-action-log.sql; the refusals of every other account are above
  -- (the administrator's read is called above and needs no line here).
  ('app.operator_action_record(text,uuid,text)'), ('app.operator_action_log(uuid,integer)'),
  -- ARH-S9d: the operator's read by actions is in 428-operator-action-sources.sql.
  ('app.operator_action_log(uuid,integer,text[])'),
  -- NF-O-PRIJAVE-SRV: the operator, the escalation and the reports of either institution are in
  -- 360-operator-problem-report-inbox.sql; the refusals of every other account are above (a
  -- call that raises is not counted, so the escalation needs its line too; the own reports
  -- are called above and need none).
  ('app.operator_problem_reports(integer)'), ('app.operator_problem_report_update(text,text,uuid)'),
  ('app.escalate_problem_report(text)'),
  -- NF-S-PRODULJ-SRV: every actor and case is in 328-deadline-request.sql.
  ('institution.request_deadline_change(uuid,text,timestamp with time zone,text)'),
  ('institution.student_deadline_requests(uuid)'), ('institution.withdraw_deadline_request(uuid,uuid)'),
  ('institution.deadline_requests(uuid)'), ('institution.decide_deadline_request(uuid,uuid,text,text,text)'),
  -- STU-PRODUZENJE-ZAHTJEV: every actor and case is in 344-deadline-extension-request.sql.
  ('institution.request_deadline_extension(uuid,text,text,timestamp with time zone)'),
  ('institution.student_deadline_extension_requests(uuid)'), ('institution.deadline_extension_requests(uuid)'),
  ('institution.decide_deadline_extension_request(uuid,uuid,text,text,text)'),
  ('institution.request_deadline_extension(uuid,text,text,text,timestamp with time zone,uuid)'),
  ('institution.withdraw_deadline_extension_request(uuid,uuid)'),
  ('institution.student_deadline_extension_requests_v2(uuid)'), ('institution.deadline_extension_requests_v2(uuid)'),
  ('institution.decide_deadline_extension_request_v2(uuid,uuid,text,text,text,text)'),
  -- NF-ORIG-SEDMA-VRSTA: every actor and case is in 354-origin-unknown-input.sql.
  ('app.work_origin_composition_v2(text)'), ('app.origin_thresholds_read_v2()'),
  ('app.work_origin_threshold_status_v2(text)'),
  -- R-155: every actor and case is in 550-submission-origin-rules.sql.
  ('app.work_origin_comparison(text)'),
  -- PROC-DODATAK-SRV: every actor and case is in 326-addin-link.sql.
  ('app.addin_link_create(uuid,text)'), ('app.addin_link_current(uuid)'), ('app.addin_link_revoke(uuid)'),
  ('app.addin_records(uuid,integer)'), ('app.addin_record_read(uuid,uuid)'), ('app.addin_pair(text,text,text)'),
  ('app.addin_record_add(text,text,text,text,integer)'),
  -- SRV-USTANOVA-ZNAK: cells per actor in 313-institution-branding.sql.
  ('app.my_institution_branding()'), ('app.my_institution_logo(text)'),
  ('app.put_institution_branding(text,text,text,bytea,text,integer,integer,text,text)'),
  ('app.add_peer_review(uuid,jsonb,text)'), ('app.add_practice_entry(uuid,date,numeric,text,uuid)'),
  ('app.add_work_event_dispute(text,text,text,text)'),
  -- NF-STUDENT-OBJASNJENJE: every actor and case is in 335-event-explanation.sql.
  ('app.add_work_event_explanation(text,text,text,text,uuid)'), ('app.work_event_explanations(text)'),
  ('app.add_work_milestone(text,text,timestamp with time zone,text)'), ('app.allocate_peer_review(uuid)'),
  ('app.apply_milestone_template_to_work(text)'), ('app.approve_mentorship_request_once(uuid)'),
  ('app.approve_mentorship_request_with_work(uuid)'), ('app.approve_student_data_export(uuid,text)'),
  ('app.approve_work_milestone(text,uuid,text)'), ('app.assignment_institution_config(uuid)'),
  -- ARH-E5: every actor and case is in 448-citation-style.sql.
  ('app.my_citation_style(uuid)'), ('app.work_citation_style(text)'),
  ('app.my_submitted_citation_style(uuid)'), ('app.work_submitted_citation_style(text)'),
  ('app.my_submission_citation_styles(uuid)'), ('app.work_submission_citation_styles(text)'),
  -- LEKTA-PRAVILA-PRI-PREDAJI: every actor and case is in 501-submission-format-rules.sql.
  -- FAK-3-SRV: every actor and case is in 506-work-rules-readers.sql.
  ('app.my_work_rules(uuid)'),
  -- FAK-3-SRV: every actor and case is in 507-submission-rules-origin.sql.
  ('app.my_submitted_rules_origin(uuid)'),
  -- RITAM-ROK-SRV C3: each reader and transition is in 513-read-work-retention.sql.
  ('app.read_work_retention(text)'),
  -- R-9: every relation and refusal is in 570-ai-transfer-level.sql.
  ('app.read_work_ai_transfers(text)'),
  -- R-11: every relation and refusal is in 585-replay-drawing-versions.sql.
  ('app.read_replay_drawing_versions(text)'),
  -- R-203: every relation and refusal is in 592-work-record-state.sql.
  ('app.read_work_record_state(text)'),
  ('app.my_submitted_rules(uuid)'), ('app.work_submitted_rules(text)'), ('app.work_export_rules(text,bigint)'),
  ('app.work_export_rules_state(text,bigint)'),
  -- LEKTA-INACICA-ISPISA: every actor and case is in 506-submission-print-version.sql.
  ('app.my_submission_print_versions(uuid)'), ('app.work_submission_print_versions(text)'),
  ('app.work_export_print_version(text,uuid)'),
  -- ED-POB-132: every actor and case is in 578-work-print-fields.sql.
  ('app.work_export_print_fields(text,uuid)'),
  -- R-189: every actor and case is in 516-submission-build.sql.
  ('app.my_submission_builds(uuid)'), ('app.work_submission_builds(text)'),
  -- IZVJ-UKLONI-IZVOR-SRV: every actor and case is in 420-report-exclusion.sql.
  ('app.exclude_from_report(text,text,bigint,text,integer,integer,text,uuid,text,text)'),
  ('app.restore_to_report(text,uuid,text)'), ('app.report_exclusions(text)'),
  -- PODUDARNOST-IZUZIMANJE-SRV: every actor and case is in 521-similarity-exclusion.sql.
  ('app.exclude_similarity_source(text,text,text,text,text,text)'),
  ('app.restore_similarity_source(text,uuid,text)'), ('app.similarity_exclusions(text)'),
  -- 5-M21-SRV: every actor and case is in 556-assignment-late-rule.sql.
  ('institution.set_assignment_late_rule(uuid,boolean,text)'),
  ('app.my_assignment_late_rule(uuid)'), ('app.teacher_assignment_late_rule(uuid)'),
  -- ED-NOV-16-SRV: every actor and case is in 558-assignment-source-rule.sql.
  ('institution.set_assignment_source_rule(uuid,text[],text)'),
  ('app.my_assignment_source_rule(uuid)'), ('app.teacher_assignment_source_rule(uuid)'),
  -- ED-NOV-05-SRV: every actor and case is in 564-own-reuse-sources.sql.
  ('app.read_own_reuse_sources(text,text)'),
  -- 5-M21-SRV: every actor and case is in 557-late-submissions.sql.
  ('app.my_late_submissions(uuid)'), ('app.teacher_late_submissions(uuid,uuid)'),
  -- TEH-54: every actor and case is in 567-submission-contents.sql.
  ('app.my_submission_contents(uuid)'), ('app.teacher_submission_contents(uuid,uuid)'),
  ('app.my_submission_titles(uuid)'), ('app.teacher_submission_titles(uuid,uuid)'),
  -- EF-14: every actor and case is in 568-submission-reflection.sql.
  ('app.my_submission_reflections(uuid)'), ('app.teacher_submission_reflections(uuid,uuid)'),
  ('app.add_submission_reflection(uuid,uuid,text,uuid[],uuid)'),
  -- PODUDARNOST-POSTAVKE-SRV: every actor and case is in 534-assignment-similarity-settings.sql.
  ('app.assignment_similarity_settings(uuid)'), ('app.work_similarity_settings(text)'),
  ('app.set_assignment_similarity_settings(uuid,text[],integer,numeric,text)'),
  ('app.assistant_match_explain(text,text,uuid,text)'),
  ('app.assistant_match_explanations(text)'), ('app.assistant_match_read(text)'),
  ('app.assistant_match_record(text,text,uuid,integer)'), ('app.assistant_match_responses(text)'),
  ('app.attach_receipt_signature(uuid,text,jsonb)'), ('app.attach_submission_receipt(uuid,text,jsonb)'),
  ('app.attach_withdrawal_receipt(uuid,text,jsonb)'),
  ('app.change_work_milestone(text,uuid,text,timestamp with time zone)'),
  ('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text)'),
  ('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)'),
  ('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb)'),
  -- OPORAVAK-SLANJA: every actor and case is in 533-evidence-steps-not-received.sql.
  ('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean)'),
  -- R-143: the same acceptance with what the client says interrupted it.
  ('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean,text)'),
  ('app.consume_student_data_export(bytea)'), ('app.course_literature_delete(uuid,uuid)'),
  ('app.course_literature_put(uuid,jsonb,text,text,boolean)'), ('app.course_literature_read(uuid)'),
  ('app.create_qual_code(text,text)'), ('app.create_qual_material(text,text,text)'),
  ('app.create_qual_segment(uuid,uuid,integer,integer,integer,text,text)'),
  ('app.create_questionnaire(uuid,text,jsonb)'), ('app.current_institution_slug()'),
  ('app.decide_work_thesis_topic(text,integer,text,text)'), ('app.delete_qual_code(uuid,boolean)'),
  ('app.delete_qual_material(uuid)'), ('app.delete_qual_segment(uuid)'), ('app.delete_work_milestone(text,uuid)'),
  ('app.evidence_commit_context(text,text)'), ('app.fast_path_works(uuid)'),
  -- R-194: every actor and case is in 596-refused-transition.sql.
  ('app.record_refused_transition(text,text,bigint,text,bigint,text)'),
  ('app.input_rhythm_course_switch(uuid,boolean)'), ('app.input_rhythm_course_switch_read(uuid)'),
  -- EF-217: every actor and case is in 587-course-analytics-switch.sql.
  ('app.course_analytics_read(uuid)'), ('app.course_analytics_switch(uuid,text,boolean)'),
  ('app.student_assignment_analytics(uuid)'), ('app.work_analytics_shown(text,text)'),
  ('app.input_rhythm_read(text)'), ('app.input_rhythm_record(text,integer[])'),
  ('app.input_rhythm_state(text)'), ('app.input_rhythm_switch(uuid,boolean)'),
  ('app.input_rhythm_switch_clear(uuid)'), ('app.input_rhythm_switch_read(uuid)'),
  ('app.manual_questionnaire_response(uuid,jsonb)'), ('app.move_qual_code(uuid,integer)'), ('app.my_account()'),
  ('app.my_submission_history(uuid)'), ('app.my_withdrawal_terms(uuid)'), ('app.open_mentorship(uuid,text,text)'),
  ('app.open_practice_placement(uuid,text,date,date)'), ('app.open_student_work(uuid,boolean,integer)'),
  ('app.course_origin_kinds_put(uuid,text[])'), ('app.course_origin_kinds_read(uuid)'),
  ('app.origin_threshold_clear(text)'), ('app.origin_threshold_put(text,numeric,text)'),
  ('app.origin_thresholds_read()'), ('app.origin_work_access(text,boolean)'), ('app.peer_review_work(uuid)'),
  ('app.place_legal_hold(text,text,text)'), ('app.practice_entries(uuid)'), ('app.practice_placements()'),
  ('app.practice_signoffs(uuid)'), ('app.prepare_submission_receipt(uuid,text,text)'),
  ('app.public_receipt_verification(uuid,text)'), ('app.publish_assignment_rubric(uuid,integer,jsonb)'),
  ('app.publish_scaled_assignment_rubric(uuid,integer,jsonb,jsonb)'), ('app.read_assignment_rubric_scale(uuid,text)'),
  ('app.assignment_rubric_stats(uuid)'), ('app.list_assignment_rubric_changes(uuid,text)'),
  ('app.publish_institution_config(integer,jsonb)'), ('app.publish_milestone_template(integer,boolean,jsonb)'),
  ('app.publish_thesis_form(text,text,text[],boolean)'),
  ('app.publish_work_template(text,integer,jsonb,jsonb,text)'), ('app.qual_material(uuid)'),
  ('app.publish_styled_work_template(text,integer,jsonb,jsonb,text)'), ('app.read_styled_work_template(text)'),
  ('app.qual_segments(uuid)'), ('app.questionnaire_answer_rows(uuid)'), ('app.questionnaire_response_ids(uuid)'),
  ('app.read_assignment_rubric_student(uuid)'), ('app.read_assignment_rubric_teacher(uuid)'),
  ('app.read_assignment_template(uuid)'), ('app.read_milestone_template()'),
  ('app.read_my_access_log(text,integer,timestamp with time zone,uuid)'),
  ('app.read_own_reconstruction_checkpoint(text,bigint)'), ('app.read_process_summary_source(text)'),
  ('app.read_replay_checkpoints(text,text[])'), ('app.read_replay_source(text)'),
  ('app.read_submission_receipt(uuid)'), ('app.read_submission_record(uuid)'), ('app.read_thesis_forms()'),
  ('app.read_thesis_overview(text,integer,boolean,timestamp with time zone,uuid)'), ('app.read_thesis_report(text)'),
  ('app.read_thesis_report_filtered(text,text)'), ('app.read_thesis_setting()'),
  ('app.read_work_mentor_consent(text)'), ('app.read_work_mentor_consent_events(text)'),
  ('app.read_work_milestone_plan(text)'), ('app.read_work_milestone_states(text)'),
  ('app.read_work_milestones(text)'), ('app.read_work_revision_due(text)'), ('app.read_work_template(text)'),
  ('app.mentorship_transfer_preview(uuid)'), ('app.transfer_mentorships(uuid,uuid)'),
  -- IP-6: every actor and case is in 506-team-document-changes-since.sql.
  ('app.team_document_changes_since(text,bigint,integer)'),
  -- PRISTUP-ODLAZAK-SRV: every actor and case is in 396-person-offboarding.sql.
  ('app.offboard_person(uuid,text)'),
  -- PRISTUP-ROK-SRV: every actor and case is in 397-role-expiry.sql.
  ('app.set_role_expiry(uuid,text,timestamp with time zone,text)'),
  -- NAS-ROK-1-SRV: every actor and case of the three reads is in 519-role-ends-and-open-work.sql.
  ('app.role_expiry(uuid,text)'), ('app.role_expiries(integer,integer)'), ('app.work_without_role(integer)'),
  -- IDN-1-SRV: the institution's confirmation of a study status is covered by 518-study-confirmation.
  ('app.confirm_study_status(uuid,text,integer,integer)'),
  ('app.institution_study_status(uuid)'),
  -- NF-A-MENTOR-ZAMJENA-SRV: every actor and case is in 357-mentor-substitution.sql.
  ('app.propose_mentor_substitute(uuid,uuid,timestamp with time zone,timestamp with time zone)'),
  ('app.decide_mentor_substitution(uuid,boolean)'), ('app.end_mentor_substitution(uuid)'),
  ('app.mentor_substitutions()'),
  ('app.read_work_thesis_committee(text)'), ('app.read_work_thesis_forms(text)'),
  ('app.read_repository_details(text)'), ('app.save_repository_details(text,bigint,jsonb)'),
  ('app.read_work_thesis_stage(text)'), ('app.read_work_thesis_topic(text)'),
  ('app.read_work_thesis_topic_history(text)'), ('app.record_submission(uuid,text)'),
  ('app.release_legal_hold(uuid,text)'), ('app.request_student_data_export(uuid,boolean,text)'),
  ('app.request_submission(text,bigint)'),
  -- R-203: every actor and case is in 590-submission-recorded-first.sql.
  ('app.record_requested_submission(uuid)'),
  ('app.request_work_milestone_revision(text,uuid,text,timestamp with time zone)'),
  ('app.return_work_for_revision(text,text,timestamp with time zone)'),
  ('app.return_work_for_revision(text,text,timestamp with time zone,uuid)'),
  ('app.submission_acceptance(text,uuid)'),
  ('app.assignment_submission_ids(uuid)'),
  -- ARH-S9a: every actor and case is in 428-review-flag-class-facts.sql.
  ('app.review_flag_class_facts(text)'),
  -- POST-SRV-MOJI-PODACI: every actor, the link and the package are in 403-my-data-export.sql.
  ('app.request_my_data_export(bytea)'), ('app.consume_my_data_export(bytea)'),
  -- IDE-F3-SRV-PREDAJA-BLOK: every actor and case is in 387-submission-word-source.sql.
  ('app.read_submission_word_source(text,bigint)'),
  -- ED-OGL-6-SRV: every actor and case of the click with a message is in 411-submission-message.sql.
  ('app.request_submission(text,bigint,text)'),
  ('app.set_assignment_code_tests(uuid,text,jsonb)'), ('app.set_assignment_template(uuid,boolean)'),
  -- NF-N-ISVU-OCJ-SRV: every actor and case is in 345-isvu-grade-export.sql.
  ('app.isvu_grade_export_preview(uuid,uuid,uuid[])'), ('app.isvu_grade_export_confirm(uuid,uuid,uuid,integer)'),
  -- LTI13-SRV: every actor and case is in 422-lti13-tool.sql.
  ('app.lti_attempt_put(bytea,text,text,text,text)'), ('app.lti_attempt_take(bytea)'),
  ('app.lti_launch_record(bytea,bytea,jsonb)'), ('app.lti_launch_claim(bytea)'),
  ('app.lti_link_resource(uuid,uuid)'), ('app.lti_deep_link_target(uuid,uuid)'),
  ('app.lti_score_begin(uuid,uuid)'), ('app.lti_score_outcome(uuid,text)'), ('app.lti_members_target(uuid)'),
  -- ARH-D2 (D-299): every actor and case is in 427-draft-trash-work-deletion.sql.
  ('app.trash_draft(text)'), ('app.restore_draft(text)'), ('app.trashed_drafts()'),
  ('app.request_work_deletion(text,text)'), ('app.my_work_deletion_requests()'),
  ('app.approve_work_deletion(uuid)'), ('app.reject_work_deletion(uuid)'), ('app.pending_work_deletions()'),
  ('app.set_peer_review_round(uuid,timestamp with time zone,timestamp with time zone,integer,jsonb)'),
  ('app.set_questionnaire_state(uuid,text)'), ('app.set_thesis_setting(boolean)'),
  ('app.set_work_mentor_consent(text,boolean,text)'),
  ('app.set_work_milestone_due(text,uuid,timestamp with time zone)'), ('app.set_work_thesis_committee(text,jsonb)'),
  ('app.set_work_thesis_form_state(text,text,text)'),
  ('app.set_work_thesis_stage(text,text,timestamp with time zone)'), ('app.set_work_thesis_topic(text,text,text)'),
  ('app.sign_practice_entries(uuid,date,text)'), ('app.student_mentored_workspace()'), ('app.student_mentorships()'),
  ('app.student_proof_requests(uuid)'), ('app.student_questionnaire(uuid)'), ('app.student_questionnaire_results(uuid)'),
  ('app.publish_questionnaire_results(uuid)'), ('app.withdraw_questionnaire_results(uuid)'), ('app.student_withdrawal_terms(uuid)'),
  ('app.student_workspace()'), ('app.submit_questionnaire_response(uuid,jsonb)'),
  -- STE-KOD-2-SRV: the owner's own cells and the refused parents are in 512-qual-code-parent.sql.
  ('app.set_qual_code_parent(uuid,uuid)'),
  ('app.submit_work_milestone(text,uuid)'), ('app.teacher_assignment_names(uuid)'),
  -- AI-IZJAVA-UVIJEK-SRV: every actor and case is in 413-declaration-always-reflection.sql;
  -- the submission of a team's document in 355-team-submission.sql.
  ('app.require_declaration_for_form(uuid)'),
  ('declaration.save_statement_reflected(uuid,jsonb,text,jsonb,text,text)'),
  ('declaration.submission_gate_for_form(text,bigint,boolean)'),
  ('app.teacher_create_team(uuid)'), ('app.teacher_declaration(uuid,uuid)'),
  ('app.teacher_declaration_conversation(uuid,uuid,uuid)'), ('app.teacher_literature_seen_put(text)'),
  ('app.teacher_proof_request_close(text,uuid)'),
  ('app.teacher_proof_request_put(text,uuid,text,timestamp with time zone)'), ('app.teacher_questionnaire(uuid)'),
  ('app.teacher_source_guidance(text)'), ('app.teacher_source_guidance_records(text)'),
  ('app.teacher_source_guidance_entries(text)'),
  ('app.teacher_source_recommend(text,jsonb,text,text,text,boolean)'),
  ('app.teacher_source_unrecommend(text,uuid)'), ('app.teacher_submission_history(uuid,uuid)'),
  ('app.teacher_team_member(uuid,uuid,uuid,text)'), ('app.teacher_work_get(text)'),
  ('app.teacher_work_shown(text)'),
  ('app.team_action(uuid,text,uuid)'), ('app.update_qual_code(uuid,text,text)'),
  ('app.update_questionnaire(uuid,text,jsonb)'), ('app.withdraw_peer_review(uuid,uuid,text)'),
  ('app.withdraw_submission(uuid,text,text)'), ('app.work_document_in_assignment(text,uuid)'),
  ('app.work_event_disputes(text)'), ('app.work_origin_composition(text)'), ('app.work_origin_explain(text,uuid)'),
  ('app.work_origin_record(text,text,integer)'), ('app.work_origin_segments(text,bigint)'),
  ('app.work_origin_segments_record(text,bigint,jsonb,integer,integer)'),
  -- PODRIJETLO-LEKTA-SRV: called in 398-lekta-edit.sql.
  ('app.work_origin_segments_record_lekta(text,bigint,jsonb,integer,integer,jsonb)'), ('app.work_lekta_edits(text,bigint)'),
  -- PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: called in 409-lekta-revision-texts.sql.
  ('app.work_lekta_revision_texts(text,bigint)'),
  -- ORIG-UPIS: called in 508-origin-shares.sql.
  -- ED-POB-37 (20261229140000): the owner's write and the readers' reads of ranges of notes; the rows are in 534.
  ('app.work_origin_segments_record_notes(text,bigint,jsonb,integer,integer,jsonb,jsonb,jsonb)'),
  ('app.work_origin_segments_notes(text,bigint)'), ('app.work_origin_shares_counted(text,bigint)'),
  ('app.work_origin_segments_record_text(text,bigint,jsonb,integer,integer,jsonb,jsonb)'), ('app.work_origin_shares(text,bigint)'),
  ('app.work_origin_threshold_status(text)'),
  ('app.work_submitted(uuid)'), ('assistant.begin_request(uuid,uuid,uuid,integer,text,text,text,text,text,text[])'),
  ('assistant.begin_tool_step(uuid,integer,text,text,text,boolean,text[])'),
  ('assistant.complete_request(uuid,text,bigint)'), ('assistant.create_ai_transfer(text,uuid,text)'),
  ('assistant.fail_request(uuid,text,bigint)'),
  -- PROC-RAZGOVOR-SRV: in 326-interview-question-suggestion.sql.
  ('assistant.begin_interview_suggestion(text,text)'), ('assistant.finish_interview_suggestion(uuid,boolean,bigint)'),
  ('assistant.finish_tool_step(uuid,integer,text,text,integer,boolean)'), ('assistant.mark_outcome_unknown(uuid)'),
  ('assistant.mark_sent(uuid)'), ('assistant.publish_cost_config(integer,bigint,bigint,bigint)'),
  ('assistant.read_assignment_tools(uuid)'), ('assistant.read_conversation(uuid)'),
  ('assistant.set_assignment_tools(uuid,integer,text[])'), ('assistant.set_request_limit(integer,integer)'),
  ('collaboration.accept_revision_request(uuid,bigint,bigint,text,jsonb)'),
  ('collaboration.add_consultation_addition(text,uuid,text)'),
  ('collaboration.add_consultation_task(text,uuid,text)'), ('collaboration.clear_work_self_note(text,text)'),
  ('collaboration.confirm_import(text,uuid,text)'),
  -- PROC-KT-SRV: cells in 326-milestone-version.sql.
  ('collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)'),
  ('collaboration.confirm_milestone_version(text,uuid,uuid,text)'), ('collaboration.share_milestone_version(text,uuid,uuid)'),
  ('collaboration.list_milestone_versions(text)'), ('collaboration.read_milestone_version_pair(text,uuid,uuid)'),
  -- PROC-META-SRV: cells in 332-milestone-file-facts.sql.
  ('collaboration.milestone_file_facts_enabled(text)'), ('collaboration.read_milestone_version_file_facts(text,uuid)'),
  ('collaboration.record_milestone_version_file_facts(text,uuid,text,text,integer,integer,text,text,integer,integer)'),
  -- PROC-DRIVE-SRV: cells in 336-milestone-cloud-source.sql.
  ('collaboration.prepare_cloud_milestone_version(text,uuid,uuid,text,integer,text,text,text,timestamp with time zone)'),
  ('collaboration.read_milestone_version_cloud_source(text,uuid)'),
  ('collaboration.create_comment(text,text,jsonb)'),
  ('collaboration.create_comment_draft(text,text,jsonb)'), ('collaboration.create_comment_template(text,text)'),
  ('collaboration.create_comment_template(text,text,text)'),
  ('collaboration.create_comment_template(text,text,text,text)'),
  ('collaboration.create_comment_template(text,text,text,text,uuid)'),
  ('collaboration.list_comment_bank()'), ('collaboration.list_comment_bank_usage()'),
  ('collaboration.create_consultation_record(text,date,bigint,text,text)'),
  ('collaboration.create_consultation_record_v2(text,date,bigint,text,text,timestamp with time zone)'),
  ('collaboration.create_general_comment(text,text)'),
  -- ED-D-PRIJEDLOG-SRV: section 8e refuses every actor here; the written suggestion is in 321.
  ('collaboration.create_suggestion_comment(text,text,jsonb,bigint,text,text)'),
  ('collaboration.create_typed_comment(text,text,jsonb,bigint,text,text,text)'),
  ('collaboration.guard_shown_comment(text,bigint,boolean,text)'),
  -- ED-OGL-18-MJESTO-SRV: section 8e; the written thread is in 431.
  ('collaboration.create_placed_comment(text,text,jsonb,bigint,text)'),
  ('collaboration.create_revision_request(text,jsonb,text,bigint)'),
  ('collaboration.create_revision_request(text,jsonb,text,bigint,timestamp with time zone)'),
  ('collaboration.create_suggestion(text,jsonb,text,text)'), ('collaboration.create_teacher_note(text,text,jsonb)'),
  ('collaboration.create_work_message(text,text)'), ('collaboration.decide_suggestion(uuid,text)'),
  ('collaboration.reject_suggestion(uuid,text)'), ('collaboration.list_suggestions_v2(text)'),
  ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)'),
  ('collaboration.bind_suggestion_application(text,bigint)'), ('collaboration.suggestion_origin_ranges(text,bigint)'),
  ('collaboration.delete_comment(uuid)'), ('collaboration.delete_comment_template(uuid)'),
  ('collaboration.delete_self_note_key()'), ('collaboration.delete_self_note_key_checked(uuid,integer)'),
  ('collaboration.delete_teacher_note(uuid)'), ('collaboration.discard_comment_draft(uuid)'),
  -- SRV-BILJESKE-RAD: every role, relation, place and bound cell is in 367-teacher-note-anchor.sql.
  ('collaboration.create_teacher_note_v2(text,text,jsonb,uuid,uuid)'), ('collaboration.list_teacher_notes_v2(text)'),
  -- R-3: every role, relation and bound cell is in 576-teacher-step-note.sql.
  ('collaboration.create_teacher_step_note(text,text,text)'), ('collaboration.list_teacher_notes_v3(text)'),
  ('collaboration.get_self_note_key()'), ('collaboration.get_work_review(text)'),
  -- SRV-V21-REVIEWEDAT: cells in 201-comment-delay-bank.sql.
  ('collaboration.get_work_review_v2(text)'),
  ('collaboration.get_work_self_note(text)'), ('collaboration.import_gate(text)'),
            ('collaboration.confirm_studio_import(text,jsonb)'),
            ('collaboration.read_studio_import(text,text)'),
            ('collaboration.studio_receipt_matches(text,uuid,text,text[],timestamp with time zone,text[])'),
  ('collaboration.list_comment_templates()'),
  ('collaboration.list_consultation_tasks(text)'),
  ('collaboration.list_direct_edit_record(text)'), ('collaboration.list_revision_requests(text)'),
  ('collaboration.list_revision_requests_due(text)'),
  ('collaboration.list_suggestions(text)'), ('collaboration.list_teacher_notes(text)'),
  ('collaboration.list_work_items_seen_by_student(text)'), ('collaboration.list_work_messages(text)'),
  ('collaboration.list_work_rubric(text)'), ('collaboration.list_work_rubric_aid(text)'), ('collaboration.list_working_criteria(text)'),
  -- 381-teacher-studio.sql covers each role, other teachers, changed relations and stale writes.
  -- 383-studio-exchange.sql covers role, relation and both participants on every operation.
  ('collaboration.get_studio_exchange(text,text)'), ('collaboration.write_studio_exchange(text,text,text)'),
  -- GLASOVNI-KOMENTAR-SRV: 419-voice-comment.sql covers each role, relation, input, bound and the retention delete.
  ('collaboration.create_voice_comment(text,jsonb,bytea,text,integer)'), ('collaboration.list_voice_comments(text)'),
  ('collaboration.voice_comment_audio(text,uuid)'), ('collaboration.delete_voice_comment(uuid)'),
  -- STUDIO-09-SRV: 384-studio-assessment.sql covers each role, the pair, the seal and every input.
  ('collaboration.list_studio_assessments(text)'), ('collaboration.write_studio_assessment(text,text)'),
  ('collaboration.get_teacher_studio(text)'), ('collaboration.save_teacher_studio(text,bigint,text)'),
  -- STUDIO-UGR-S7: 423-student-studio.sql covers each role, the mentor, a team member, scope and bounds.
  ('collaboration.get_student_studio(text)'), ('collaboration.save_student_studio(text,bigint,text)'),
  -- ED-POB-54-SRV: 532-version-note.sql covers each role, the mentor, a team member, input and submission.
  ('collaboration.list_version_notes(text,bigint,integer)'), ('collaboration.set_version_note(text,bigint,text)'),
  -- ED-POB-10.a: 593-editing-place.sql covers each role, the mentor, a team member and input.
  ('collaboration.get_editing_place(text)'), ('collaboration.set_editing_place(text,text,integer)'),
  -- OC-60: 581-change-criteria.sql covers each role, scope, input, rubric versions and submission.
  ('collaboration.list_change_criteria(text,bigint,bigint)'), ('collaboration.save_change_criterion(text,bigint,bigint,text,text)'),
  -- R-13-SRV: 540-replay-moments.sql covers each role, the mentor and the relation; a team member is in 502.
  ('app.read_replay_moments(text)'),
  -- R-155: 575-work-rules-at-start.sql covers each role, the mentor and the relation.
  ('app.work_rules_at_start(text)'),
  -- STUDIO-15-SRV: every role, relation, turn, input and bound cell is in 384-work-defence.sql.
  ('collaboration.read_work_defence(text)'), ('collaboration.act_in_work_defence(text,integer,integer,text,text,jsonb,text)'),
  -- STUDIO-13-SRV: every role, relation, turn, input and bound cell is in 403-studio-mentoring.sql.
  ('collaboration.read_work_prep(text)'),
  ('collaboration.act_in_work_prep(text,integer,integer,text,jsonb,text)'),
  ('collaboration.read_two_mentors(text)'),
  ('collaboration.act_in_two_mentors(text,integer,integer,text,text,jsonb)'),
  ('collaboration.list_reading_notes(text)'),
  ('collaboration.add_reading_note(text,text,text,text,jsonb)'),
  ('collaboration.set_reading_note_visibility(text,uuid,text)'),
  ('collaboration.withdraw_reading_note(text,uuid)'),
  ('collaboration.list_work_agreements(text)'),
  ('collaboration.create_work_agreement(text,text,jsonb,jsonb)'),
  ('collaboration.update_work_agreement(text,uuid,integer,text,jsonb)'),
  ('collaboration.complete_work_agreement(text,uuid,integer)'),
  ('collaboration.list_group_guides_teacher(uuid)'),
  ('collaboration.publish_group_guide(uuid,text,text,text,jsonb)'),
  ('collaboration.withdraw_group_guide(uuid,uuid)'),
  ('collaboration.list_group_guides_student(uuid)'),
  ('collaboration.mark_group_guide_step(uuid,uuid,integer,boolean)'),
  -- SRV-PREDANO-1: every role, relation, input and bound cell is in 357-teacher-private-note.sql.
  ('collaboration.list_private_notes(text)'), ('collaboration.save_private_note(text,uuid,text)'),
  -- SRV-PREDANO-3: every actor and case is in 356-teacher-reading-progress.sql.
  ('collaboration.list_reading_progress(text)'), ('collaboration.save_reading_progress(text,uuid[])'),
  -- SRV-PREDANO-8: every actor, record and case is in 385-consultation-teacher-confirmation.sql.
  ('collaboration.confirm_consultation_record(text,uuid)'),
  ('collaboration.list_consultation_teacher_confirmations(text)'),
  ('collaboration.consultation_minutes(text,uuid)'),
  -- SRV-PREDANO-7: every actor, version and case is in 384-teacher-version-reading-progress.sql.
  ('collaboration.list_version_reading_progress(text,bigint)'),
  ('collaboration.save_version_reading_progress(text,bigint,uuid[])'),
  -- SRV-PREDANO-5: every role, relation, input, rev and bound cell is in 361-teacher-text-note.sql.
  ('collaboration.list_text_notes(text,bigint)'), ('collaboration.create_text_note(text,bigint,text,text,jsonb,text)'),
  ('collaboration.update_text_note(text,uuid,integer,text,text,text)'), ('collaboration.delete_text_note(text,uuid)'),
  ('collaboration.list_student_text_notes(text,bigint)'),
  ('collaboration.mark_consultation_task(text,uuid,boolean)'),
  ('collaboration.mark_work_items_seen(text,text[],uuid[])'), ('collaboration.mark_work_reviewed(text)'),
  ('collaboration.mark_work_reviewed_v2(text,bigint)'),
  ('collaboration.mentor_student_overview()'), ('collaboration.prepare_import(text,uuid,text,text,text)'),
  -- NF-N-OBRAZ-SRV: actor-level cases are in 336-assessment-publication.sql.
  ('collaboration.publish_assessment(text,integer,jsonb,text)'),
  ('collaboration.publish_assessment_drafts(uuid,integer,jsonb)'),
  ('collaboration.publish_exercise_rubric(text,integer,jsonb,text)'),
  ('collaboration.publish_live_state(text,uuid,text)'),
  ('collaboration.publish_teacher_direct_edit(text,text,text)'),
  -- NF-N-OCJENA-SRV: actor-level cases are in 337-work-grade.sql.
  ('collaboration.put_work_grade(text,text,text,boolean)'),
  -- OCJ-BODOVI-SRV: actor-level cases are in 343-work-grade-points.sql.
  ('collaboration.put_work_grade(text,text,text,boolean,numeric,numeric)'),
  -- ARH-C1: actor-level cases are in 428-assessment-expected-submission.sql.
  ('collaboration.put_work_grade_for_submission(text,uuid,text,text,boolean,boolean,numeric,numeric)'),
  ('collaboration.save_work_rubric_mark_for_submission(text,uuid,text,smallint,text)'),
  -- ARH-C1: every actor, key and case is in 436-request-key.sql.
  ('collaboration.put_work_grade_with_key(text,uuid,uuid,text,text,boolean,boolean,numeric,numeric)'),
  ('collaboration.save_work_rubric_mark_with_key(text,uuid,uuid,text,smallint,text)'),
  -- OC-7: every actor, version and case is in 505-work-grade-rubric-version.sql.
  ('collaboration.put_work_grade_for_rubric(text,integer,boolean,uuid,uuid,text,text,boolean,boolean,numeric,numeric)'),
  -- ARH-S9b: actor-level cases are in 460-request-key-consultations.sql.
  ('institution.request_consultation_slot_with_key(text,uuid,timestamp with time zone,text,text,integer,integer)'),
  ('collaboration.create_consultation_record_with_key(text,uuid,date,bigint,text,text,timestamp with time zone)'),
  ('collaboration.add_consultation_addition_with_key(text,uuid,uuid,text)'),
  ('collaboration.add_consultation_task_with_key(text,uuid,uuid,text,text,date)'),
  -- ARH-S9b (461): comments, replies, suggestions and revision requests with the request key.
  ('collaboration.take_work_request_key(text,text,uuid,jsonb)'),
  ('collaboration.record_work_request_key(text,text,uuid,uuid)'),
  ('collaboration.reply_comment_with_key(uuid,uuid,text)'),
  ('collaboration.create_revision_request_with_key(text,uuid,jsonb,text,bigint,timestamp with time zone)'),
  -- ARH-S9b (462): voice comments and revision plans with the request key.
  ('collaboration.create_voice_comment_with_key(text,uuid,jsonb,bytea,text,integer)'),
  ('collaboration.create_revision_plan_with_key(text,uuid,bigint,jsonb)'),
  ('collaboration.create_marked_revision_plan_with_key(text,uuid,bigint,jsonb)'),
  -- ARH-S9b: actor-level cases are in 437-request-key-messages.sql.
  ('collaboration.create_work_message_with_key(text,uuid,text)'),
  ('institution.post_course_announcement_with_key(uuid,uuid,uuid,text,text,uuid)'),
  ('institution.start_conversation_with_key(uuid,uuid[],text,text,uuid,text)'),
  ('institution.post_conversation_message_with_key(uuid,uuid,text)'),
  ('institution.post_institution_announcement_with_key(uuid,text,integer,uuid,text,text)'),
  -- ARH-S9b: actor-level cases are in 470-request-key-notes.sql.
  ('collaboration.create_defence_question_with_key(text,uuid,text,jsonb)'),
  ('institution.create_mentor_note_with_key(uuid,uuid,text)'),
  ('institution.add_work_interview_explanation_with_key(text,uuid,uuid,text)'),
  ('institution.record_institution_announcement_emails(uuid,integer)'),
  -- R-94: which file is the submitted work; 579-issued-work-file.sql.
  ('app.record_issued_work_file(text,text,text)'), ('app.submitted_file_revision(text,text)'),
  -- ARH-S9b: actor-level cases are in 451-request-key-records.sql.
  ('app.place_legal_hold_with_key(uuid,text,text,text)'),
  -- R-152: the withheld items of a legal hold.
  ('app.record_withheld_item(uuid,text,text,date,uuid)'), ('app.withheld_items(uuid)'),
  ('app.publish_thesis_form_with_key(uuid,text,text,text[],boolean)'),
  ('app.open_practice_placement_with_key(uuid,uuid,text,date,date)'),
  ('app.add_practice_entry_with_key(uuid,uuid,date,numeric,text,uuid)'),
  ('app.manual_questionnaire_response_with_key(uuid,uuid,jsonb)'),
  ('app.add_peer_review_calibration_sample_with_key(uuid,uuid,text,text,jsonb)'),
  ('app.operator_ops_incident_open_with_key(uuid,uuid,uuid,text,text,text)'),
  ('app.operator_ops_incident_update_with_key(uuid,uuid,text,text,text)'),
  -- ARH-S9b: actor-level cases are in 450-request-key-work-evidence.sql.
  ('app.add_submission_note_with_key(uuid,uuid,text)'),
  -- R-146: one cell per actor is in 1c1; with a request key in 584-source-self-report.sql.
  ('app.add_source_self_report(uuid,uuid,text)'),
  ('institution.add_source_proof_with_key(uuid,uuid,uuid,text,text,bytea)'),
  ('app.work_origin_record_with_key(text,uuid,text,integer)'),
  ('app.input_rhythm_record_with_key(text,uuid,integer[])'),
  ('assistant.create_ai_transfer_with_key(text,uuid,uuid,text)'),
  ('app.add_work_milestone_with_key(text,uuid,text,timestamp with time zone,text)'),
  ('app.addin_record_add_with_key(text,uuid,text,text,text,integer)'),
  ('collaboration.prepare_import_once(text,uuid,text,text,text)'),
  ('collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[])'),
  ('collaboration.confirmed_import_nodes(text,uuid,text,bigint)'),
  ('collaboration.prepare_milestone_version_once(text,uuid,uuid,text,integer,text,text)'),
  ('collaboration.prepare_cloud_milestone_version_once(text,uuid,uuid,text,integer,text,text,text,timestamp with time zone,uuid)'),
  ('collaboration.keep_cloud_milestone_import_key(text,uuid,uuid,text)'),
  ('collaboration.read_cloud_milestone_import(text,uuid,uuid,text,uuid[])'),
  ('collaboration.publish_assessment_for_submission(text,uuid,integer,jsonb,text)'),
  ('collaboration.publish_assessment_expecting(text,boolean,uuid,boolean,uuid,integer,jsonb,text)'),
  ('collaboration.publish_assessment_with_key(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text)'),
  ('collaboration.publish_assessment_explained(text,uuid,boolean,uuid,boolean,uuid,integer,jsonb,text,jsonb,boolean)'),
  ('collaboration.publish_assessment_drafts_for_submissions(uuid,integer,jsonb,uuid[])'),
  ('collaboration.publish_assessment_drafts_with_key(uuid,uuid,integer,jsonb,uuid[])'),
  ('collaboration.hold_shown_submission(text,uuid)'),
  ('collaboration.publish_work_conclusion_for_submission(text,uuid)'),
  ('collaboration.publish_work_conclusion_for_submission_with_key(text,uuid,uuid)'),
  ('collaboration.publish_work_conclusion_package_for_submission(text,uuid,bigint)'),
  ('app.approve_work_milestone_for_revision(text,uuid,bigint,text)'),
  ('app.request_work_milestone_revision_for_revision(text,uuid,bigint,text,timestamp with time zone)'),
  ('collaboration.create_work_agreement_with_key(text,uuid,text,jsonb,jsonb)'),
  ('collaboration.publish_group_guide_with_key(uuid,uuid,text,text,text,jsonb)'),
  ('institution.add_course_week_material_with_key(uuid,uuid,integer,text,text,text,text,integer,text,text,text)'),
  ('app.create_questionnaire_with_key(uuid,uuid,text,jsonb)'),
  ('app.teacher_create_team_with_key(uuid,uuid)'),
  ('identity.submit_support_problem_report_with_key(uuid,text,text,text,text,text,integer,text)'),
  ('identity.submit_problem_report_with_key(uuid,uuid,text,text,text,text,text,integer,text)'),
  ('institution.submit_lekta_faculty_request_with_key(uuid,text,text)'),
  ('collaboration.write_studio_exchange_with_key(text,text,text,uuid)'),
  ('collaboration.write_studio_assessment_with_key(text,text,uuid)'),
  ('app.add_work_event_dispute_with_key(text,uuid,text,text,text)'),
  ('app.lti_score_begin_with_key(uuid,uuid,uuid,integer,integer,text)'),
  ('collaboration.put_self_note_key(uuid,integer,integer,bytea,bytea,bytea,bytea,bytea,bytea)'),
  -- IDE-R1: every role and relation is in 588-work-sealed-hole-note.sql.
  ('collaboration.list_work_sealed_hole_notes(text)'), ('collaboration.delete_work_sealed_hole_note(text,uuid)'),
  ('collaboration.put_work_sealed_hole_note(text,uuid,uuid,bytea,bytea)'),
  ('collaboration.read_assessment_publication(text)'),
  -- SRV-PREDANO-4: actor-level cases are in 356-work-conclusion.sql.
  ('collaboration.teacher_work_conclusion(text)'), ('collaboration.save_work_conclusion_draft(text,text)'),
  ('collaboration.publish_work_conclusion(text)'), ('collaboration.student_work_conclusion(text)'),
  -- SRV-PREDANO-6: actor-level cases are in 363-work-conclusion-package.sql.
  ('collaboration.teacher_work_conclusion_package(text)'), ('collaboration.save_work_conclusion_draft_rev(text,text,bigint)'),
  ('collaboration.publish_work_conclusion_package(text,bigint)'), ('collaboration.student_work_conclusion_package(text)'),
  ('collaboration.read_work_grade(text)'), ('collaboration.read_work_grade_history(text)'),
  ('collaboration.read_direct_edit(text)'), ('collaboration.read_exercise_rubric(text)'),
  ('collaboration.read_exercise_rubric_definition(text)'),
  ('collaboration.read_live_state(text,text)'),
            ('collaboration.read_teacher_live_state(text,text)'),
            ('collaboration.work_revision_share_recipients(text)'),
            ('collaboration.work_revision_shares(text)'),
            ('collaboration.share_work_revision(text,bigint,uuid,uuid)'),
            ('collaboration.revoke_work_revision_share(text,uuid)'),
            ('collaboration.create_shared_suggestion(text,bigint,jsonb,text,text)'),
            ('collaboration.create_shared_suggestion_comment(text,text,jsonb,bigint,text,text,text)'),
  ('collaboration.reopen_revision_request(uuid,bigint,text,bigint)'),
  ('collaboration.reply_comment(uuid,text)'), ('collaboration.reply_comment_draft(text,uuid,text)'),
  ('collaboration.rereview_revision_request(uuid,bigint)'),
  ('collaboration.respond_revision_request(uuid,bigint,text,text,bigint)'),
  ('collaboration.save_work_rubric_mark(text,text,smallint,text)'), ('collaboration.save_work_rubric_aid(text,text,text,jsonb)'),
  ('collaboration.save_working_criterion(text,text,smallint,text)'), ('collaboration.send_revision(text,text)'),
  ('collaboration.set_direct_edit(text,text)'), ('collaboration.set_work_reading_place(text,jsonb)'),
  ('collaboration.set_work_sealed_self_note(text,uuid,bytea,bytea)'),
  ('collaboration.update_comment_template(uuid,text,text,text)'),
  ('collaboration.update_comment_template(uuid,text,text,text,text)'),
  ('collaboration.update_comment_template(uuid,text,text,text,text,uuid)'),
  ('collaboration.withdraw_revision_request(uuid,bigint)'), ('declaration.list_conversations(uuid)'),
  ('declaration.read_statement(uuid)'), ('declaration.save_statement(uuid,jsonb,text)'),
  ('declaration.save_statement_answer(uuid,jsonb,text,jsonb)'),
  ('declaration.save_statement_explained(uuid,jsonb,text,jsonb,text)'), ('declaration.submission_gate(text,bigint)'),
  ('declaration.upload_attachment(uuid,text,bytea)'), ('identity.add_webauthn_credential(bytea,bytea,bigint)'),
  ('identity.appoint_network_engineer(uuid)'), ('identity.close_all_sessions_for_identity()'),
  ('identity.close_current_session()'), ('identity.interface_locale()'), ('identity.my_staff_affiliation()'),
  ('identity.public_maintenance_windows()'), ('identity.raise_ops_alarm(text,uuid)'),
  ('identity.resolve_ops_alarm(text,uuid)'), ('identity.revoke_network_engineer(uuid)'),
  ('identity.revoke_webauthn_credential(bytea,bigint)'), ('identity.session_state(uuid)'),
  ('identity.set_interface_locale(text)'), ('identity.set_problem_report_status(text,text)'),
  ('identity.submit_course_problem_report(uuid,text,text,text,text,integer,text)'),
  ('identity.submit_problem_report(text,text,text,text,text,integer,text)'), ('identity.touch_current_session()'),
  ('identity.use_webauthn_credential(bytea,bigint)'), ('identity.webauthn_credentials_for_actor()'),
  ('institution.acknowledge_notice(uuid,integer,integer)'),
  ('institution.act_on_consultation_slot(text,uuid,text,timestamp with time zone)'),
  ('institution.actor_mentorship_role(uuid)'), ('institution.add_assignment_groups(uuid,uuid[])'),
  ('institution.add_work_interview_explanation(text,uuid,text)'),
  ('institution.add_work_interview_note(text,text,text,bytea)'),
  ('institution.add_work_interview_question(text,text,text)'), ('institution.add_work_interview_question(text,text,text,bigint)'), ('institution.admin_appoint_admin(uuid)'),
  ('institution.admin_create_course(text,text,text,uuid,text)'), ('institution.allow_student_return(uuid,uuid)'),
  -- FAK-15-SRV: every actor and case is in 496-course-unit-set.sql.
  ('institution.admin_set_course_unit(uuid,text,boolean)'), ('institution.admin_carry_course_unit(uuid,uuid)'),
  ('institution.admin_units()'), ('institution.admin_course_units(text)'),
  -- RITAM-ROK-SRV: every actor and case is in 498-faculty-rhythm-switch.sql.
  ('institution.admin_rhythm_units()'), ('institution.admin_switch_rhythm_unit(text,boolean)'),
  -- RITAM-ROK-SRV: every actor and case is in 499-faculty-retention-rule.sql.
  ('institution.admin_retention_rules()'),
  ('institution.admin_set_retention_rule(text,text,text,integer,text,text,text)'),
  ('institution.admin_clear_retention_rule(text,text)'),
  -- FAK-10-SRV: every actor and case is in 502-faculty-ai-record.sql.
  ('institution.admin_faculty_ai_records()'),
  ('institution.admin_publish_faculty_ai_record(text,integer,jsonb)'),
  ('institution.admin_check_faculty_ai_record(text,integer)'),
  -- OC-55: every actor and case is in 530-work-interview-question-closing.sql.
  ('institution.close_work_interview_question(text,uuid,boolean,text)'),
  -- OC-54: every actor and case is in 531-work-interview-question-criterion.sql.
  ('institution.set_work_interview_question_criterion(text,uuid,integer,text)'),
  -- SRV-OBAV-ARHIVA: every actor and case is in 316-notification-archive.sql.
  ('institution.archive_notification(uuid)'), ('institution.snooze_notification(uuid,timestamp with time zone)'),
  ('institution.restore_notification(uuid)'), ('institution.notification_states(uuid[])'),
  ('institution.muted_notification_kinds()'), ('institution.set_muted_notification_kinds(text[])'),
  -- 306-teacher-open-course.sql
  ('institution.admin_resolve_teacher_course(uuid,text,uuid)'), ('institution.admin_teacher_courses()'),
  ('institution.teacher_open_course(text,text,text,text)'),
  -- 338-academic-year-opening.sql
  ('institution.admin_year_opening_preview(text)'),
  ('institution.approve_mentorship_request(uuid)'), ('institution.assign_group_student(uuid,uuid)'),
  ('institution.assign_group_teacher(uuid,uuid)'), ('institution.assignment_grade_state(uuid)'),
  ('institution.assignment_groups(uuid)'), ('institution.close_consultation_slot(text,uuid,text,text)'),
  ('institution.complete_merlin_package(uuid,uuid,bytea,uuid[])'), ('institution.confirm_roster_import(uuid)'),
  -- NF-A-UVOZ-NASTAVNIKA-SRV: every actor and case is in 357-teacher-import.sql.
  ('institution.preview_teacher_import(jsonb)'), ('institution.confirm_teacher_import(uuid)'),
  ('institution.teacher_import(uuid)'),
  ('institution.confirm_teacher_role(uuid)'), ('institution.consultation_slot_details(text)'),
  ('institution.consultation_slots(text)'),
  ('institution.copy_assignment(uuid,uuid,uuid,timestamp with time zone,timestamp with time zone)'),
  ('institution.copy_course_assignments(uuid,uuid,uuid,integer)'),
  ('institution.course_groups(uuid)'),
  ('institution.create_assignment(uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer)'),
  ('institution.create_assignment(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer)'),
  ('institution.create_assignment(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer)'),
  ('institution.create_assignment(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer,boolean)'),
  ('institution.create_assignment(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean)'),
  ('institution.create_assignment_with_groups(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,uuid[],text)'),
  ('institution.create_course(text,text,text,text)'),
  ('institution.create_enrollment_code(uuid,timestamp with time zone)'),
  ('institution.create_mentor_note(uuid,text)'), ('institution.create_seminar_group(uuid,text)'),
  ('institution.download_merlin_package(uuid,uuid)'), ('institution.end_course_editor(uuid)'),
  ('institution.end_group_assignment(uuid,uuid)'), ('institution.end_team_substitution(uuid)'),
  ('institution.enroll_with_code(text)'), ('institution.fail_merlin_package(uuid,uuid,text)'),
  ('institution.grant_can(text,text)'),
  ('institution.grant_work_access(uuid,uuid,uuid,text,text[],timestamp with time zone,timestamp with time zone)'),
  ('institution.hand_over_course(uuid,uuid,uuid)'), ('institution.institution_academic_years()'),
  ('institution.institution_courses(text)'), ('institution.institution_overview()'),
  ('institution.invite_work_interview(text)'), ('institution.list_mentorship_notifications(uuid)'),
  ('institution.list_message_slot_notifications(uuid)'), ('institution.list_notifications(uuid,integer)'),
  -- POST-SRV-OBAVIJESTI-KANALI: every actor and case is in 366-notification-reminder-days.sql.
  ('institution.list_notifications(uuid,integer,integer[])'),
  ('institution.list_questionnaire_notifications(uuid)'),
  -- NF-N-OBAV-SRV: every actor and case is in 331-notification-work-events.sql.
  ('institution.list_work_event_notifications(uuid)'),
  -- NF-N-OBJAVA-SRV: every actor and case is in 336-course-announcement.sql.
  ('institution.list_course_announcement_notifications(uuid)'),
  -- NF-A-MENTOR-PRIJENOS-SRV: every actor and case is in 345-mentorship-transfer.sql.
  ('institution.list_mentor_change_notifications(uuid)'),
  -- NF-A-MENTOR-ZAMJENA-SRV: every actor and case is in 357-mentor-substitution.sql.
  ('institution.list_mentor_substitute_notifications(uuid)'), ('institution.actor_substitute_mentorship_ids()'),
  -- PORUKE-SRV: every actor and case is in 353-conversation-messages.sql.
  ('institution.list_conversation_notifications(uuid)'),
  -- NF-N-PRIGOVOR-SRV: every actor and case is in 345-assessment-objection.sql.
  ('institution.list_assessment_objection_notifications(uuid)'), ('institution.assessment_objection_trail(uuid)'),
  -- NF-S-ROK-BRISANJA-SRV: every actor and case is in 354-retention-warning.sql.
  ('institution.list_retention_warning_notifications(uuid)'),
  -- NF-S-PRODULJ-OBAV: every actor and case is in 365-notification-deadline-requests.sql.
  ('institution.list_deadline_request_notifications(uuid)'),
  ('institution.list_rubric_change_notifications(uuid)'),
  ('institution.list_grade_notifications(uuid)'),
  -- NF-A-OBAVIJEST-SRV: every actor and case is in 358-institution-announcement.sql.
  ('institution.post_institution_announcement(text,integer,uuid,text,text)'),
  ('institution.list_institution_announcement_notifications(uuid)'),
  -- POST-SRV-SAZETAK: every actor and case is in 404-notification-digest.sql.
  ('institution.list_notification_digests(uuid,text,integer,text,text)'),
  ('collaboration.post_assessment_objection(text,uuid,text,text,uuid)'),
  ('collaboration.student_assessment_objections(text)'), ('collaboration.assessment_objection_window(text)'),
  ('collaboration.teacher_assessment_objections(uuid)'),
  ('collaboration.answer_assessment_objection(uuid,uuid,text,text,uuid)'),
  ('institution.list_revision_notifications(uuid)'), ('institution.list_teacher_candidates()'),
  ('institution.list_teacher_courses()'), ('institution.mark_notice_read(uuid)'),
  ('institution.mark_work_interview_held(text,date)'), ('institution.merlin_package_status(uuid,uuid)'),
  ('institution.preview_roster_import(uuid,text,jsonb)'),
  ('institution.publish_assignment_version(uuid,integer,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,text)'),
  ('institution.publish_faculty_rule_version(text,integer,text,text[],text,boolean)'),
  ('institution.read_mentor_working_style(uuid)'), ('institution.read_notification(uuid)'),
  ('institution.read_teaching_team(uuid)'), ('institution.read_teaching_team_candidates(uuid)'),
  ('institution.read_teaching_team_view(uuid)'), ('institution.remove_student(uuid,uuid)'),
  ('institution.remove_work_interview_question(text,uuid)'), ('institution.replace_course_assistants(uuid,uuid[])'),
  ('institution.replace_teaching_group_members(uuid,uuid,uuid[],uuid[])'),
  ('institution.request_consultation_slot(text,timestamp with time zone)'),
  ('institution.request_consultation_slot_detail(text,timestamp with time zone,text,text,integer,integer)'),
  ('institution.revoke_enrollment_code(uuid)'), ('institution.revoke_teacher_role(uuid)'),
  ('institution.revoke_work_access(uuid)'), ('institution.set_assignment_work_language(uuid,integer,text)'),
  ('institution.set_course_editor(uuid,uuid)'), ('institution.set_course_holder(uuid,uuid)'),
  ('institution.set_mentor_working_style(text)'),
  ('institution.set_team_substitution(uuid,uuid,uuid,timestamp with time zone)'),
  ('institution.set_work_accommodation(uuid,boolean)'),
  ('institution.set_work_interview_appointment(text,uuid,text,timestamp with time zone)'),
  ('institution.set_work_language(uuid,uuid,text)'), ('institution.source_notes(text,uuid,text,uuid,jsonb)'),
  ('app.source_check_subject(text,uuid)'), ('app.record_source_check(text,uuid,text,text)'), ('app.work_source_checks(text)'),
  -- SRV-PDF-CITAC: every relation cell is in 341-source-annotations.sql.
  ('institution.source_annotations(text,uuid,text,uuid,jsonb)'),
  -- SRV-KALENDAR-VEZA: every session, input and token cell is in 343-student-calendar-feed.sql.
  ('institution.calendar_feed_state()'), ('institution.calendar_feed_rotate(bytea)'),
  ('institution.calendar_feed_revoke()'), ('institution.calendar_feed_events(bytea)'),
  -- STE-KAL-1-SRV: every session, input, relation and institution cell is in 511-calendar-feed-courses.sql.
  ('institution.calendar_feed_rotate_courses(bytea,uuid[])'),
  -- SRV-PRAVILA-FAKULTETA: every relation, input and institution cell is in 346-work-rules-choice.sql.
  ('institution.work_rules_choice_of(uuid)'), ('institution.save_work_rules_choice(uuid,text,text)'), ('app.my_lekta_profile()'),
  -- FAK-5-SRV: every session and institution cell is in 494-my-home-org.sql.
  ('app.my_home_org()'),
  -- SRV-RAD-PROFIL-MIGRACIJA: every relation, input and institution cell is in 385-work-profile.sql.
  ('institution.work_profile_of(uuid,uuid)'), ('institution.save_work_profile(uuid,jsonb)'),
  -- POST-SRV-PREDLOSCI-KOMENTARA: every role, relation, input and institution cell is in 351-feedback-snippet.sql.
  ('institution.feedback_snippets()'), ('institution.create_feedback_snippet(text,uuid)'),
  ('institution.update_feedback_snippet(uuid,text,uuid)'), ('institution.delete_feedback_snippet(uuid)'),
  -- SRV-LEKTA-ZAHTJEV-USTANOVE: every role, input and limit cell is in 352-lekta-faculty-request.sql.
  ('institution.submit_lekta_faculty_request(text,text)'), ('institution.lekta_faculty_requests()'),
  -- LM-POPRAVI-SRV: every role, input and faculty cell is in 418-lekta-editor-repair.sql.
  ('institution.set_lekta_editor_repair(text,boolean)'), ('institution.lekta_editor_repairs()'),
  ('institution.my_lekta_editor_repair()'),
  ('institution.student_assignment_differs_from_faculty_rule(uuid)'), ('institution.student_assignments()'),
  -- SRV-MOJI-ZADACI-NAPREDAK: every role, relation and institution cell is in 318-student-assignment-progress.sql.
  ('institution.student_assignment_progress()'),
  -- NF-S-TIM-DOK-SRV-1: every role, relation and institution cell of a team's shared document is in 347-work-team-document.sql.
  ('app.team_document_changes(uuid,uuid)'), ('app.team_document_record_change(uuid,bytea)'),
  -- NF-S-TIM-DOK-SRV-2: every role, relation and institution cell of the evidence of a team's shared
  -- document is in 348-team-document-evidence.sql; app.evidence_visible_keys serves the evidence read policies.
  ('app.team_document_record(uuid,uuid)'), ('app.evidence_visible_keys(text,text)'),
  -- NF-S-TIM-DOK-SRV-2: whether the caller's team still has to start its document; every role, relation
  -- and institution cell is in 442-team-document-start.sql.
  ('app.team_document_not_started(uuid)'),
  -- NF-S-TIM-DOK-SRV-2: the state of a team's work for the caller; every role, relation and
  -- institution cell is in 446-team-work-state.sql.
  ('app.my_team_work_state(uuid)'),
  -- NF-S-TIM-DOK-SRV-3: the caller's own confirmations of a team's submission, in 355-team-submission.sql.
  ('app.my_team_submission_confirmations(uuid)'),
  ('app.my_team_submission_members(uuid)'),
  ('app.recorded_submission_for_receipt(uuid,uuid)'),
  -- NF-S-ARHIVA-SRV: every role, relation and institution cell is in 348-student-archive.sql.
  ('institution.student_archive()'),
  -- SRV-TEMPO-PISANJA-RUTA: every role, relation and institution cell is in 343-writing-pace.sql.
  ('institution.student_writing_pace(uuid)'),
  -- SRV-STU-PLAN: every role, relation and institution cell is in 359-student-task-plan.sql.
  ('institution.student_task_plan(uuid)'), ('institution.set_student_task_plan(uuid,bigint,jsonb)'),
  -- PLAN-MENTORSTVO: every role, relation and institution cell is in 510-task-plan-mentored-work.sql.
  ('institution.student_task_plan_basis(uuid)'),
  -- SRV-ED-PRAVA-STUDENT: every relation and institution cell is in 311-student-reads-faculty-rules.sql.
  ('institution.actor_reads_faculty_rules_as_student()'), ('institution.student_faculty_rule_versions()'),
  -- SRV-ED-ROK-FAKULTETA: every role, relation and institution cell is in 315-faculty-exam-term.sql.
  ('institution.add_faculty_exam_term(text,date,text)'), ('institution.faculty_exam_terms()'),
  ('institution.student_nearest_faculty_exam_term()'), ('institution.withdraw_faculty_exam_term(uuid)'),
  -- SRV-ROK-V2: every role, relation, institution and day cell is in 315-faculty-exam-term.sql.
  ('institution.add_faculty_exam_term_v2(text,date,date,text,text,uuid,text,text)'),
  ('institution.faculty_exam_terms_v2()'), ('institution.student_faculty_exam_terms_v2()'),
  -- SRV-ROK-PRIJEDLOZI: every role, relation and institution cell is in 317-faculty-exam-term-proposal.sql.
  ('institution.load_faculty_exam_term_proposals(text,jsonb)'), ('institution.faculty_exam_term_proposals()'),
  ('institution.confirm_faculty_exam_term_proposal(uuid)'), ('institution.reject_faculty_exam_term_proposal(uuid)'),
  -- SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: every role, relation and institution cell is in 420-course-ductura-rollout.sql.
  ('institution.course_rollouts()'), ('institution.set_course_rollout(uuid,date,date,uuid)'),
  ('institution.clear_course_rollout(uuid)'),
  ('institution.student_enrollments()'),
  ('institution.student_mentored_assignments()'), ('institution.teacher_roles()'),
  ('institution.teachers_without_affiliation()'), ('institution.upcoming_deadlines(integer)'),
  ('institution.withdraw_mentorship_request(uuid)'),
  ('institution.work_accommodation(uuid,uuid)'), ('institution.work_interview_get(text)'),
  -- NF-PRAVEDNOST: every role, relation and institution cell is in 335-work-accommodation-kinds.sql.
  ('institution.work_accommodation_kinds(uuid,uuid)'), ('institution.set_work_accommodation_kinds(uuid,boolean,text[])'),
  ('institution.work_language(uuid,uuid)'), ('settings.read_values(text,uuid)'),
  ('settings.set_value(text,uuid,text,jsonb,jsonb)'),
  -- ED-D-SVRHE-SRV: cells in 322-ai-purpose-reasons.sql.
  ('institution.create_assignment(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,jsonb)'),
  ('institution.create_assignment_with_groups(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,integer,boolean,boolean,boolean,uuid[],text,jsonb)'),
  ('institution.publish_assignment_version(uuid,integer,text,text,text,timestamp with time zone,timestamp with time zone,text,text[],text,boolean,integer,integer,text,jsonb)'),
  -- NF-S-IZVOZ-SVE-SRV: every refusal is above; the accepted request, the limits and the link are in 355-student-data-export-self.sql.
  ('app.request_own_student_data_export(bytea)'),
  -- SRV-ED-1: section 8f refuses every actor of these four (a call that raises is not counted);
  -- the template use, the plan, the step and the task with kind and deadline that succeed are in 356-teacher-editor-server-state.sql.
  ('collaboration.record_comment_template_use(uuid)'),
  ('collaboration.create_revision_plan(text,bigint,jsonb)'),
  ('collaboration.add_revision_plan_step(text,uuid,uuid,text,text,text)'),
  ('collaboration.add_revision_plan_step_with_key(text,uuid,uuid,uuid,text,text,text)'),
  ('collaboration.add_consultation_task_v2(text,uuid,text,text,date)'),
  -- SRV-PREDANO-2: every role, relation, input and institution cell is in 357-teacher-defence-question.sql.
  ('collaboration.create_defence_question(text,text,jsonb)'), ('collaboration.list_defence_questions(text)'),
  -- SRV-PLAN-DORADE: every role, relation, input and institution cell is in 364-collaboration-revision-plan-marks.sql.
  ('collaboration.create_marked_revision_plan(text,bigint,jsonb)'), ('collaboration.list_revision_plan_marks(text)'),
  ('collaboration.list_revision_plan_reviews(text)'), ('collaboration.request_revision_plan_review(text,uuid,text)'),
  -- TIM-ROK-IZNIMKA-SRV: every role, relation, team, input and institution cell is in 356-team-deadline-grant.sql.
  ('institution.grant_team_deadline(uuid,uuid,text,timestamp with time zone,text)'), ('institution.team_deadline_grants(uuid)'),
  -- NTE-KLG-1-SRV: the course teacher, the owner, a classmate, another institution and no session in 415-teacher-course-work-activity.sql.
  ('app.assignment_work_activity(uuid)'),
  -- ED-PAPIR-WORD-SRV: the student, the teacher, a classmate, another institution, bad ids and no session in 416-work-export-format.sql.
  ('app.work_export_format(text)'),
  -- FAK-4-SRV: the student, the teacher, a mentor, a team, a classmate, another institution, bad ids and no session in 566-work-chosen-citation-style.sql.
  ('app.work_chosen_citation_style(text,uuid)'), ('app.set_work_citation_style(text,text)'),
  -- ED-POCETNI-PAPIR-SRV: every role, relation, input and institution cell is in 417-assignment-title-page.sql.
  ('app.read_assignment_title_page(uuid)'),
  -- ANON-OCJENJIVANJE-SRV: every role, relation, state, input and institution cell is in 420-anonymous-grading.sql.
  ('collaboration.anonymous_grading_state(uuid)'), ('collaboration.set_anonymous_grading(uuid,boolean)'),
  ('collaboration.reveal_anonymous_grading(uuid)'), ('collaboration.anonymous_grading_hides(uuid)'),
  ('collaboration.anonymous_grading_works_started(uuid)'),
  -- ARH-S8c: every role, relation, state and input cell is in 428-anonymous-grading-label.sql.
  ('collaboration.anonymous_grading_shown_ids(uuid,uuid[])'), ('collaboration.anonymous_grading_student(uuid,uuid)'),
  -- ARH-S8c: every role, relation, state and input cell is in 431-anonymous-work-label.sql.
  ('collaboration.anonymous_work_shown_ids(uuid,text[])'), ('collaboration.anonymous_work_of_label(uuid)'),
  -- ARH-S8c-3b: every role, relation, state and input cell is in 433-work-ref.sql.
  ('collaboration.resolve_work_ref(text)'), ('collaboration.resolve_student_ref(uuid,uuid)'),
  ('collaboration.shown_work_refs(text[])'), ('collaboration.shown_student_refs(uuid,uuid[])'),
  -- ARH-S8c-3c: every cell is in 434-work-refs-hide.sql.
  ('collaboration.work_refs_hide(uuid)'),
  ('collaboration.shown_submission_refs(uuid,uuid[])'), ('collaboration.resolve_submission_ref(text,uuid)'),
  -- ARH-S8b: every teacher's relation, a student, another course and no session in 435-work-relation-on-reads.sql.
  ('institution.actor_open_work_keys()'),
  -- NTE-PLO-1-SRV: the teacher, another teacher, another institution, the students, an unconfirmed teacher and no session in 428-teacher-pending-summary.sql.
  ('app.teacher_pending_works()'), ('institution.teacher_pending_deadline_requests()'), ('app.teacher_pending_questions()');
-- What the application may execute and this file has not called; public is
-- pgTAP's schema and holds no function of the migrations.
CREATE TEMP VIEW rpc_without_row AS
  SELECT p.oid::regprocedure::text AS fn FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'public') AND n.nspname NOT LIKE 'pg\_%'
     AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
     AND coalesce(pg_stat_get_xact_function_calls(p.oid), 0) = 0
     AND p.oid::regprocedure::text NOT IN (SELECT fn FROM rpc_elsewhere);
-- Negative control: an RPC granted to the application inside this
-- transaction and never called is found, then dropped.
CREATE FUNCTION app.f4s_pristup_probe() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$ SELECT 1 $$;
GRANT EXECUTE ON FUNCTION app.f4s_pristup_probe() TO ductus_app;
SELECT results_eq($$ SELECT fn FROM pg_temp.rpc_without_row WHERE fn LIKE 'app.f4s\_%' $$,
  ARRAY['app.f4s_pristup_probe()'], 'F4S-PRISTUP: a new RPC of the application with no row is found');
DROP FUNCTION app.f4s_pristup_probe();
SELECT is_empty($$ SELECT fn FROM pg_temp.rpc_without_row ORDER BY fn $$,
  'F4S-PRISTUP: every function the application may execute has a row in this matrix');
SELECT is_empty(
  $$ SELECT e.fn FROM rpc_elsewhere e
      WHERE to_regprocedure(e.fn) IS NULL
         OR NOT has_function_privilege('ductus_app', to_regprocedure(e.fn), 'EXECUTE')
         OR coalesce(pg_stat_get_xact_function_calls(to_regprocedure(e.fn)), 0) > 0 $$,
  'F4S-PRISTUP: the list of rows elsewhere names only functions the application executes and this file does not call');

SELECT * FROM finish();
ROLLBACK;
