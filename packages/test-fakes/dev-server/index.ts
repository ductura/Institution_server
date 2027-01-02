// The dev fake server (Ductus#2028): every route of /api/v1 from the contract,
// with in-memory state, for building the web without the server's handlers.
// Local development and tests only (D-09): loading it elsewhere throws.
import "../guard/index.ts";

import type { Operations } from "../../contracts/index.ts";
import {
  hasListedSources,
  highlightsOf,
  printOptionsOf,
  uncitedOf,
} from "../../../server/downloads/index.ts";
import { ACCOUNT_HANDLERS } from "./account-routes.ts";
import { ASSISTANT_HANDLERS } from "./assistant-routes.ts";
import { STATEMENT_HANDLERS } from "./statement-routes.ts";
import { ATTACHMENT_HANDLERS } from "./attachment-routes.ts";
import { RESEARCH_ATTACHMENT_HANDLERS } from "./research-attachment-routes.ts";
import { WORK_DRAWING_HANDLERS } from "./work-drawing-routes.ts";
import { WORK_PROFILE_HANDLERS } from "./work-profile-routes.ts";
import { COLLABORATION_HANDLERS } from "./collaboration-routes.ts";
import { CONSULTATION_SLOT_HANDLERS } from "./consultation-slots.ts";
import { WORK_INTERVIEW_HANDLERS } from "./work-interview.ts";
import { MENTORSHIP_REQUEST_HANDLERS } from "./mentorship-requests.ts";
import { MENTORSHIP_CONSULTATION_HANDLERS } from "./mentorship-consultation-routes.ts";
import { KEY_DATES_HANDLERS } from "./key-dates.ts";
import { MENTORSHIP_ASSIGNMENT_HANDLERS } from "./mentorship-assignment.ts";
import { TEACHING_TEAM_HANDLERS } from "./teaching-team-routes.ts";
import { WORK_TEAM_HANDLERS } from "./work-team-routes.ts";
import { successBody } from "./contract.ts";
import { EVIDENCE_HANDLERS } from "./evidence-routes.ts";
import { COURSE_SETUP_HANDLERS } from "./course-setup-routes.ts";
import { ROSTER_IMPORT_HANDLERS } from "./roster-import-routes.ts";
import { TEACHER_IMPORT_HANDLERS } from "./teacher-import-routes.ts";
import { ISVU_SOURCE_HANDLERS } from "./isvu-source-routes.ts";
import { INSTITUTION_HANDLERS } from "./institution-routes.ts";
import { SETTINGS_HANDLERS } from "./settings-routes.ts";
import { STUDENT_HANDLERS } from "./student-routes.ts";
import { STUDENT_WORK_HANDLERS } from "./student-work-routes.ts";
import { SOURCE_CHECK_HANDLERS } from "./source-check-routes.ts";
import { SOURCE_NOTE_HANDLERS } from "./source-notebook-routes.ts";
import { SOURCE_ANNOTATION_HANDLERS } from "./source-annotation-routes.ts";
import { TEACHER_HANDLERS } from "./teacher-routes.ts";
import { COMMENTS_HANDLERS } from "./comments-routes.ts";
import { TEACHER_DEFENCE_QUESTIONS_HANDLERS } from "./teacher-defence-questions-routes.ts";
import { WORK_DEFENCE_HANDLERS } from "./work-defence-routes.ts";
import { STUDIO_MENTORING_HANDLERS } from "./studio-mentoring-routes.ts";
import { TEACHER_NOTES_HANDLERS } from "./teacher-notes-routes.ts";
import { MESSAGES_HANDLERS } from "./messages-routes.ts";
import { MENTORSHIP_FOLLOW_HANDLERS } from "./mentorship-follow-routes.ts";
import { WORK_PLAN_HANDLERS } from "./work-plan-routes.ts";
import { SELF_NOTE_SEALED_HANDLERS } from "./self-note-sealed-routes.ts";
import { NOTIFICATION_ARCHIVE_HANDLERS } from "./notification-archive-routes.ts";
import { NOTIFICATION_HANDLERS } from "./notification-routes.ts";
import { DIRECT_EDIT_HANDLERS } from "./direct-edit-routes.ts";
import { CLOUD_IMPORT_HANDLERS } from "./cloud-import-routes.ts";
import { GDOCS_HANDLERS } from "./gdocs-routes.ts";
import { PUSH_HANDLERS } from "./push-routes.ts";
import { IMPORT_HANDLERS } from "./import-routes.ts";
import { MILESTONE_VERSION_HANDLERS } from "./milestone-version-routes.ts";
import { ASSIGNMENT_COPY_HANDLERS } from "./assignment-copy-routes.ts";
import { COURSE_COPY_HANDLERS } from "./course-copy-routes.ts";
import { COURSE_OPENINGS_HANDLERS } from "./course-openings-routes.ts";
import { COURSE_UNIT_HANDLERS } from "./course-unit-routes.ts";
import { YEAR_OPENINGS_HANDLERS } from "./year-openings-routes.ts";
import { CONSULTATION_HANDLERS } from "./consultation-routes.ts";
import { EVENT_DISPUTE_HANDLERS } from "./event-dispute-routes.ts";
import { EVENT_EXPLANATION_HANDLERS } from "./event-explanation-routes.ts";
import { ORIGIN_HANDLERS } from "./origin-routes.ts";
import { PRACTICE_HANDLERS } from "./practice-routes.ts";
import { ANALYSIS_HANDLERS } from "./analysis-routes.ts";
import { PEER_REVIEW_HANDLERS } from "./peer-review-routes.ts";
import { QUALITATIVE_CODES_HANDLERS } from "./qualitative-codes-routes.ts";
import { AI_TRANSFER_HANDLERS } from "./ai-transfer-routes.ts";
import { ASSISTANT_MATCH_HANDLERS } from "./assistant-match-routes.ts";
import { REPORT_EXCLUSION_HANDLERS } from "./report-exclusion-routes.ts";
import { SIMILARITY_HANDLERS } from "./similarity-routes.ts";
import { LTI13_HANDLERS } from "./lti13-routes.ts";
import { COURSE_ANALYTICS_HANDLERS } from "./course-analytics-routes.ts";
import { INPUT_RHYTHM_HANDLERS } from "./input-rhythm-routes.ts";
import { AI_RECORD_HANDLERS } from "./ai-record-routes.ts";
import { RHYTHM_UNIT_HANDLERS } from "./rhythm-unit-routes.ts";
import { AUTOTYPER_FLAG_HANDLERS } from "./autotyper-flag-routes.ts";
import { REVIEW_FLAGS_HANDLERS } from "./review-flags-routes.ts";
import { SENTENCE_ROLES_HANDLERS } from "./sentence-roles-routes.ts";
import { HRCAK_SEARCH_HANDLERS } from "./hrcak-search-routes.ts";
import { FACULTY_THRESHOLD_HANDLERS } from "./faculty-threshold-routes.ts";
import { TEACHER_SOURCE_HANDLERS } from "./teacher-source-routes.ts";
import { MILESTONE_HANDLERS } from "./milestone-routes.ts";
import { ASSIGNMENT_RUBRIC_HANDLERS } from "./assignment-rubric-routes.ts";
import { TASK_PLAN_HANDLERS } from "./task-plan-routes.ts";
import { WRITING_PACE_HANDLERS } from "./writing-pace-routes.ts";
import { ASSIGNMENT_MILESTONES_HANDLERS } from "./assignment-milestones-routes.ts";
import { ASSIGNMENT_CODE_TESTS_HANDLERS } from "./assignment-code-tests-routes.ts";
import { QUESTIONNAIRE_HANDLERS } from "./questionnaire-routes.ts";
import { WORK_RUBRIC_HANDLERS } from "./work-rubric-routes.ts";
import { CHANGE_CRITERIA_HANDLERS } from "./change-criteria-routes.ts";
import { MILESTONE_TEMPLATE_HANDLERS } from "./milestone-template-routes.ts";
import { WORK_TEMPLATE_HANDLERS } from "./work-template-routes.ts";
import { ASSIGNMENT_TEMPLATE_HANDLERS } from "./assignment-template-routes.ts";
import { ASSIGNMENT_TITLE_PAGE_HANDLERS } from "./assignment-title-page-routes.ts";
import { ANONYMOUS_GRADING_HANDLERS } from "./anonymous-grading-routes.ts";
import { FORMAT_RULES_HANDLERS } from "./format-rules-routes.ts";
import { RETURN_FOR_REVISION_HANDLERS } from "./return-for-revision-routes.ts";
import { SUBMISSION_CONTENTS_HANDLERS } from "./submission-contents-routes.ts";
import { SUBMISSION_REFLECTION_HANDLERS } from "./submission-reflections-routes.ts";
import { SUBMISSION_WITHDRAWAL_HANDLERS } from "./submission-withdrawal-routes.ts";
import { DECLARATION_REQUIRED_HANDLERS } from "./declaration-required-routes.ts";
import { PROFILE_TOOLS_HANDLERS } from "./profile-tools-routes.ts";
import { ADDIN_LINK_HANDLERS } from "./addin-link-routes.ts";
import { COURSE_PAGE_HANDLERS } from "./course-page-routes.ts";
import { TEACHER_COURSE_PASSING_RULES_HANDLERS } from "./teacher-course-passing-rules-routes.ts";
import { COURSE_SYLLABUS_HANDLERS } from "./course-syllabus-routes.ts";
import { COURSE_WEEKLY_PLAN_HANDLERS } from "./course-weekly-plan-routes.ts";
import { COURSE_ANNOUNCEMENT_HANDLERS } from "./course-announcements-routes.ts";
import { CONVERSATION_HANDLERS } from "./conversations-routes.ts";
import { ASSESSMENT_OBJECTION_HANDLERS } from "./assessment-objection-routes.ts";
import { RETENTION_WARNING_HANDLERS } from "./retention-warning-routes.ts";
import { DEADLINE_REQUEST_NOTIFICATION_HANDLERS } from "./deadline-request-notification-routes.ts";
import { RUBRIC_CHANGE_NOTIFICATION_HANDLERS } from "./rubric-change-notification-routes.ts";
import { GRADE_NOTIFICATION_HANDLERS } from "./grade-notification-routes.ts";
import { INSTITUTION_ANNOUNCEMENT_HANDLERS } from "./institution-announcement-routes.ts";
import { NOTIFICATION_DIGEST_HANDLERS } from "./notification-digest-routes.ts";
import { EVIDENCE_LOG_HANDLERS } from "./evidence-log-routes.ts";
import { WORK_ACCOMMODATION_HANDLERS } from "./work-accommodation-routes.ts";
import { DECLARATION_QUESTION_HANDLERS } from "./declaration-question-routes.ts";
import { DEADLINE_REQUEST_HANDLERS } from "./deadline-request-routes.ts";
import { TEACHER_BULK_HANDLERS } from "./teacher-bulk-routes.ts";
import { DEADLINE_WINDOW_HANDLERS } from "./deadline-window-routes.ts";
import { LATE_RULE_HANDLERS } from "./late-rule-routes.ts";
import { OWN_REUSE_HANDLERS } from "./own-reuse-routes.ts";
import { SOURCE_RULE_HANDLERS } from "./source-rule-routes.ts";
import { LATE_SUBMISSION_HANDLERS } from "./late-submission-routes.ts";
import { COURSE_ASSISTANT_HANDLERS } from "./course-assistant-routes.ts";
import { PRACTICE_FEEDBACK_HANDLERS } from "./practice-feedback-routes.ts";
import { INTERVIEW_QUESTION_SUGGESTION_HANDLERS } from "./interview-question-suggestions-routes.ts";
import { UPCOMING_DEADLINES_HANDLERS } from "./upcoming-deadlines-routes.ts";
import { CALENDAR_FEED_HANDLERS } from "./calendar-feed-routes.ts";
import { PROFILE_SESSIONS_HANDLERS } from "./profile-sessions-routes.ts";
import { DEADLINE_CALENDAR_HANDLERS } from "./deadline-calendar-routes.ts";
import { PENDING_SUMMARY_HANDLERS } from "./pending-summary-routes.ts";
import { QUALITATIVE_MATERIALS_HANDLERS } from "./qualitative-materials-routes.ts";
import { QUALITATIVE_SEGMENTS_HANDLERS } from "./qualitative-segments-routes.ts";
import { OPS_HANDLERS } from "./ops-routes.ts";
import { NETWORK_TOOLS_HANDLERS } from "./network-tools-routes.ts";
import { FEEDBACK_SNIPPET_HANDLERS } from "./feedback-snippets-routes.ts";
import { TEACHER_EDITOR_HANDLERS } from "./teacher-editor-routes.ts";
import { LEKTA_FACULTY_REQUEST_HANDLERS } from "./lekta-faculty-requests-routes.ts";
import { LEKTA_EDITOR_REPAIR_HANDLERS } from "./lekta-editor-repair-routes.ts";
import { PRIVATE_NOTE_HANDLERS } from "./private-notes-routes.ts";
import { STUDIO_EXCHANGE_HANDLERS } from "./studio-exchange-routes.ts";
import { STUDIO_ASSESSMENT_HANDLERS } from "./studio-assessment-routes.ts";
import { TEACHER_STUDIO_HANDLERS } from "./teacher-studio-routes.ts";
import { STUDENT_STUDIO_HANDLERS } from "./student-studio-routes.ts";
import { REVISION_PLAN_MARK_HANDLERS } from "./revision-plan-marks-routes.ts";
import { TEXT_NOTE_HANDLERS } from "./text-notes-routes.ts";
import { APP_ADMIN_HANDLERS } from "./app-admin-routes.ts";
import { INFRASTRUCTURE_PERMISSION_HANDLERS } from "./infrastructure-permission-routes.ts";
import { INSTITUTION_EXIT_HANDLERS } from "./institution-exit-routes.ts";
import { INSTITUTION_ONBOARDING_HANDLERS } from "./institution-onboarding-routes.ts";
import { OPS_ALARM_BOARD_HANDLERS } from "./ops-alarm-board-routes.ts";
import { OPERATOR_ACTIONS_HANDLERS } from "./operator-actions-routes.ts";
import { INFRASTRUCTURE_METRICS_HANDLERS } from "./infrastructure-metrics-routes.ts";
import { PROBLEM_REPORT_OPERATOR_HANDLERS } from "./problem-report-operator-routes.ts";
import { SUPPORT_INBOX_HANDLERS } from "./support-inbox-routes.ts";
import { RETENTION_HANDLERS } from "./retention-routes.ts";
import { LEGAL_HOLD_HANDLERS } from "./legal-hold-routes.ts";
import { LEGAL_ADDENDUM_HANDLERS } from "./legal-addendum-routes.ts";
import { STUDENT_DATA_EXPORT_HANDLERS } from "./student-data-export-routes.ts";
import { MY_DATA_EXPORT_HANDLERS } from "./my-data-export-routes.ts";
import { COURSE_ROLLOUT_HANDLERS } from "./course-rollout-routes.ts";
import { FACULTY_EXAM_TERM_HANDLERS } from "./faculty-exam-term-routes.ts";
import { FACULTY_EXAM_TERM_PROPOSAL_HANDLERS } from "./faculty-exam-term-proposal-routes.ts";
import { FACULTY_RULE_HANDLERS } from "./faculty-rule-routes.ts";
import { ASSISTANT_SETTING_HANDLERS } from "./assistant-setting-routes.ts";
import { TEACHER_SECOND_FACTOR_HANDLERS } from "./teacher-second-factor-routes.ts";
import { AI_LEVEL_HANDLERS } from "./ai-level-routes.ts";
import { INSTITUTION_BRANDING_HANDLERS } from "./institution-branding-routes.ts";
import { PROFILE_PHOTO_HANDLERS } from "./profile-photo-routes.ts";
import { INSTITUTION_CONFIG_HANDLERS } from "./institution-config-routes.ts";
import { ACCESS_LOG_HANDLERS } from "./access-log-routes.ts";
import { MENTOR_NOTES_HANDLERS } from "./mentor-notes.ts";
import { MENTOR_WORKING_STYLE_HANDLERS } from "./mentor-working-style.ts";
import { MENTORSHIP_TRANSFER_HANDLERS } from "./mentorship-transfer-routes.ts";
import { PERSON_OFFBOARDING_HANDLERS } from "./person-offboarding-routes.ts";
import { INSTITUTION_USERS_HANDLERS } from "./institution-users-routes.ts";
import { INSTITUTION_APPOINTMENT_HANDLERS } from "./institution-appointments-routes.ts";
import { ROLE_EXPIRY_HANDLERS } from "./role-expiry-routes.ts";
import { STUDY_CONFIRMATION_HANDLERS } from "./study-confirmation-routes.ts";
import { MENTOR_SUBSTITUTION_HANDLERS } from "./mentor-substitution-routes.ts";
import { THESIS_HANDLERS } from "./thesis-routes.ts";
import { THESIS_TOPIC_HANDLERS } from "./thesis-topic-routes.ts";
import { REPOSITORY_DETAILS_HANDLERS } from "./repository-details-routes.ts";
import { REPOSITORY_PACKAGE_HANDLERS } from "./repository-package-routes.ts";
import { THESIS_COMMITTEE_HANDLERS } from "./thesis-committee-routes.ts";
import { THESIS_OVERVIEW_HANDLERS } from "./thesis-overview-routes.ts";
import { VERSIONS_HANDLERS } from "./versions-routes.ts";
import { WORK_EXPORT_HANDLERS } from "./work-export-routes.ts";
import { PORTABLE_RECORD_HANDLERS } from "./portable-record-routes.ts";
import { SUBMISSION_PACKAGE_HANDLERS } from "./submission-package-routes.ts";
import { SUBMISSIONS_BULK_HANDLERS } from "./submissions-bulk-routes.ts";
import { DICTATION_HANDLERS } from "./dictation-routes.ts";
import { VOICE_COMMENT_HANDLERS } from "./voice-comment-routes.ts";
import type { Handlers } from "./server.ts";
import { WORK_CONCLUSION_HANDLERS } from "./work-conclusion-routes.ts";
import { WORK_DELETION_HANDLERS } from "./work-deletion-routes.ts";

