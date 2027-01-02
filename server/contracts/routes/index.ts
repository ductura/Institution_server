export { authRoutes, readSignInFailure, SIGN_IN_FAILURE, type SignInFailureCode } from "./auth.ts";
export {
  DOCUMENT_FORMAT_V5,
  readDocumentFormatV5,
  type DocumentFormatV5,
} from "./document-format.ts";
export {
  attachmentRoutes,
  workAttachmentBlurPost,
  workAttachmentBlursGet,
  workAttachmentOriginsGet,
  workAttachmentGet,
  workAttachmentPost,
  workAttachmentSvgGet,
  workAttachmentSvgPost,
  workAttachmentsUsageGet,
} from "./attachments.ts";
export { downloadsRoutes } from "./downloads.ts";
export { receiptPdfRoutes } from "./receipt-pdf.ts";
export { workExportRoutes } from "./work-export.ts";
export {
  CLIENT_APP_VERSION_PATTERN,
  CLIENT_CONTEXT_VALUES,
  CLIENT_ERROR_VALUES,
  clientRoutes,
} from "./client.ts";
export {
  CSP_REPORT_DIRECTIVES,
  CSP_REPORT_MAX_BODY_BYTES,
  cspReportRoutes,
} from "./csp-reports.ts";
export { evidenceRoutes, MAX_COMMIT_BODY_BYTES } from "./evidence.ts";
export {
  ERROR_CATALOG_DATA,
  FALLBACK,
  INTERNAL,
  METHOD_NOT_ALLOWED,
  platformRoutes,
  ROUTE_RETIRED,
  SESSION_IDLE_EXPIRED,
  SHARED_ERROR_HEADERS,
  SHARED_ERRORS,
  TOO_MANY_REQUESTS,
} from "./platform.ts";
export { profileRoutes } from "./profile.ts";
// SRV-ME-PINS: the signed-in person's pinned places.
export {
  MePins,
  mePinsGet,
  mePinsPut,
  mePinsRoutes,
  PIN_HREF_MAX_LENGTH,
  PIN_HREF_PATTERN,
  PIN_LABEL_PATTERN,
  PIN_LABEL_MAX_LENGTH,
  PINS_MAX_ITEMS,
} from "./me-pins.ts";
// SRV-STANJE: the presence of the signed-in person.
export {
  PRESENCE_STATUSES,
  ProfilePresence,
  profilePresenceGet,
  profilePresencePut,
  profilePresenceRoutes,
} from "./profile-presence.ts";
export {
  ProfileAppearance,
  profileAppearanceGet,
  profileAppearancePut,
  profileAppearanceRoutes,
} from "./profile-appearance.ts";
// POST-SRV-ODSUTNOST: the away period of the signed-in person.
export {
  AWAY_MAX_DAYS,
  AWAY_NOTE_MAX,
  AwayPeriod,
  ProfileAway,
  ProfileAwayInput,
  profileAwayGet,
  profileAwayPut,
  profileAwayRoutes,
} from "./profile-away.ts";
// POST-SRV-MOJE-SESIJE: the own sessions of the signed-in person.
export {
  OwnSession,
  OwnSessions,
  OwnSessionsClosed,
  PROFILE_SESSIONS_MAX,
  profileSessionClosePost,
  profileSessionsCloseOthersPost,
  profileSessionsGet,
  profileSessionsRoutes,
  SESSION_BROWSERS,
  SESSION_PLATFORMS,
} from "./profile-sessions.ts";
export { StudentSubmissionState, studentRoutes } from "./student.ts";
export {
  BIBLIOGRAPHY_FORMATS,
  BIBLIOGRAPHY_REJECTIONS,
  BIBLIOGRAPHY_TEXT_MAX,
  studentSourcesRoutes,
  WorkSourceRecord,
  WorkSourceRecordV5,
  WorkSourceV5,
} from "./student-sources.ts";
export { sourceCheckRoutes, workSourceCheckPost, workSourceChecksGet } from "./source-checks.ts";
export {
  studentSourceEntriesRoutes,
  WorkSourceEntry,
  WorkSourceEntryRecord,
} from "./student-source-entries.ts";
export { sourceNotebookRoutes } from "./source-notebook.ts";
export {
  SourceAnnotation,
  SourceAnnotations,
  sourceAnnotationRoutes,
} from "./source-annotations.ts";
export { SourceProof, sourceProofsRoutes } from "./source-proofs.ts";
export { teacherRoutes } from "./teacher.ts";
export { teacherSubmissionNotesGet } from "./teacher-submission-notes.ts";
export { POINT_NAME_MAX, RESTORE_MAX_FROM_REVISION, versionsRoutes } from "./versions.ts";
export { replayMomentsRoutes } from "./replay-moments.ts";
export { paragraphRestoresRoutes } from "./paragraph-restores.ts";
export { workRecordStateRoutes } from "./work-record-state.ts";
export { workRulesAtStartRoutes } from "./work-rules-at-start.ts";
export { VERSION_NOTE_MAX, versionNotesRoutes } from "./version-notes.ts";
export { editingPlaceRoutes } from "./editing-place.ts";
export { workExportDocxRoutes } from "./work-export-docx.ts";
export { workExportOdtRoutes } from "./work-export-odt.ts";
export { workExportTextRoutes } from "./work-export-text.ts";
export { workExportRulesRoutes } from "./work-export-rules.ts";
export { workPageShapeRoutes } from "./work-page-shape.ts";
export {
  WorkCitationStyle,
  WorkCitationStyleInput,
  workCitationStylePut,
  workCitationStyleRoutes,
} from "./work-citation-style.ts";
export { workExportSheetCsvRoutes } from "./work-export-sheet-csv.ts";
export { workExportSheetXlsxRoutes } from "./work-export-sheet-xlsx.ts";
export { workExportSlidesRoutes } from "./work-export-slides.ts";
export { portableRecordRoutes } from "./portable-record.ts";
export { submissionPackageRoutes } from "./submission-package.ts";
export { teacherSubmissionsBulkRoutes } from "./teacher-submissions-bulk.ts";
export { workVersionGet } from "./time-machine.ts";
export { workMessagesRoutes } from "./work-messages.ts";
// DIKTAT-GOVOR-SRV: dictation into a work, recognised on our own servers.
export {
  DICTATION_AT_ONCE,
  DICTATION_MAX_BODY_BYTES,
  DICTATION_MAX_BYTES,
  DICTATION_MAX_MS,
  DICTATION_MAX_TEXT,
  DICTATION_MIN_BYTES,
  DICTATION_MIN_MS,
  DICTATION_PER_MINUTE,
  DICTATION_SAMPLE_RATE,
  DICTATION_WAV_HEADER_BYTES,
  workDictationPost,
} from "./dictation.ts";
// GLASOVNI-KOMENTAR-SRV: a teacher's spoken comment on a paragraph of a work.
export {
  VOICE_COMMENT_MAX_BASE64,
  VOICE_COMMENT_MAX_BODY_BYTES,
  VOICE_COMMENT_MAX_BYTES,
  VOICE_COMMENT_MAX_MS,
  VOICE_COMMENT_MAX_PER_WORK,
  VOICE_COMMENT_MEDIA_TYPES,
  VoiceComment,
  workVoiceCommentAudioGet,
  workVoiceCommentDelete,
  workVoiceCommentsGet,
  workVoiceCommentsPost,
  workVoiceCommentsRoutes,
} from "./voice-comments.ts";
export {
  WORK_PLAN_DEFINITION_MAX,
  WORK_PLAN_MAX_ITEMS,
  WORK_PLAN_PURPOSE_MAX,
  WORK_PLAN_QUESTION_MAX,
  WORK_PLAN_TERM_KINDS,
  WORK_PLAN_TERM_MAX,
  WORK_PLAN_VERSION_MAX,
  workPlanGet,
  workPlanPut,
  workPlanRoutes,
  workPlanStateGet,
  workPlanStatePut,
  WorkPlanInput,
  WorkPlanState,
  WorkPlanVersion,
  WorkPlanVersionedInput,
  WorkPlanVersionedState,
} from "./work-plan.ts";
export {
  mentorshipFollowRoutes,
  ReadingPlaceInput,
  SeenInput,
  SEEN_MARKS_MAX,
  SelfNoteInput,
  SelfNoteState,
  WorkPlace,
} from "./mentorship-follow.ts";
export {
  HOLE_NOTES_MAX,
  KDF_ITERATIONS,
  SEALED_LENGTHS,
  SealedHoleNoteInput,
  SealedHoleNoteParams,
  SealedSelfNoteInput,
  SealedSelfNoteState,
  SelfNoteKeyCheckedParams,
  SelfNoteKeyCheckedQuery,
  SelfNoteKeyInput,
  SelfNoteKeyState,
  selfNoteSealedRoutes,
} from "./self-note-sealed.ts";
export {
  NotificationId,
  NotificationsPage,
  RevisionNotificationsPage,
  MessageSlotNotificationsPage,
  QuestionnaireNotificationsPage,
  WorkEventNotificationsPage,
  CourseAnnouncementNotificationsPage,
  RetentionWarningNotificationsPage,
  DeadlineRequestNotificationsPage,
  RubricChangeNotificationsPage,
  GradeNotificationsPage,
  InstitutionAnnouncementNotificationsPage,
  InstitutionAnnouncementInput,
  InstitutionAnnouncementSent,
  institutionAnnouncementPost,
  notificationsInstitutionAnnouncementsGet,
  INSTITUTION_ANNOUNCEMENTS_DAILY_LIMIT,
  NotificationDigestsPage,
  notificationsDigestGet,
  NOTIFICATIONS_PAGE_SIZE,
  MutedNotificationKinds,
  MutedNotificationKindsAll,
  NotificationSnoozeInput,
  NOTIFICATION_KINDS,
  NOTIFICATION_KINDS_ALL,
  NOTIFICATION_SNOOZE_MAX_DAYS,
  notificationsRoutes,
} from "./notifications.ts";
export { commentsRoutes, COURSE_NOT_TAUGHT, COURSE_NOT_TAUGHT_KEY } from "./comments.ts";
// ED-CIJELI-SRV-PRIVATNE-BILJESKE: the mentor's own notes on a work (D-130).
export { teacherNotesRoutes } from "./teacher-notes.ts";
// SRV-PREDANO-2: the mentor's own questions for the defence of a work.
export {
  DEFENCE_QUESTIONS_MAX,
  teacherDefenceQuestionsRoutes,
} from "./teacher-defence-questions.ts";
// KOL-SRV-MODEL: the course page of a student.
export { studentCoursePageRoutes } from "./student-course-page.ts";
// KOL-SRV-PRAVILA: the teacher reads and enters the rules of the course page.
export { teacherCoursePassingRulesRoutes } from "./teacher-course-passing-rules.ts";
// KOL-SILABUS-SRV: the syllabus of a course.
export { courseSyllabusRoutes } from "./course-syllabus.ts";
// NF-KOL-TJEDNI-SRV: the weekly plan of a course.
export {
  COURSE_WEEK_MATERIAL_MAX_BYTES,
  COURSE_WEEK_MATERIAL_TYPES,
  courseWeeklyPlanMaterialGet,
  courseWeeklyPlanRoutes,
  studentCourseWeeklyPlanGet,
  teacherCourseWeekMaterialDelete,
  teacherCourseWeekMaterialPost,
  teacherCourseWeekPut,
  teacherCourseWeeklyPlanGet,
} from "./course-weekly-plan.ts";
// SRV-STU-GRADIVO-SVE: every material of the student's courses, for the student's search.
export {
  STUDENT_MATERIAL_FILE_URL,
  StudentMaterial,
  studentMaterialsListGet,
  studentMaterialsRoutes,
} from "./student-materials.ts";
// NF-N-OBJAVA-SRV: announcements of a teacher to a course or a seminar group.
export {
  COURSE_ANNOUNCEMENT_BODY_MAX,
  COURSE_ANNOUNCEMENT_TITLE_MAX,
  COURSE_ANNOUNCEMENTS_PAGE_SIZE,
  CourseAnnouncement,
  CourseAnnouncementInput,
  CourseAnnouncementsPage,
  courseAnnouncementsRoutes,
  studentCourseAnnouncementsGet,
  teacherCourseAnnouncementsGet,
  teacherCourseAnnouncementsPost,
} from "./course-announcements.ts";
// PORUKE-SRV: conversations between the users of one institution.
export {
  CONVERSATION_MEMBERS_MAX,
  CONVERSATION_TITLE_MAX,
  Conversation,
  ConversationInput,
  ConversationMessage,
  ConversationMessageInput,
  ConversationMessageNotificationsPage,
  ConversationMessagesPage,
  ConversationsPage,
  MESSAGE_BODY_MAX,
  MESSAGES_PAGE_SIZE,
  messagesConversationMessagesGet,
  messagesConversationMessagesPost,
  messagesConversationsGet,
  messagesConversationsPost,
  messagesReadPost,
  messagesMutePost,
  messagesArchivePost,
  ConversationSetting,
  ConversationAwayNotice,
  messagesRoutes,
  notificationsConversationMessagesGet,
} from "./messages.ts";
export { workCompareRoutes } from "./work-compare.ts";
export { directEditRoutes } from "./direct-edit.ts";
export { importRoutes } from "./import.ts";
export { importV5Routes } from "./import-v5.ts";
export { MAX_LISTED_MILESTONE_VERSIONS, milestoneVersionRoutes } from "./milestone-versions.ts";
export {
  CLOUD_CONNECT_LIFETIME_MS,
  CLOUD_IMPORT_PROVIDERS,
  cloudImportRoutes,
  MAX_LISTED_CLOUD_VERSIONS,
  type CloudImportProvider,
} from "./cloud-import.ts";
export {
  WorkMilestoneApprovalInput,
  WorkMilestoneChangeInput,
  WorkMilestoneDueInput,
  WorkMilestoneId,
  WorkMilestoneRevisionInput,
  workMilestonesRoutes,
} from "./work-milestones.ts";
export {
  MilestoneTemplateInput,
  WorkMilestoneAddInput,
  milestoneTemplateRoutes,
} from "./milestone-template.ts";
export {
  WORK_TEMPLATE_TYPES,
  StyledWorkTemplateInput,
  WorkTemplateInput,
  WorkTemplateType,
  workTemplateRoutes,
} from "./work-template.ts";
export { AssignmentTemplateInput, assignmentTemplateRoutes } from "./assignment-template.ts";
export {
  assignmentTitlePageRoutes,
  studentAssignmentTitlePageGet,
} from "./assignment-title-page.ts";
export {
  AnonymousGradingSecondView,
  AnonymousGradingView,
  anonymousGradingRoutes,
  teacherAnonymousGradingGet,
  teacherAnonymousGradingSecondGet,
  teacherAnonymousGradingPut,
  teacherAnonymousGradingRevealPost,
} from "./anonymous-grading.ts";
export {
  FormatRules,
  FormatRulesV2,
  FormatRulesV3,
  formatRulesRoutes,
  studentAssignmentFormatRulesGet,
  studentAssignmentFormatRulesV2Get,
  studentAssignmentFormatRulesV3Get,
  studentAssignmentSubmissionCitationStylesGet,
} from "./format-rules.ts";
export {
  LektaProfileId,
  studentWorkRulesGet,
  studentWorkRulesPut,
  WORK_RULES_MODES,
  WORK_RULES_REASONS,
  WORK_RULES_SOURCES,
  WorkRulesAnswer,
  WorkRulesChoice,
  WorkRulesChoiceInput,
  WorkRulesMode,
  workRulesRoutes,
} from "./work-rules.ts";
export {
  studentWorkProfileGet,
  studentWorkProfilePatch,
  teacherWorkProfileGet,
  WORK_KINDS,
  WorkExportSettings,
  WorkKind,
  WorkPattern,
  WorkProfile,
  WorkProfilePatch,
  workProfileRoutes,
} from "./work-profile.ts";
export {
  ReturnForRevisionInput,
  ReturnForRevisionResult,
  returnForRevisionRoutes,
} from "./return-for-revision.ts";
export {
  MentorConsentInput,
  THESIS_FORM_STATES,
  THESIS_STAGES,
  THESIS_WORK_TYPES,
  ThesisFormCode,
  ThesisFormInput,
  ThesisSettingInput,
  ThesisStageInput,
  WorkThesisFormInput,
  thesisRoutes,
  thesisRepositoryRoutes,
} from "./thesis.ts";
export {
  THESIS_TOPIC_DECISIONS,
  THESIS_TOPIC_STATES,
  ThesisTopicDecisionInput,
  ThesisTopicInput,
  thesisTopicRoutes,
} from "./thesis-topic.ts";
export {
  REPOSITORY_LICENCES,
  RepositoryDetails,
  RepositoryDetailsInput,
  repositoryDetailsRoutes,
} from "./repository-details.ts";
export {
  THESIS_COMMITTEE_MAX_MEMBERS,
  THESIS_COMMITTEE_ROLES,
  ThesisCommitteeInput,
  thesisCommitteeRoutes,
} from "./thesis-committee.ts";
export {
  THESIS_OVERVIEW_DEFAULT_LIMIT,
  THESIS_OVERVIEW_MAX_LIMIT,
  THESIS_REPORT_MIN_GROUP,
  THESIS_REPORT_SMALL,
  institutionThesisOverviewGet,
  THESIS_REPORT_PROGRAMMES,
  THESIS_REPORT_TOTALS_COLUMNS,
  institutionThesisReportCsvGet,
  institutionThesisReportFilteredCsvGet,
  institutionThesisReportFilteredGet,
  institutionThesisReportGet,
  institutionThesisReportTotalsCsvGet,
  thesisOverviewRoutes,
} from "./thesis-overview.ts";
export { settingsRoutes } from "./settings.ts";
export { supportRoutes } from "./support.ts";
export {
  MY_PROBLEM_REPORTS_PAGE,
  myProblemReportsGet,
  OPERATOR_PROBLEM_REPORT_STATES,
  OPERATOR_PROBLEM_REPORTS_PAGE,
  OperatorProblemReport,
  opsProblemReportsGet,
  opsProblemReportUpdatesPost,
  OwnProblemReport,
  PROBLEM_REPORTS_PAGE,
  ProblemReportInput,
  problemReportEscalationsPost,
  problemReportStatusPost,
  problemReportsGet,
  problemReportsPost,
  RoutedProblemReport,
} from "./problem-report.ts";
export {
  ADMIN_ACTION_KINDS,
  ADMIN_ACTION_KINDS_SECOND,
  ADMIN_ACTIONS_MAX_PAGE,
  ADMIN_ACTIONS_PAGE,
  ADMIN_ACTIONS_PAGE_SIZE,
  ADMIN_ACTOR_NAME_MAX,
  ADMIN_ACTOR_NAME_QUERY_MAX,
  ADMIN_ACTOR_NAME_QUERY_MIN,
  ADMIN_ACTOR_ROLES,
  ADMIN_SUBJECT_ROLES,
  AdminActionEntry,
  AdminActionPageEntry,
  AdminActionSecondPageEntry,
  adminActionLogRoutes,
  adminActionsGet,
  adminActionsPageGet,
  adminActionsSecondPageGet,
} from "./admin-action-log.ts";
export { sourceLookupPost, sourceLookupUrlPost, sourceSearchPost } from "./source-lookup.ts";
export { hrcakSearchPost } from "./hrcak-search.ts";
export {
  citationCheckRoutes,
  citationEnrichGet,
  citationVerifyExistenceGet,
} from "./citation-check.ts";
export {
  publicVerificationCodePost,
  publicDrawingVerificationPost,
  publicVerificationPost,
  publicVerificationRoutes,
} from "./public-verification.ts";
export { collaborationRoutes } from "./collaboration.ts";
export { projectionRoutes } from "./projection.ts";
export { liveRoutes } from "./live.ts";
export { enrollmentRoutes } from "./enrollment.ts";
export { institutionRoutes } from "./institution.ts";
export {
  institutionOperatorActionsGet,
  institutionOperatorActionsSecondGet,
  InstitutionOperatorActionEntry,
  InstitutionOperatorActionSecondEntry,
  OPERATOR_ACTION_OUTCOMES,
  OPERATOR_ACTIONS,
  OPERATOR_ACTIONS_SECOND,
  OPERATOR_ACTIONS_PAGE,
  OperatorActionEntry,
  OperatorActionSecondEntry,
  OPS_BOARD_PAGE,
  opsAlarmAcknowledgmentsPost,
  opsAlarmsGet,
  opsEventsGet,
  opsIncidentsGet,
  opsIncidentsPost,
  opsIncidentUpdatesPost,
  opsOperatorActionsGet,
  opsOperatorActionsSecondGet,
  opsRoutes,
  serviceNoticesGet,
} from "./ops.ts";
export {
  APS_SIGN_IN_STATE_PATTERN,
  opsApsSignInGet,
  opsBackupsGet,
  opsCertificatesGet,
  opsStatus,
} from "./platform.ts";
export { webauthnRoutes } from "./webauthn.ts";
export { totpRoutes } from "./totp.ts";
export { textCheckConfigRoutes } from "./text-check-config.ts";
export { consultationRecordsRoutes } from "./consultation-records.ts";
export { eventDisputesRoutes } from "./event-disputes.ts";
export { eventExplanationsRoutes } from "./event-explanations.ts";
export { teacherSourcesRoutes } from "./teacher-sources.ts";
export {
  teacherWorkCitationStyleGet,
  teacherWorkCitationStyleV2Get,
  teacherWorkRoutes,
  teacherWorkSubmissionCitationStylesGet,
} from "./teacher-work.ts";
export { teacherWorkSubmittedVersionRoutes } from "./teacher-submitted-version.ts";
export { workFileRoutes } from "./work-file.ts";
export { originCompositionRoutes, ORIGIN_KINDS } from "./origin-composition.ts";
export { assistantMatchRoutes } from "./assistant-match.ts";
export { aiTransferRoutes, AI_TRANSFER_TEXT_MAX } from "./ai-transfer.ts";
export { courseAnalyticsRoutes } from "./course-analytics.ts";
export { inputRhythmRoutes, RHYTHM_MAX_GAP_MS, RHYTHM_MAX_GAPS } from "./input-rhythm.ts";
export { autotyperFlagRoutes } from "./autotyper-flag.ts";
export { reviewFlagsRoutes } from "./review-flags.ts";
export { SENTENCE_ROLES, sentenceRolesGet, sentenceRolesRoutes } from "./sentence-roles.ts";
export { declarationRequiredRoutes } from "./declaration-required.ts";
// SRV-ED-PROFIL-ALATI: the extra editor tools of an assignment's profile.
export { assignmentProfileToolsRoutes } from "./assignments.ts";
export { declarationQuestionRoutes } from "./declaration-question.ts";
export { workAccommodationRoutes } from "./work-accommodation.ts";
export { lateSubmissionRoutes } from "./late-submission.ts";
export { lateRuleRoutes } from "./late-rule.ts";
export { ASSIGNMENT_SOURCE_TYPES, sourceRuleRoutes } from "./source-rule.ts";
export {
  OWN_REUSE_AT_ONCE,
  OWN_REUSE_MAX_PLACES,
  OWN_REUSE_MAX_WORDS,
  OWN_REUSE_MIN_WORDS,
  OWN_REUSE_PER_WINDOW,
  OWN_REUSE_WINDOW_MINUTES,
  ownReuseRoutes,
  studentWorkOwnReuseGet,
} from "./own-reuse.ts";
export { submissionContentsRoutes } from "./submission-contents.ts";
export { submissionReflectionRoutes } from "./submission-reflections.ts";
export { submissionReconstructionRoutes } from "./submission-reconstruction.ts";
export { courseAssistantRoutes } from "./course-assistant.ts";
export {
  PRACTICE_FEEDBACK_BODY,
  PRACTICE_FEEDBACK_OUTCOMES,
  practiceFeedbackRoutes,
} from "./practice-feedback.ts";
export {
  UPCOMING_DEADLINES_LIMIT,
  UpcomingDeadlinesBody,
  upcomingDeadlinesGet,
  upcomingDeadlinesRoutes,
} from "./upcoming-deadlines.ts";
// STU-KALENDAR-VEZA (Ductus#2071): the permanent calendar link of a student.
export {
  CALENDAR_FEED_MAX_EVENTS,
  CALENDAR_FEED_PAST_DAYS,
  CALENDAR_FEED_PUBLIC_PATH,
  CALENDAR_FEED_TOKEN_PATTERN,
  CalendarFeedCourses,
  CalendarFeedCreated,
  CalendarFeedState,
  calendarFeedRoutes,
  publicCalendarFeedGet,
  studentCalendarFeedCoursesPost,
  studentCalendarFeedDelete,
  studentCalendarFeedGet,
  studentCalendarFeedPost,
} from "./calendar-feed.ts";
// NF-N-KAL-SRV: the deadline calendar of a teacher and mentor.
export {
  DEADLINE_CALENDAR_KINDS,
  DEADLINE_CALENDAR_LIMITS,
  DeadlineCalendarBody,
  DeadlineCalendarItem,
  teacherDeadlineCalendarGet,
  teacherDeadlineCalendarRoutes,
} from "./teacher-deadline-calendar.ts";
// NTE-PLO-1-SRV: what waits for a teacher.
export {
  PENDING_SUMMARY_LIMITS,
  PendingSummaryBody,
  PendingSummaryV2Body,
  teacherPendingSummaryGet,
  teacherPendingSummaryV2Get,
  teacherPendingSummaryRoutes,
} from "./teacher-pending-summary.ts";
// EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the evidence log and the keys.
export {
  evidenceLogConsistencyGet,
  evidenceLogInclusionGet,
  evidenceLogKeysGet,
  evidenceLogRoutes,
} from "./evidence-log.ts";
export { questionnaireResponsesRoutes } from "./questionnaire-responses.ts";
export { questionnaireExportRoutes } from "./questionnaire-export.ts";
export { questionnaireResultsRoutes } from "./questionnaire-results.ts";
export { collaborationSuggestionsRoutes } from "./collaboration-suggestions.ts";
export { qualitativeMaterialsRoutes } from "./qualitative-materials.ts";
export {
  QUAL_EXPORT_SEGMENTS_MAX,
  QUAL_MEMO_MAX,
  QUAL_QUOTE_MAX,
  QUAL_SEGMENTS_MAX,
  QUALITATIVE_EXPORT_SCHEMA,
  qualitativeSegmentsRoutes,
  studentQualExportGet,
  studentQualSegmentDelete,
  studentQualSegmentsGet,
  studentQualSegmentsPost,
} from "./qualitative-segments.ts";
export {
  researchAttachmentGet,
  researchAttachmentRoutes,
  studentResearchAttachmentPut,
  studentResearchAttachmentsGet,
  studentResearchAttachmentsPost,
  teacherResearchAttachmentsGet,
} from "./research-attachments.ts";
// PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work as versioned attachments.
export {
  replayDrawingVersionsGet,
  studentWorkDrawingsGet,
  studentWorkDrawingsPost,
  studentWorkDrawingVersionsPost,
  teacherWorkDrawingsGet,
  workDrawingFileGet,
  workDrawingPreviewGet,
  workDrawingRoutes,
} from "./work-drawings.ts";
// NF-N-PRIGOVOR-SRV: the student's objection to a published assessment and the teacher's answer.
export {
  ASSESSMENT_OBJECTION_DEFAULT_DAYS,
  ASSESSMENT_OBJECTION_EVENTS,
  ASSESSMENT_OBJECTION_STATES,
  ASSESSMENT_OBJECTION_TRAIL_ACTIONS,
  ASSESSMENT_OBJECTION_TRAIL_PAGE_SIZE,
  ASSESSMENT_OBJECTIONS_PER_WORK,
  AssessmentObjection,
  AssessmentObjectionAnswerInput,
  AssessmentObjectionInput,
  AssessmentObjectionNotificationsPage,
  assessmentObjectionRoutes,
  AssessmentObjectionTrailPage,
  AssessmentObjectionWindow,
  institutionAssessmentObjectionTrailGet,
  notificationsAssessmentObjectionsGet,
  studentAssessmentObjectionPost,
  studentAssessmentObjectionsGet,
  TeacherAssessmentObjection,
  teacherAssessmentObjectionAnswerPost,
  teacherAssessmentObjectionsGet,
} from "./assessment-objections.ts";
export { originThresholdsRoutes } from "./origin-thresholds.ts";
export { teacherSecondFactorRoutes } from "./teacher-second-factor.ts";
export { aiLevelRoutes } from "./ai-levels.ts";
export { facultyRulesRoutes } from "./faculty-rules.ts";
export {
  EXAM_TERM_NAME_MAX,
  EXAM_TERM_SOURCE_MAX,
  EXAM_TERMS_MAX,
  facultyExamTermsRoutes,
} from "./faculty-exam-terms.ts";
export { facultyExamTermProposalsRoutes } from "./faculty-exam-term-proposals.ts";
export { courseRolloutsRoutes } from "./course-rollouts.ts";
export {
  AssistantSetting,
  assistantSettingGet,
  assistantSettingRoutes,
} from "./assistant-setting.ts";
export {
  EXPORT_ALREADY_OPEN,
  EXPORT_ALREADY_OPEN_KEY,
  OWN_EXPORT_ALREADY_OPEN,
  OWN_EXPORT_ALREADY_OPEN_KEY,
  OWN_EXPORT_DAILY_LIMIT,
  OWN_EXPORT_DAILY_LIMIT_KEY,
} from "./student-data-export.ts";
export { teacherWorkingCriteriaRoutes, WORKING_CRITERION_IDS } from "./teacher-working-criteria.ts";
export {
  PRIVATE_NOTES_PER_WORK,
  ParagraphId,
  PrivateNote,
  teacherPrivateNotesGet,
  teacherPrivateNotesPut,
  teacherPrivateNotesRoutes,
  StudentTextNote,
  studentTextNotesGet,
  TEXT_NOTE_MAX_CHARACTERS,
  TEXT_NOTES_PER_REVISION,
  TextNote,
  TextNoteKind,
  TextNoteState,
  TextNoteText,
  teacherTextNoteDelete,
  teacherTextNotePatch,
  teacherTextNotesGet,
  teacherTextNotesPost,
} from "./teacher-private-notes.ts";
export {
  STUDIO_STATE_BYTES,
  teacherStudioGet,
  teacherStudioPut,
  teacherStudioRoutes,
} from "./teacher-studio.ts";
export { studentStudioGet, studentStudioPut, studentStudioRoutes } from "./student-studio.ts";
export {
  READING_PROGRESS_MAX_CHAPTERS,
  teacherReadingProgressRoutes,
} from "./teacher-reading-progress.ts";
export { teacherSubmissionVersionRoutes } from "./teacher-submission-versions.ts";
export {
  CONSULTATION_MINUTES_FORMAT,
  teacherConsultationMinutesRoutes,
} from "./teacher-consultation-minutes.ts";
export { workRevisionDueRoutes } from "./work-revision-due.ts";
export { workRetentionRoutes } from "./work-retention.ts";
export { workRubricRoutes } from "./work-rubric.ts";
export { workRubricAidRoutes } from "./work-rubric-aid.ts";
export { CHANGE_CRITERIA_MAX, changeCriteriaRoutes } from "./change-criteria.ts";
export {
  AssignmentRubricInput,
  assignmentRubricRoutes,
  RUBRIC_LEVELS,
  RUBRIC_MAX_CRITERIA,
} from "./assignment-rubric.ts";
export {
  studentAssignmentPlanGet,
  studentAssignmentPlanPut,
  studentAssignmentPlanSuggestionGet,
  studentTaskPlanRoutes,
  TASK_PLAN_MAX_STEPS,
  TASK_PLAN_STEP_TEXT_MAX,
  TASK_PLAN_SUGGESTION_MAX_STEPS,
  TASK_PLAN_WORD_GOAL_MAX,
  TaskPlan,
  TaskPlanSuggestion,
  TaskPlanWrite,
} from "./student-task-plan.ts";
export {
  studentAssignmentWritingPaceGet,
  WRITING_PACE_HISTORY_DAYS,
  WritingPace,
  writingPaceRoutes,
} from "./writing-pace.ts";
export {
  AssignmentMilestone,
  AssignmentMilestoneInput,
  AssignmentMilestones,
  AssignmentMilestonesInput,
  ASSIGNMENT_MILESTONES_MAX,
  assignmentMilestonesRoutes,
} from "./assignment-milestones.ts";
export {
  Questionnaire,
  QuestionnaireInput,
  QUESTIONNAIRE_KINDS,
  QUESTIONNAIRE_MAX_BYTES,
  QUESTIONNAIRE_STATES,
  questionnaireRoutes,
} from "./questionnaires.ts";
export {
  AssignmentCodeTestsInput,
  assignmentCodeTestsRoutes,
  CODE_TESTS_MAX,
  CODE_TESTS_MAX_BYTES,
} from "./assignment-code-tests.ts";
export {
  courseAggregateGet,
  CourseAggregateParams,
  type CourseAggregate,
} from "./course-aggregate.ts";
export {
  ANALYSIS_IDS,
  ANALYSIS_LIMITS,
  ANALYSIS_MAX_COLUMN_NAME,
  ANALYSIS_MAX_FREQUENCY_VALUES,
  AnalysisCatalogue,
  AnalysisRunInput,
  AnalysisRunResult,
  analysisCatalogueGet,
  analysisRoutes,
  analysisRunsPost,
  type AnalysisId,
} from "./analysis.ts";
export {
  INSTITUTION_USAGE_MAX_PROVIDERS,
  INSTITUTION_USAGE_MONTH_PATTERN,
  INSTITUTION_USAGE_ROLES,
  INSTITUTION_USAGE_SLUG_PATTERN,
  InstitutionUsage,
  institutionUsageGet,
  InstitutionUsageMetrics,
  institutionUsageMetricsGet,
  PILOT_METRICS_MIN_GROUP,
  PilotMetrics,
  pilotMetricsGet,
  USAGE_METRICS_DAYS,
  USAGE_STUDENT_STEPS,
  USAGE_TEACHER_STEPS,
} from "./pilot-metrics.ts";
export {
  InstitutionMentorWorkload,
  institutionMentorWorkloadGet,
  MENTOR_WORKLOAD_MAX_MENTORS,
  MentorWorkloadRow,
} from "./mentor-workload.ts";
// SRV-IZVJESCA-USTANOVE-CSV: the aggregate reports of an institution as CSV.
export {
  INSTITUTION_REPORT_COLUMNS,
  INSTITUTION_REPORT_FILES,
  INSTITUTION_REPORT_MIN_GROUP,
  INSTITUTION_REPORT_PROGRAMMES,
  INSTITUTION_REPORT_WEEKS,
  INSTITUTION_REPORTS,
  type InstitutionReport,
  type InstitutionReportProgramme,
  institutionReportsExportGet,
  institutionReportsRoutes,
  IsoWeek,
} from "./institution-reports.ts";
export {
  institutionSessionsLiveGet,
  LiveSession,
  opsSessionsLiveGet,
  SESSION_ROLES,
  SessionRole,
  SESSIONS_LIVE_PAGE,
  SessionsLive,
  SessionsLiveCursor,
  sessionsLiveRoutes,
} from "./sessions-live.ts";
export {
  ACTION_LOG_ACTIONS,
  ACTION_LOG_ACTOR_ROLES,
  ACTION_LOG_EXPORT_COLUMNS,
  ACTION_LOG_EXPORT_MAX,
  ACTION_LOG_PAGE,
  ACTION_LOG_SUBJECT_KINDS,
  ACTION_LOG_SYSTEM_JOBS,
  ACTION_LOG_WINDOW_DAYS,
  ActionLogEntry,
  ActionLogPage,
  actionLogRoutes,
  institutionActionLogExportGet,
  institutionActionLogGet,
  opsActionLogGet,
  studentActionLogGet,
  teacherCourseActionLogGet,
} from "./action-log.ts";
export {
  ACCESS_LIST_EXPORT_COLUMNS,
  ACCESS_LIST_ROLES,
  accessListRoutes,
  institutionAccessListExportGet,
  institutionAccessListGet,
} from "./access-list.ts";
export { RetentionClassReport, RetentionReport, retentionGet } from "./retention.ts";
export { DEADLINE_EXTENSION_REASONS, deadlineExtensionRoutes } from "./deadline-extensions.ts";
export { legalHoldRoutes } from "./legal-hold.ts";
export { withheldItemRoutes } from "./withheld-item.ts";
export { workDeletionRoutes } from "./work-deletion.ts";
export {
  institutionLegalAddendumRoutes,
  LEGAL_ADDENDUM_PROPOSALS_PAGE,
} from "./institution-legal-addendum.ts";
export {
  SignedWithdrawalReceipt,
  submissionsRoutes,
  WITHDRAWAL_RECEIPT_SCHEMA,
} from "./submissions.ts";
export { AssignmentCopyInput, assignmentCopyRoutes } from "./assignment-copy.ts";
export { CourseAssignmentsCopyInput, courseCopyRoutes } from "./course-copy.ts";
export {
  adminCourseHandoverPost,
  adminCourseOpeningResolutionPost,
  adminCourseOpeningsGet,
  COURSE_OPENINGS_PAGE,
  CourseHandoverInput,
  CourseOpeningInput,
  CourseOpeningResolutionInput,
  courseOpeningRoutes,
  teacherCourseOpeningsPost,
  adminYearOpeningPreviewPost,
  adminYearOpeningsPost,
  YEAR_OPENING_MAX_COURSES,
  YEAR_OPENING_MAX_GROUPS,
  YearOpeningInput,
  YearOpeningPreview,
  YearOpeningPreviewInput,
} from "./course-openings.ts";
export {
  adminCourseUnitPut,
  adminCourseUnitsGet,
  CourseUnitInput,
  courseUnitRoutes,
  UnitId,
} from "./course-units.ts";
export {
  adminAiRecordCheckPost,
  adminAiRecordPut,
  adminAiRecordsGet,
  AiRecordCheckInput,
  AiRecordInput,
  aiRecordRoutes,
} from "./ai-records.ts";
export {
  adminRhythmUnitPut,
  adminRhythmUnitsGet,
  RhythmUnitInput,
  rhythmUnitRoutes,
} from "./rhythm-units.ts";
export {
  InstitutionConfigInput,
  InstitutionConfigVersion,
  InstitutionRules,
  institutionConfigRoutes,
} from "./institution-config.ts";
export {
  INSTITUTION_BRANDING_MAX_BODY_BYTES,
  INSTITUTION_LOGO_MAX_BYTES,
  INSTITUTION_LOGO_MAX_PIXELS,
  INSTITUTION_SHORT_LABEL_MAX,
  InstitutionBranding,
  InstitutionBrandingInput,
  InstitutionLogo,
  institutionBrandingGet,
  institutionBrandingLogoGet,
  institutionBrandingPut,
  institutionBrandingRoutes,
  OPS_INSTITUTION_BRANDING_MAX_BODY_BYTES,
  OpsInstitutionBrandingInput,
  opsInstitutionBrandingPut,
} from "./institution-branding.ts";
export {
  INSTITUTION_ONBOARDING_ACTIONS,
  INSTITUTION_ONBOARDING_PAGE,
  InstitutionOnboardingEvent,
  OpsInstitution,
  OpsInstitutionInput,
  OpsFirstAdminInput,
  OpsOnboardingEvent,
  RequestRef,
  institutionOnboardingGet,
  institutionOnboardingRoutes,
  opsInstitutionAdministratorsPost,
  opsInstitutionsGet,
  opsInstitutionsPost,
} from "./institution-onboarding.ts";
export { consultationSlotRoutes } from "./consultation-slots.ts";
export {
  WORK_INTERVIEW_DRAFT_DAYS,
  WORK_INTERVIEW_NOTE_MAX_BYTES,
  workInterviewRoutes,
} from "./work-interview.ts";
export { workInterviewPdfRoutes } from "./work-interview-pdf.ts";
// PROC-RAZGOVOR-SRV: suggested questions for the conversation about a submitted work.
export {
  INTERVIEW_SUGGESTION_MAX_QUESTIONS,
  workInterviewQuestionSuggestionRoutes,
} from "./interview-question-suggestions.ts";
export {
  mentorshipRoutes,
  // NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's work and the student's notice.
  mentorshipTransferRoutes,
  MentorshipTransferPreview,
  MentorChangeNotificationsPage,
  MENTOR_CHANGES_PAGE_SIZE,
  // NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute and the student's notice.
  mentorSubstitutionRoutes,
  MentorSubstitutionList,
  MENTOR_SUBSTITUTIONS_MAX,
  MentorSubstituteNotificationsPage,
  MENTOR_SUBSTITUTE_NOTICES_PAGE_SIZE,
} from "./mentorship.ts";
export { mentorshipStudentRoutes } from "./mentorship-student.ts";
// PRISTUP-ODLAZAK-SRV: a person leaves the institution.
export { OffboardingReason, personOffboardingRoutes } from "./person-offboarding.ts";
export { institutionAppointmentRoutes } from "./institution-appointments.ts";
// PRISTUP-ROK-SRV: the end date of a role.
export { EXPIRY_ROLES, ExpiryInstant, GrantReason, roleExpiryRoutes } from "./role-expiry.ts";
// NAS-ROK-1-SRV: the end of a role and the work of people without one.
export {
  ROLE_ENDS_PAGE,
  ROLE_EXPIRIES_DAYS,
  roleEndsRoutes,
  roleExpiriesGet,
  roleExpiryGet,
  workWithoutRoleGet,
} from "./role-ends.ts";
// IDN-1-SRV: the institution confirms a student's study status.
export { studyConfirmationRoutes, studyStatusGet, studyStatusPost } from "./study-confirmation.ts";
export {
  mentorshipRequestUnitsGet,
  ownUnitStudiesGet,
  unitMentorshipRequestPost,
  unitStudiesGet,
  unitStudyPut,
  unitStudyRoutes,
} from "./unit-studies.ts";
export {
  MENTOR_WORKING_STYLE_MAX,
  MentorWorkingStyleInput,
  MentorWorkingStyleParams,
  mentorWorkingStyleGet,
  mentorWorkingStylePut,
  mentorWorkingStyleRoutes,
} from "./mentor-working-style.ts";
export {
  MentorshipNotificationsPage,
  mentorshipConsultationRoutes,
} from "./mentorship-consultations.ts";
export { StudentWork, studentWorkRoutes } from "./student-work.ts";
export { KeyDatesBody, KeyDatesParams, keyDatesGet } from "./key-dates.ts";
export { teachingTeamRoutes } from "./teaching-team.ts";
export {
  institutionAssignmentTeamSettingPut,
  studentWorkTeamContributionGet,
  studentWorkTeamDocumentGet,
  studentWorkTeamPost,
  teacherWorkTeamContributionGet,
  teacherWorkTeamDocumentGet,
  teacherWorkTeamMemberPost,
  WORK_TEAM_CATEGORIES,
  WORK_TEAM_DOCUMENT_CHANGES_MAX,
  WORK_TEAM_FORMATIONS,
  WORK_TEAM_NOTICE,
  WORK_TEAM_SIZE_MAX,
  WORK_TEAM_SIZE_MIN,
  WORK_TEAM_WORK_STATES,
  workTeamRoutes,
} from "./work-team.ts";
export {
  MentorNoteInput,
  MentorshipNoteParams,
  mentorNotesGet,
  mentorNotesPost,
} from "./mentor-notes.ts";
export { merlinRosterRoutes } from "./merlin-roster.ts";
export {
  ROSTER_IMPORT_MAX_CSV_LENGTH,
  ROSTER_IMPORT_MAX_ROWS,
  ROSTER_IMPORT_REASONS,
  ROSTER_IMPORT_SOURCES,
  rosterImportRoutes,
} from "./roster-import.ts";
export {
  ISVU_COURSES_MAX,
  ISVU_GRADES_MAX_ROWS,
  isvuCoursesGet,
  isvuGradeRoutes,
  isvuGradesConfirmPost,
  isvuGradesPreviewPost,
  isvuRosterImportsPost,
  isvuSourceRoutes,
} from "./isvu-source.ts";
export { MERLIN_PACKAGE_STATES, merlinPackageRoutes } from "./merlin-packages.ts";
export { assistantRoutes } from "./assistant.ts";
export { statementRoutes } from "./statement.ts";
export { STAFF_AFFILIATION_SOURCES, staffAffiliationRoutes } from "./staff-affiliation.ts";
export { isvuSyncRoutes } from "./isvu-sync.ts";
export {
  accessLogRoutes,
  institutionWorkAccessGet,
  WORK_ACCESS_ROLES,
  WORK_ACCESS_SURFACES,
  WORK_ACCESS_TRAIL_MAX_PAGE,
  WORK_ACCESS_TRAIL_PAGE_SIZE,
  WORK_ACCESS_TRAIL_ROLES,
  workAccessGet,
} from "./access-log.ts";
export { IDENTITY_CHECKS, studentDataExportRoutes } from "./student-data-export.ts";
// POST-SRV-MOJI-PODACI: the download of the caller's own data.
export {
  MY_DATA_EXPORT_ALREADY_OPEN,
  MY_DATA_EXPORT_ALREADY_OPEN_KEY,
  MY_DATA_EXPORT_DAILY_LIMIT,
  MY_DATA_EXPORT_DAILY_LIMIT_KEY,
  myDataExportRoutes,
} from "./my-data-export.ts";
// PROC-DODATAK-SRV: the reception of the add-in for Word and LibreOffice.
export {
  ADDIN_PASTE_MAX_CHARACTERS,
  ADDIN_RECORD_MAX_BODY_BYTES,
  ADDIN_RECORDS_LIST_MAX,
  ADDIN_SNAPSHOT_MAX_CHARACTERS,
  ADDIN_TOKEN_PATTERN,
  AddinLink,
  addinLinkRoutes,
  AddinPairInput,
  AddinRecord,
  AddinRecordInput,
  AddinRecordSummary,
  AddinSource,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_MINUTES,
} from "./addin-link.ts";
export {
  NETWORK_CACHES,
  NETWORK_CHECK_COMPONENTS,
  NETWORK_TOOL_RUNS_PAGE,
  NETWORK_TOOLS,
  NetworkTool,
  NetworkToolRun,
  networkToolRunsPost,
  networkToolsGet,
  networkToolsRoutes,
  RUNNABLE_NETWORK_TOOLS,
} from "./network-tools.ts";
export { APP_ADMIN_RIGHT_SCOPES, AppAdminRight, appAdminGet, appAdminRoutes } from "./app-admin.ts";
export {
  INSTITUTION_USER_ROLES,
  INSTITUTION_USER_STATES,
  INSTITUTION_USERS_PAGE,
  INSTITUTION_USERS_SEARCH_NAME_MAX,
  InstitutionUser,
  InstitutionUserFound,
  institutionUsersGet,
  institutionUsersRoutes,
  institutionUsersSearchGet,
} from "./institution-users.ts";
export {
  FEEDBACK_SNIPPET_MAX_CHARACTERS,
  FEEDBACK_SNIPPET_MAX_COUNT,
  FeedbackSnippet,
  FeedbackSnippetInput,
  FeedbackSnippetList,
  FeedbackSnippetParams,
  FeedbackSnippetText,
  feedbackSnippetRoutes,
  teacherFeedbackSnippetsDelete,
  teacherFeedbackSnippetsGet,
  teacherFeedbackSnippetsPost,
  teacherFeedbackSnippetsPut,
} from "./feedback-snippets.ts";
export {
  LEKTA_FACULTY_REQUEST_DAILY_LIMIT,
  LEKTA_FACULTY_REQUEST_LIST_MAX,
  LEKTA_FACULTY_REQUEST_NAME_MAX_CHARACTERS,
  LektaFacultyRequestGroup,
  LektaFacultyRequestInput,
  LektaFacultyRequestList,
  appAdminLektaFacultyRequestsGet,
  lektaFacultyRequestsPost,
  LektaRequestName,
  lektaFacultyRequestRoutes,
} from "./lekta-faculty-requests.ts";
export {
  LEKTA_EDITOR_REPAIR_LIST_MAX,
  FacultySlug,
  LektaEditorRepairFaculty,
  LektaEditorRepairInput,
  LektaEditorRepairList,
  LektaEditorRepairState,
  appAdminLektaEditorRepairGet,
  appAdminLektaEditorRepairPut,
  lektaEditorRepairGet,
  lektaEditorRepairRoutes,
} from "./lekta-editor-repair.ts";
export {
  INFRASTRUCTURE_PERMISSION,
  INFRASTRUCTURE_PERMISSION_ACTIONS,
  INFRASTRUCTURE_PERMISSIONS_PAGE,
  InfrastructureGrant,
  InfrastructurePermissionEvent,
  infrastructurePermissionGet,
  infrastructurePermissionRoutes,
  opsInfrastructurePermissionsGet,
  opsInfrastructurePermissionsPost,
  opsInfrastructureRevocationsPost,
} from "./infrastructure-permission.ts";
export {
  INSTITUTION_EXIT_FAILURES,
  INSTITUTION_EXITS_PAGE,
  InstitutionExit,
  institutionExitRoutes,
  opsInstitutionExitRunsPost,
  opsInstitutionExitsGet,
  opsInstitutionExitsPost,
} from "./institution-exit.ts";
export {
  INFRASTRUCTURE_CONNECTION_STATES,
  INFRASTRUCTURE_DEFAULT_RANGE,
  INFRASTRUCTURE_RANGE_MS,
  INFRASTRUCTURE_RANGES,
  INFRASTRUCTURE_SAMPLE_INTERVAL_MS,
  INFRASTRUCTURE_SERIES_MAX,
  INFRASTRUCTURE_SERVERS_MAX,
  InfrastructureConnections,
  InfrastructureHost,
  InfrastructureMetrics,
  InfrastructurePoint,
  InfrastructureServer,
  infrastructureMetricsGet,
  infrastructureMetricsRoutes,
  type InfrastructureConnectionState,
  type InfrastructureRange,
} from "./infrastructure-metrics.ts";
export {
  PRACTICE_ENTRIES_MAX,
  PRACTICE_PLACEMENTS_MAX,
  PRACTICE_SIGNOFFS_MAX,
  practiceEntriesPost,
  practiceJournalRoutes,
  practicePlacementsPost,
  practiceSignoffsPost,
} from "./practice-journal.ts";
export {
  QUAL_CODES_MAX,
  QUAL_CODE_DESCRIPTION_MAX,
  QUAL_CODE_NAME_MAX,
  qualitativeCodesRoutes,
  studentQualCodeDelete,
  studentQualCodePatch,
  studentQualCodesGet,
  studentQualCodesPost,
} from "./qualitative-codes.ts";
export {
  PEER_REVIEW_ALLOCATIONS_MAX,
  PEER_REVIEW_RUBRICS_MAX,
  PEER_REVIEW_MIN_SUBMISSIONS,
  PEER_REVIEW_PER_STUDENT,
  peerReviewMinSubmissions,
  peerReviewRoundPut,
  peerReviewRoutes,
  studentPeerReviewPost,
} from "./peer-review.ts";
// SRV-SLIKA: the signed-in person's own profile photo.
export {
  PROFILE_PHOTO_MAX_BASE64,
  PROFILE_PHOTO_MAX_BODY_BYTES,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_MAX_PIXELS,
  PROFILE_PHOTO_PATH,
  ProfilePhoto,
  profilePhotoDelete,
  profilePhotoGet,
  profilePhotoImageGet,
  profilePhotoPut,
  profilePhotoRoutes,
} from "./profile-photo.ts";
// SRV-STANJE-APP: the application switch, read by anyone, switched by an operator.
export {
  APP_STATE_CACHE_MS,
  APP_STATE_CHANGES_PAGE,
  APP_STATE_MESSAGE_MAX,
  APP_STATE_REASON_MAX,
  APP_STATE_REASON_MIN,
  APP_STATES,
  AppStateChange,
  AppStateInput,
  appStateGet,
  appStateRoutes,
  type AppStateValue,
  opsAppStateGet,
  opsAppStatePut,
  PublicAppState,
} from "./stanje-app.ts";
// SRV-GDOCS: import from and export to Google Docs, off behind a switch.
export { gdocsConnectPost, gdocsRoutes, gdocsStatusGet, workGdocsExportPost } from "./gdocs.ts";
// SRV-PUSH: Web Push subscriptions and switches, off behind a switch.
export {
  pushPreferencesGet,
  pushPreferencesPut,
  pushRoutes,
  pushStatusGet,
  pushSubscriptionDelete,
  pushSubscriptionPut,
} from "./push.ts";
// SRV-ED-1: the teacher editor's template counts and revision plans.
export {
  COMMENT_BANK_MAX,
  REVISION_PLAN_ITEM_TEXT_MAX,
  REVISION_PLAN_ITEMS_MAX,
  REVISION_PLAN_REASON_MAX,
  REVISION_PLAN_STEPS_MAX,
  REVISION_PLANS_MAX,
  RevisionPlan,
  RevisionPlanItem,
  RevisionPlanStep,
  revisionPlanStepsPost,
  revisionPlansGet,
  revisionPlansPost,
  teacherCommentBankUsageGet,
  teacherCommentBankUsePost,
  teacherEditorRoutes,
  TemplateUsage,
} from "./teacher-editor.ts";
// SRV-PREDANO-4: the mentor's closing review of a submitted work, published to the student.
export {
  studentWorkConclusionExportGet,
  studentWorkConclusionGet,
  teacherWorkConclusionDraftGet,
  teacherWorkConclusionDraftPut,
  teacherWorkConclusionExportGet,
  teacherWorkConclusionGet,
  teacherWorkConclusionPackagesPost,
  teacherWorkConclusionPublishPost,
  teacherWorkConclusionPut,
  WORK_CONCLUSION_EXPORT_FORMAT,
  WORK_CONCLUSION_MAX_LENGTH,
  workConclusionRoutes,
} from "./work-conclusion.ts";
// SRV-PLAN-DORADE: the revision plan with marked comments and the student's review request.
export {
  MarkedRevisionPlan,
  MarkedRevisionPlanItem,
  markedRevisionPlansPost,
  REVISION_PLAN_LABELS,
  REVISION_PLAN_PRIORITIES,
  REVISION_PLAN_REVIEW_MESSAGE_MAX,
  RevisionPlanMark,
  revisionPlanMarksGet,
  revisionPlanMarksRoutes,
  RevisionPlanReview,
  revisionPlanReviewPost,
} from "./revision-plan-marks.ts";
export { studioExchangeGet, studioExchangePost, studioExchangeRoutes } from "./studio-exchange.ts";
export {
  studioAssessmentsGet,
  studioAssessmentsPost,
  studioAssessmentRoutes,
} from "./studio-assessment.ts";
// STUDIO-13-SRV: preparation, two mentors, reading notes, agreements and group guides.
export {
  PREP_ROUNDS_MAX,
  PREP_STEPS_MAX,
  PREP_ITEMS_MAX,
  PREP_ITEM_MAX,
  TWO_MENTORS_PROPOSALS_MAX,
  TWO_MENTORS_RETURNS_MAX,
  READING_NOTES_MAX,
  AGREEMENTS_MAX,
  GROUP_GUIDES_MAX,
  GROUP_GUIDE_STEPS_MAX,
  GROUP_GUIDE_STEP_MAX,
  GROUP_GUIDE_TITLE_MAX,
  GROUP_GUIDE_GROUP_MAX,
  workPrepGet,
  teacherPrepPost,
  studentPrepPost,
  teacherTwoMentorsGet,
  teacherTwoMentorsPost,
  workReadingNotesGet,
  teacherReadingNotePost,
  workAgreementsGet,
  teacherAgreementPost,
  studentAgreementPost,
  teacherGroupGuidesGet,
  teacherGroupGuidesPost,
  studentGroupGuidesGet,
  studentGroupGuideStepPost,
  studioMentoringRoutes,
} from "./studio-mentoring.ts";
// STUDIO-15-SRV: the live defence of a work between its teachers and its student.
export {
  DEFENCE_ROUNDS_MAX,
  DEFENCE_STEPS_MAX,
  studentDefencePost,
  teacherDefencePost,
  workDefenceGet,
  workDefenceRoutes,
} from "./work-defence.ts";
export {
  REPORT_EXCLUSION_MAX_BODY_BYTES,
  REPORT_EXCLUSION_REASONS,
  REPORT_EXCLUSION_TEXT_MAX,
  REPORT_EXCLUSIONS_MAX,
  ReportExclusion,
  type ReportExclusionReason,
  reportExclusionRestorePost,
  reportExclusionRoutes,
  reportExclusionsGet,
  reportExclusionsPost,
} from "./report-exclusions.ts";
export {
  SIMILARITY_MATCH_CATEGORIES,
  SIMILARITY_UNREADABLE_REASONS,
  AssignmentSimilarity,
  SimilarityExclusion,
  SimilarityReport,
  SimilaritySettings,
  SimilaritySettingsInput,
  SimilarityState,
  teacherAssignmentSimilarityGet,
  teacherAssignmentSimilarityPut,
  workSimilarityExclusionRestorePost,
  workSimilarityExclusionsPost,
  workSimilarityGet,
  workSimilarityPost,
  workSimilarityRoutes,
  workSimilaritySourceGet,
} from "./work-similarity.ts";
export {
  LTI_COMMENT_MAX,
  LTI_FORM_MAX_BYTES,
  LTI_LAUNCH_PAGE,
  LTI_MAX_BODY_BYTES,
  LTI_MEMBERS_MAX,
  LTI_SCORE_MAX,
  LtiClaim,
  lti13Routes,
  ltiDeepLinkPost,
  ltiJwksGet,
  ltiLaunchClaimPost,
  ltiLaunchPost,
  ltiInitiationGet,
  ltiInitiationPost,
  ltiMembersGet,
  ltiResourceLinkPost,
  ltiScoresPost,
} from "./lti13.ts";