type SourceLookupBody = Operations["sources.lookup.post"]["success"]["body"];
type SourceSearchBody = Operations["sources.search.post"]["success"]["body"];
type CitationVerifyBody = Operations["citations.verify-existence.get"]["success"]["body"];
type CitationEnrichBody = Operations["citations.enrich.get"]["success"]["body"];
type PublicVerificationBody = Operations["public.verification.post"]["success"]["body"];

export {
  answerDev,
  createDevServer,
  DELAY_HEADER,
  DELAY_PARAM,
  ERROR_HEADER,
  ERROR_PARAM,
  MAX_DELAY_MS,
  SESSION_COOKIE,
  type Context,
  type DevRequest,
  type Handlers,
  type Reply,
} from "./server.ts";
export { DEFAULT_PORT, devServerPort } from "./port.ts";
export {
  ACCOUNT_KEYS,
  CODES,
  createState,
  devWorkSchema,
  EMPTY_DOCUMENT,
  EMPTY_DOCUMENT_V3,
  IDS,
  INSTITUTION,
  type AccountKey,
  type State,
  type WorkSchema,
} from "./state.ts";

/**
 * The answer of every route of the contract, by operation id.
 * coverage.test.ts fails for a route of ROUTE_TABLE without one.
 */
export const DEV_HANDLERS: Handlers = {
  ...ATTACHMENT_HANDLERS,
  ...RESEARCH_ATTACHMENT_HANDLERS,
  // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
  ...WORK_DRAWING_HANDLERS,
  ...WORK_PROFILE_HANDLERS,
  ...ACCOUNT_HANDLERS,
  ...INSTITUTION_HANDLERS,
  ...COURSE_SETUP_HANDLERS,
  ...ROSTER_IMPORT_HANDLERS,
  ...TEACHER_IMPORT_HANDLERS,
  ...ISVU_SOURCE_HANDLERS,
  ...STUDENT_HANDLERS,
  ...STUDENT_WORK_HANDLERS,
  ...SOURCE_NOTE_HANDLERS,
  ...SOURCE_CHECK_HANDLERS,
  ...SOURCE_ANNOTATION_HANDLERS,
  ...TEACHER_HANDLERS,
  ...SETTINGS_HANDLERS,
  ...EVIDENCE_HANDLERS,
  ...COLLABORATION_HANDLERS,
  ...CONSULTATION_SLOT_HANDLERS,
  ...WORK_INTERVIEW_HANDLERS,
  ...MENTORSHIP_REQUEST_HANDLERS,
  ...MENTORSHIP_CONSULTATION_HANDLERS,
  ...KEY_DATES_HANDLERS,
  ...MENTORSHIP_ASSIGNMENT_HANDLERS,
  ...TEACHING_TEAM_HANDLERS,
  ...WORK_TEAM_HANDLERS,
  ...MENTOR_NOTES_HANDLERS,
  ...MENTOR_WORKING_STYLE_HANDLERS,
  ...MENTORSHIP_TRANSFER_HANDLERS,
  ...PERSON_OFFBOARDING_HANDLERS,
  ...INSTITUTION_USERS_HANDLERS,
  ...INSTITUTION_APPOINTMENT_HANDLERS,
  ...ROLE_EXPIRY_HANDLERS,
  ...STUDY_CONFIRMATION_HANDLERS,
  ...MENTOR_SUBSTITUTION_HANDLERS,
  ...PRACTICE_HANDLERS,
  ...PEER_REVIEW_HANDLERS,
  ...QUALITATIVE_CODES_HANDLERS,
  ...ANALYSIS_HANDLERS,
  ...THESIS_HANDLERS,
  ...THESIS_TOPIC_HANDLERS,
  ...REPOSITORY_DETAILS_HANDLERS,
  ...THESIS_COMMITTEE_HANDLERS,
  ...REPOSITORY_PACKAGE_HANDLERS,
  ...THESIS_OVERVIEW_HANDLERS,
  ...ASSISTANT_HANDLERS,
  ...STATEMENT_HANDLERS,
  ...VERSIONS_HANDLERS,
  ...WORK_EXPORT_HANDLERS,
  ...PORTABLE_RECORD_HANDLERS,
  ...SUBMISSION_PACKAGE_HANDLERS,
  ...SUBMISSIONS_BULK_HANDLERS,
  ...MESSAGES_HANDLERS,
  ...DICTATION_HANDLERS,
  ...VOICE_COMMENT_HANDLERS,
  ...MENTORSHIP_FOLLOW_HANDLERS,
  ...WORK_PLAN_HANDLERS,
  ...SELF_NOTE_SEALED_HANDLERS,
  ...NOTIFICATION_HANDLERS,
  ...NOTIFICATION_ARCHIVE_HANDLERS,
  ...COMMENTS_HANDLERS,
  ...TEACHER_NOTES_HANDLERS,
  ...TEACHER_DEFENCE_QUESTIONS_HANDLERS,
  ...WORK_DEFENCE_HANDLERS,
  ...STUDIO_MENTORING_HANDLERS,
  ...DIRECT_EDIT_HANDLERS,
  ...IMPORT_HANDLERS,
  ...MILESTONE_VERSION_HANDLERS,
  ...CLOUD_IMPORT_HANDLERS,
  ...GDOCS_HANDLERS,
  ...WORK_CONCLUSION_HANDLERS,
  ...PUSH_HANDLERS,
  ...ASSIGNMENT_COPY_HANDLERS,
  ...COURSE_COPY_HANDLERS,
  ...COURSE_OPENINGS_HANDLERS,
  ...COURSE_UNIT_HANDLERS,
  ...YEAR_OPENINGS_HANDLERS,
  ...CONSULTATION_HANDLERS,
  ...EVENT_DISPUTE_HANDLERS,
  ...EVENT_EXPLANATION_HANDLERS,
  ...ORIGIN_HANDLERS,
  ...ASSISTANT_MATCH_HANDLERS,
  ...REPORT_EXCLUSION_HANDLERS,
  ...SIMILARITY_HANDLERS,
  ...LTI13_HANDLERS,
  ...AI_TRANSFER_HANDLERS,
  ...INPUT_RHYTHM_HANDLERS,
  ...COURSE_ANALYTICS_HANDLERS,
  ...RHYTHM_UNIT_HANDLERS,
  ...AI_RECORD_HANDLERS,
  ...AUTOTYPER_FLAG_HANDLERS,
  ...REVIEW_FLAGS_HANDLERS,
  ...SENTENCE_ROLES_HANDLERS,
  ...HRCAK_SEARCH_HANDLERS,
  ...FACULTY_THRESHOLD_HANDLERS,
  ...TEACHER_SOURCE_HANDLERS,
  ...MILESTONE_HANDLERS,
  ...MILESTONE_TEMPLATE_HANDLERS,
  ...ASSIGNMENT_RUBRIC_HANDLERS,
  ...WRITING_PACE_HANDLERS,
  ...TASK_PLAN_HANDLERS,
  ...ASSIGNMENT_MILESTONES_HANDLERS,
  ...ASSIGNMENT_CODE_TESTS_HANDLERS,
  ...QUESTIONNAIRE_HANDLERS,
  ...WORK_RUBRIC_HANDLERS,
  ...CHANGE_CRITERIA_HANDLERS,
  ...WORK_TEMPLATE_HANDLERS,
  ...ASSIGNMENT_TEMPLATE_HANDLERS,
  ...ASSIGNMENT_TITLE_PAGE_HANDLERS,
  ...ANONYMOUS_GRADING_HANDLERS,
  ...FORMAT_RULES_HANDLERS,
  ...RETURN_FOR_REVISION_HANDLERS,
  ...SUBMISSION_WITHDRAWAL_HANDLERS,
  ...DECLARATION_REQUIRED_HANDLERS,
  ...PROFILE_TOOLS_HANDLERS,
  ...ADDIN_LINK_HANDLERS,
  ...COURSE_PAGE_HANDLERS,
  ...TEACHER_COURSE_PASSING_RULES_HANDLERS,
  ...COURSE_SYLLABUS_HANDLERS,
  ...COURSE_WEEKLY_PLAN_HANDLERS,
  ...COURSE_ANNOUNCEMENT_HANDLERS,
  ...CONVERSATION_HANDLERS,
  ...ASSESSMENT_OBJECTION_HANDLERS,
  ...RETENTION_WARNING_HANDLERS,
  ...DEADLINE_REQUEST_NOTIFICATION_HANDLERS,
  ...RUBRIC_CHANGE_NOTIFICATION_HANDLERS,
  ...GRADE_NOTIFICATION_HANDLERS,
  ...INSTITUTION_ANNOUNCEMENT_HANDLERS,
  ...NOTIFICATION_DIGEST_HANDLERS,
  ...EVIDENCE_LOG_HANDLERS,
  ...WORK_ACCOMMODATION_HANDLERS,
  ...DECLARATION_QUESTION_HANDLERS,
  ...LATE_SUBMISSION_HANDLERS,
  ...LATE_RULE_HANDLERS,
  ...DEADLINE_WINDOW_HANDLERS,
  ...SOURCE_RULE_HANDLERS,
  ...OWN_REUSE_HANDLERS,
  ...SUBMISSION_CONTENTS_HANDLERS,
  ...SUBMISSION_REFLECTION_HANDLERS,
  // NF-S-PRODULJ-SRV: a student's request for a longer deadline or a late submission.
  ...DEADLINE_REQUEST_HANDLERS,
  // NF-N-SKUPNO-SRV: the teacher acts on several students or works of an assignment at once.
  ...TEACHER_BULK_HANDLERS,
  ...COURSE_ASSISTANT_HANDLERS,
  ...PRACTICE_FEEDBACK_HANDLERS,
  ...INTERVIEW_QUESTION_SUGGESTION_HANDLERS,
  ...UPCOMING_DEADLINES_HANDLERS,
  ...CALENDAR_FEED_HANDLERS,
  // POST-SRV-MOJE-SESIJE: the own sessions of the signed-in person.
  ...PROFILE_SESSIONS_HANDLERS,
  ...DEADLINE_CALENDAR_HANDLERS,
  ...PENDING_SUMMARY_HANDLERS,
  ...QUALITATIVE_MATERIALS_HANDLERS,
  ...QUALITATIVE_SEGMENTS_HANDLERS,
  ...OPS_HANDLERS,
  ...SUPPORT_INBOX_HANDLERS,
  ...PROBLEM_REPORT_OPERATOR_HANDLERS,
  ...NETWORK_TOOLS_HANDLERS,
  ...INFRASTRUCTURE_PERMISSION_HANDLERS,
  ...INSTITUTION_EXIT_HANDLERS,
  ...APP_ADMIN_HANDLERS,
  ...FEEDBACK_SNIPPET_HANDLERS,
  ...TEACHER_EDITOR_HANDLERS,
  ...LEKTA_FACULTY_REQUEST_HANDLERS,
  ...LEKTA_EDITOR_REPAIR_HANDLERS,
  ...PRIVATE_NOTE_HANDLERS,
  ...STUDIO_EXCHANGE_HANDLERS,
  ...STUDIO_ASSESSMENT_HANDLERS,
  ...TEACHER_STUDIO_HANDLERS,
  ...STUDENT_STUDIO_HANDLERS,
  ...REVISION_PLAN_MARK_HANDLERS,
  ...TEXT_NOTE_HANDLERS,
  ...INSTITUTION_ONBOARDING_HANDLERS,
  ...OPS_ALARM_BOARD_HANDLERS,
  ...OPERATOR_ACTIONS_HANDLERS,
  ...INFRASTRUCTURE_METRICS_HANDLERS,
  ...RETENTION_HANDLERS,
  ...LEGAL_HOLD_HANDLERS,
  ...WORK_DELETION_HANDLERS,
  ...LEGAL_ADDENDUM_HANDLERS,
  ...STUDENT_DATA_EXPORT_HANDLERS,
  ...MY_DATA_EXPORT_HANDLERS,
  ...FACULTY_RULE_HANDLERS,
  ...FACULTY_EXAM_TERM_HANDLERS,
  ...COURSE_ROLLOUT_HANDLERS,
  ...FACULTY_EXAM_TERM_PROPOSAL_HANDLERS,
  ...ASSISTANT_SETTING_HANDLERS,
  ...TEACHER_SECOND_FACTOR_HANDLERS,
  ...AI_LEVEL_HANDLERS,
  ...INSTITUTION_CONFIG_HANDLERS,
  ...INSTITUTION_BRANDING_HANDLERS,
  ...PROFILE_PHOTO_HANDLERS,
  ...ACCESS_LOG_HANDLERS,
  "work.export-pdf.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.assignmentId === params.assignmentId && item.documentId === params.documentId,
    );
    if (work === undefined) return { error: "not_found" };
    const mentorsWork =
      account.roles.includes("teacher") &&
      state.mentorships.some(
        (item) =>
          item.assignmentId === work.assignmentId &&
          item.documentId === work.documentId &&
          item.mentorId === account.id,
      );
    if (work.studentId !== account.id && !mentorsWork) return { error: "not_found" };
    return {
      status: 200,
      body: successBody(
        "work.export-pdf.get",
      ) as Operations["work.export-pdf.get"]["success"]["body"],
    };
  },
  // ED-POB-106: the same invented PDF, once the sources asked for are ones of the work.
  "work.export-pdf-with-uncited.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.assignmentId === params.assignmentId && item.documentId === params.documentId,
    );
    if (work === undefined) return { error: "not_found" };
    const mentorsWork =
      account.roles.includes("teacher") &&
      state.mentorships.some(
        (item) =>
          item.assignmentId === work.assignmentId &&
          item.documentId === work.documentId &&
          item.mentorId === account.id,
      );
    if (work.studentId !== account.id && !mentorsWork) return { error: "not_found" };
    const uncited = uncitedOf(new URLSearchParams(query));
    const text = Buffer.from(work.document, "base64").toString("utf8");
    if (uncited === "invalid" || !hasListedSources(text, uncited))
      return { error: "invalid_input" };
    return {
      status: 200,
      body: successBody(
        "work.export-pdf-with-uncited.get",
      ) as Operations["work.export-pdf-with-uncited.get"]["success"]["body"],
    };
  },
  // ED-POB-115: the same invented PDF with the student's choices.
  "work.export-pdf-choice.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.assignmentId === params.assignmentId && item.documentId === params.documentId,
    );
    if (work === undefined) return { error: "not_found" };
    const mentorsWork =
      account.roles.includes("teacher") &&
      state.mentorships.some(
        (item) =>
          item.assignmentId === work.assignmentId &&
          item.documentId === work.documentId &&
          item.mentorId === account.id,
      );
    if (work.studentId !== account.id && !mentorsWork) return { error: "not_found" };
    const asked = new URLSearchParams(query);
    const uncited = asked.has("uncited") ? uncitedOf(asked) : undefined;
    const text = Buffer.from(work.document, "base64").toString("utf8");
    if (
      highlightsOf(asked) === "invalid" ||
      uncited === "invalid" ||
      !hasListedSources(text, uncited)
    )
      return { error: "invalid_input" };
    return {
      status: 200,
      body: successBody(
        "work.export-pdf-choice.get",
      ) as Operations["work.export-pdf-choice.get"]["success"]["body"],
    };
  },
  // ED-POB-161: an invented PDF of one page, whatever the work holds.
  "work.export-pdf-print.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.assignmentId === params.assignmentId && item.documentId === params.documentId,
    );
    if (work === undefined) return { error: "not_found" };
    const mentorsWork =
      account.roles.includes("teacher") &&
      state.mentorships.some(
        (item) =>
          item.assignmentId === work.assignmentId &&
          item.documentId === work.documentId &&
          item.mentorId === account.id,
      );
    if (work.studentId !== account.id && !mentorsWork) return { error: "not_found" };
    const asked = new URLSearchParams(query);
    const uncited = asked.has("uncited") ? uncitedOf(asked) : undefined;
    const print = printOptionsOf(asked);
    const text = Buffer.from(work.document, "base64").toString("utf8");
    if (
      highlightsOf(asked) === "invalid" ||
      uncited === "invalid" ||
      print === "invalid" ||
      !hasListedSources(text, uncited)
    )
      return { error: "invalid_input" };
    const body = successBody(
      "work.export-pdf-print.get",
    ) as Operations["work.export-pdf-print.get"]["success"]["body"];
    if (print.pages?.some(({ to }) => to > body.documentPages)) return { error: "invalid_input" };
    const submitted = work.submittedAt !== null;
    return { status: 200, body: { ...body, mark: submitted ? null : print.mark } };
  },
  "sources.lookup.post": ({ account, body }) => {
    if (!account?.roles.includes("student")) return { error: "forbidden" };
    const match =
      body.kind === "doi" && body.identifier.trim().toLowerCase() === "10.99999/izmisljeni";
    const result = match
      ? (successBody("sources.lookup.post") as SourceLookupBody)
      : { source: null };
    return { status: 200, body: result };
  },
  // ED-FAK-06-SRV: an address is known when the invented DOI is written in it.
  "sources.lookup-url.post": ({ account, body }) => {
    if (!account?.roles.includes("student")) return { error: "forbidden" };
    const match = body.url.toLowerCase().includes("/10.99999/izmisljeni");
    const result = match
      ? (successBody("sources.lookup-url.post") as SourceLookupBody)
      : { source: null };
    return { status: 200, body: result };
  },
  "sources.search.post": ({ account, body }) => {
    if (!account?.roles.includes("student")) return { error: "forbidden" };
    const match = body.query.trim().toLowerCase().includes("izmisljeni");
    const result = match
      ? (successBody("sources.search.post") as SourceSearchBody)
      : { results: [] };
    return { status: 200, body: result };
  },
  // SRV-CITAT-PROVJERA: only the invented DOI of the contract's "doi-found" vectors is known.
  "citations.verify-existence.get": ({ account, query }) => {
    if (!account?.roles.includes("student")) return { error: "forbidden" };
    if (query.doi === undefined && query.title === undefined) return { error: "invalid_input" };
    const known = query.doi?.toLowerCase() === "10.99999/izmisljeni";
    const body: CitationVerifyBody = known
      ? { verdict: "found", doiResolved: true }
      : { verdict: "not-found", score: 0 };
    return { status: 200, body };
  },
  "citations.enrich.get": ({ account, query }) => {
    if (!account?.roles.includes("student")) return { error: "forbidden" };
    if (query.doi === undefined && query.title === undefined) return { error: "invalid_input" };
    const known = query.doi?.toLowerCase() === "10.99999/izmisljeni";
    const body: CitationEnrichBody = known
      ? (successBody("citations.enrich.get") as CitationEnrichBody)
      : { candidate: null };
    return { status: 200, body };
  },
  // SRV-9B (C-6): only the invented pair of the contract's "match" vector matches.
  "public.verification.post": ({ body }) => {
    const known = successBody("public.verification.post") as PublicVerificationBody;
    const match =
      body.submissionId === "00000000-0000-4000-8000-00000000c0de" &&
      body.artifactSha256 === "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    return { status: 200, body: match ? known : { match: false } };
  },
  // DIZAJN-27-11 1.1 (3): only the invented code of the contract's "match" vector matches.
  "public.verification-code.post": ({ body }) => {
    const known = successBody("public.verification-code.post") as PublicVerificationBody;
    return { status: 200, body: body.code === "DK7M-4Q9P-X2HT-R8VN" ? known : { match: false } };
  },
  // TEH-135: only the invented pair of the contract's "match" vector matches.
  "public.drawing-verification.post": ({ body }) => ({
    status: 200,
    body: {
      match:
        body.versionId === "00000000-0000-4000-8000-0000000d4a11" &&
        body.sha256 === "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    },
  }),
};
