// Public interface of server/http, the only composition root; only the entry
// point (server/server.ts) and test-server import it (docs/server-map.md §2).
// DAN-1567: server.ts imports only http, settings and config.
export {
  createErrorReporter,
  createUncaughtCapture,
  exitAfterReports,
  installUncaughtCapture,
} from "../log/index.ts";
export { createAuthRoutes, loadAuthDeps } from "./auth.ts";
export { createStudentNotesRoutesFor } from "./student-notes.ts";
export {
  createWorkSourceBibliographyRoutesFor,
  createWorkSourceCheckRouteFor,
  createWorkSourceExistenceRouteFor,
  createWorkSourceRoutesFor,
} from "./work-sources/index.ts";
export { CROSSREF_GATE, OPENALEX_GATE } from "./crossref-gate.ts";
export { createSourceNotebookRoutesFor } from "./source-notebook/index.ts";
export { createSourceAnnotationRoutesFor } from "./source-annotations/index.ts";
export { createSourceProofRoutesFor } from "./source-proofs/index.ts";
export { createCollaborationCommentsRouteFor } from "./collaboration-comments/index.ts";
export { createCommentConfirmationRouteFor } from "./collaboration-comments/index.ts";
export { createCommentCriterionRouteFor } from "./collaboration-comments/index.ts";
export { createCommentPlaceRouteFor } from "./collaboration-comments/index.ts";
export { createPlacedCommentRouteFor } from "./collaboration-comments/index.ts";
export {
  createRevisionRequestsRouteFor,
  createRevisionSendRouteFor,
} from "./revision-requests/index.ts";
export { createConsultationSlotRoutesFor } from "./consultation-slots/index.ts";
export { createWorkInterviewRoutesFor } from "./work-interview/index.ts";
export { createWorkInterviewPdfRouteFor } from "./work-interview/pdf/index.ts";
export { createMentorshipRequestRoutesFor } from "./mentorship/index.ts";
export { createMentorshipStudentRoutesFor } from "./mentorship/index.ts";
export { createMentorshipConsultationRoutesFor } from "./mentorship-consultations/index.ts";
export { createStudentWorkRoutesFor } from "./student-work/index.ts";
export { createKeyDatesRoutesFor } from "./key-dates/index.ts";
export { createTeachingTeamRoutesFor } from "./teaching-team/index.ts";
export { createMentorNotesRoutesFor } from "./mentor-notes/index.ts";
export { createMentorWorkingStyleRoutesFor } from "./mentor-working-style/index.ts";
export { createPracticeJournalRoutesFor } from "./practice-journal/index.ts";
export { createWorkTeamRoutesFor } from "./work-team/index.ts";
export { createPeerReviewRoutesFor } from "./peer-review/index.ts";
export { createQualitativeCodesRoutesFor } from "./qualitative-codes.ts";
export { createThesisRoutesFor } from "./thesis/index.ts";
export { createThesisTopicRoutesFor } from "./thesis-topic/index.ts";
export { createRepositoryDetailsRoutesFor } from "./repository-details/index.ts";
export { createThesisCommitteeRoutesFor } from "./thesis-committee/index.ts";
export { createThesisOverviewRoutesFor } from "./thesis-overview/index.ts";
export {
  createConsultationRecordRoutes,
  createConsultationRecordRoutesFor,
} from "./consultation-records/index.ts";
export { createEventDisputeRoutes, createEventDisputeRoutesFor } from "./event-disputes/index.ts";
export {
  createEventExplanationRoutes,
  createEventExplanationRoutesFor,
} from "./event-explanations/index.ts";
export {
  createAttachmentRoutesFor,
  createImportImageStoreFor,
  type ImportImageStore,
} from "./attachments/index.ts";
export { createResearchAttachmentRoutesFor } from "./research-attachments/index.ts";
export { createWorkDrawingRoutesFor } from "./work-drawings/index.ts";
export {
  createPushRoutes,
  createPushRoutesFor,
  pushConfigOf,
  type PushConfig,
} from "./push/index.ts";
export {
  createStudentDataExportRoutes,
  createStudentDataExportRoutesFor,
  studentDataExportStorage,
} from "./student-data-export/index.ts";
export { createMyDataExportRoutes, createMyDataExportRoutesFor } from "./my-data-export/index.ts";
export { createWorkMilestonesRoutesFor } from "./work-milestones/index.ts";
export { createMilestoneTemplateRoutesFor } from "./milestone-template/index.ts";
export { createAssignmentRubricRoutesFor } from "./assignment-rubric/index.ts";
export { createRubricVariantRoutesFor } from "./rubric-variants/index.ts";
export { createStudentTaskPlanRoutesFor } from "./student-task-plan/index.ts";
export { createWritingPaceRouteFor } from "./writing-pace/index.ts";
export {
  createAssignmentMilestonesRoutes,
  createAssignmentMilestonesRoutesFor,
} from "./assignment-milestones/index.ts";
export { createAssignmentCodeTestsRoutesFor } from "./assignment-code-tests/index.ts";
export { createQuestionnaireRoutesFor } from "./questionnaires/index.ts";
export { createWorkRubricRoutesFor } from "./work-rubric/index.ts";
export { createChangeCriteriaRoutesFor } from "./change-criteria/index.ts";
export { createWorkTemplateRoutesFor } from "./work-template/index.ts";
export { createAssignmentTemplateRoutesFor } from "./assignment-template/index.ts";
export { createAssignmentTitlePageRoutesFor } from "./assignment-title-page/index.ts";
export { createAnonymousGradingRoutesFor } from "./anonymous-grading/index.ts";
export { createFormatRulesRoutesFor } from "./format-rules/index.ts";
export { createWorkRulesRoutesFor } from "./work-rules/index.ts";
export { createReturnForRevisionRoutesFor } from "./return-for-revision/index.ts";
export { createTextCheckConfigRoute } from "./text-check-config/index.ts";
export { createTeacherWorkRoutesFor } from "./teacher-work/index.ts";
export { createTeacherSubmittedVersionRoutesFor } from "./teacher-submitted-version/index.ts";
export { createWorkFileRoutesFor } from "./work-file/index.ts";
export { createTeacherSourceRoutesFor } from "./teacher-sources/index.ts";
export { createFacultyThresholdRoutesFor } from "./faculty-thresholds/index.ts";
export { createTeacherSecondFactorRoutesFor } from "./teacher-second-factor.ts";
export { createAiLevelRoutesFor } from "./ai-levels.ts";
export { createOriginCompositionRoutesFor } from "./origin-composition/index.ts";
export { createAssistantMatchRoutesFor } from "./assistant-match/index.ts";
export { createReportExclusionRoutesFor } from "./report-exclusions/index.ts";
export { createWorkSimilarityRoutesFor } from "./work-similarity/index.ts";
export { createLti13RoutesFor, lti13ConfigFrom, lti13Problems } from "./lti13/index.ts";
export { createAiTransferRoutesFor } from "./ai-transfer/index.ts";
export { createInputRhythmRoutesFor } from "./input-rhythm/index.ts";
export { createCourseAnalyticsRoutesFor } from "./course-analytics/index.ts";
export { createAutotyperFlagRouteFor } from "./autotyper-flag/index.ts";
export { createReviewFlagsRouteFor } from "./review-flags/index.ts";
export {
  createParagraphRestoreRoutesFor,
  createRevisionRestoreRouteFor,
} from "./revision-restore/index.ts";
export { createRevisionPointRoute, createRevisionPointRouteFor } from "./revision-point/index.ts";
export { createSourceCheckRoutesFor } from "./source-checks/index.ts";
export { createReplayMomentsRoutes, createReplayMomentsRoutesFor } from "./replay-moments/index.ts";
export {
  createWorkRecordStateRoutes,
  createWorkRecordStateRoutesFor,
} from "./work-record-state/index.ts";
export {
  createWorkRulesAtStartRoutes,
  createWorkRulesAtStartRoutesFor,
} from "./work-rules-at-start/index.ts";
export { createVersionNotesRoutes, createVersionNotesRoutesFor } from "./version-notes/index.ts";
export { createEditingPlaceRoutes, createEditingPlaceRoutesFor } from "./editing-place/index.ts";
export { createTeacherWorkingCriteriaRoutesFor } from "./teacher-working-criteria/index.ts";
export { createTeacherPrivateNotesRoutesFor } from "./teacher-private-notes/index.ts";
export { createStudioExchangeRoutesFor } from "./studio-exchange/index.ts";
export { createStudioAssessmentRoutesFor } from "./studio-assessment/index.ts";
export { createTeacherStudioRoutesFor } from "./teacher-studio/index.ts";
export { createStudentStudioRoutesFor } from "./student-studio/index.ts";
export { createTeacherReadingProgressRoutesFor } from "./teacher-reading-progress/index.ts";
export { createTeacherSubmissionVersionRoutesFor } from "./teacher-submission-versions/index.ts";
export {
  createTeacherConsultationMinutesRoutes,
  createTeacherConsultationMinutesRoutesFor,
} from "./teacher-consultation-minutes/index.ts";
export { createWorkRevisionDueRoutesFor } from "./work-revision-due/index.ts";
export { createWorkRetentionRoutesFor } from "./work-retention/index.ts";
export { createWorkConclusionRoutesFor } from "./work-conclusion/index.ts";
export { createTeacherRoleRoutes, createTeacherRoleRoutesFor } from "./teacher-roles/index.ts";
export {
  createMentorshipTransferRoutes,
  createMentorshipTransferRoutesFor,
} from "./mentorship-transfer/index.ts";
// PRISTUP-ODLAZAK-SRV: a person leaves the institution.
export {
  createPersonOffboardingRoutes,
  createPersonOffboardingRoutesFor,
} from "./person-offboarding/index.ts";
// ARH-D1: the administrator appoints administrators and network engineers.
export {
  createInstitutionAppointmentRoutes,
  createInstitutionAppointmentRoutesFor,
} from "./institution-appointments/index.ts";
// PRISTUP-ROK-SRV: the end date of a role.
export { createRoleExpiryRoutes, createRoleExpiryRoutesFor } from "./role-expiry/index.ts";
// NAS-ROK-1-SRV: the end of a role and the work of people without one.
export { createRoleEndsRoutes, createRoleEndsRoutesFor } from "./role-ends/index.ts";
// IDN-1-SRV: the institution confirms a student's study status.
export {
  createStudyConfirmationRoutes,
  createStudyConfirmationRoutesFor,
} from "./study-confirmation/index.ts";
// NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute and the student's notice.
export {
  createMentorSubstitutionRoutes,
  createMentorSubstitutionRoutesFor,
} from "./mentor-substitution/index.ts";
export { createCourseAggregateRouteFor } from "./course-aggregate/index.ts";
export {
  createInstitutionUsageMetricsRouteFor,
  createPilotMetricsRouteFor,
} from "./pilot-metrics/index.ts";
export { createMentorWorkloadRouteFor } from "./mentor-workload/index.ts";
export { createInstitutionReportsRouteFor } from "./institution-reports/index.ts";
export { createInstitutionUsageRouteFor } from "./institution-usage/index.ts";
export { createSessionsLiveRoutes, createSessionsLiveRoutesFor } from "./sessions-live/index.ts";
export {
  createProfileSessionsRoutes,
  createProfileSessionsRoutesFor,
} from "./profile-sessions/index.ts";
export { createNetworkToolsRoutes, createNetworkToolsRoutesFor } from "./network-tools/index.ts";
export { createAppAdminRoute, createAppAdminRouteFor } from "./app-admin/index.ts";
export { createFeedbackSnippetRoutesFor } from "./feedback-snippets/index.ts";
export { createTeacherEditorRoutesFor } from "./teacher-editor/index.ts";
export { createRevisionPlanMarksRoutesFor } from "./revision-plan-marks/index.ts";
export { createLektaFacultyRequestRoutesFor } from "./lekta-faculty-requests/index.ts";
export { createLektaEditorRepairRoutesFor } from "./lekta-editor-repair/index.ts";
export {
  createInfrastructurePermissionRoutes,
  createInfrastructurePermissionRoutesFor,
} from "./infrastructure-permission/index.ts";
export {
  createInstitutionExitRoutes,
  createInstitutionExitRoutesFor,
} from "./institution-exit/index.ts";
export {
  createOpsAlarmBoardRoutes,
  createOpsAlarmBoardRoutesFor,
} from "./ops-alarm-board/index.ts";
export {
  createOperatorActionRoutes,
  createOperatorActionRoutesFor,
} from "./operator-actions/index.ts";
export {
  createInfrastructureHostSampler,
  createInfrastructureMetricsRoute,
  createInfrastructureMetricsRouteFor,
} from "./infrastructure-metrics/index.ts";
export { createAppStateRoutes, createAppStateRoutesFor } from "./stanje-app/index.ts";
export { createOpsEventsRouteFor } from "./ops-events/index.ts";
export { createActionLogRoutes, createActionLogRoutesFor } from "./action-log/index.ts";
export { createOpsBackupsRoute, createOpsBackupsRouteFor } from "./ops-backups/index.ts";
export { createOpsCertificatesRouteFor } from "./ops-certificates/index.ts";
export { createOpsStatusRouteFor } from "./ops-status/index.ts";
export {
  apsSignInRefusalRedirect,
  apsSignInRefusedLine,
  createOpsApsSignInRoute,
} from "./ops-aps-sign-in/index.ts";
export { isRefused, markRefused, type RefusalRedirect } from "./operator-policy-layer.ts";
export {
  checkExchangeBody,
  createInternalOperatorSignInRoute,
  INTERNAL_OPERATOR_SIGN_IN_POST,
  OPERATOR_EXCHANGE_TOKEN_VARIABLE,
  operatorExchangeToken,
} from "./internal-operator-sign-in.ts";
export {
  ANALYSIS_ENABLED,
  ANALYSIS_LOCAL_VARIABLE,
  analysisEnabledFor,
  createAnalysisRoutesFor,
} from "./analysis/index.ts";
export {
  createOperatorProblemReportRoutes,
  createOperatorProblemReportRoutesFor,
  createProblemReportInboxRoutes,
  createProblemReportInboxRoutesFor,
} from "./problem-report-inbox/index.ts";
export {
  createAdminActionLogRoute,
  createAdminActionLogRouteFor,
  createAdminActionLogPageRoute,
  createAdminActionLogSecondPageRoute,
  createAdminActionLogPageRouteFor,
  createAdminActionLogSecondPageRouteFor,
} from "./admin-action-log/index.ts";
export { createRetentionRouteFor } from "./retention/index.ts";
export { createFacultyRuleRoutesFor } from "./faculty-rules/index.ts";
export {
  createFacultyExamTermRoutesFor,
  createFacultyExamTermV2RoutesFor,
} from "./faculty-exam-terms/index.ts";
export { createFacultyExamTermProposalRoutesFor } from "./faculty-exam-term-proposals/index.ts";
export { createCourseRolloutRoutesFor } from "./course-rollouts/index.ts";
export { createMePinsRoutesFor } from "./me-pins/index.ts";
export { createProfilePhotoRoutesFor } from "./profile-photo/index.ts";
export { createProfilePresenceRoutesFor } from "./profile-presence/index.ts";
export { createProfileAppearanceRoutesFor } from "./profile-appearance/index.ts";
export { createProfileAwayRoutesFor } from "./profile-away/index.ts";
export { addinReceptionMounted, createAddinLinkRoutesFor } from "./addin-link/index.ts";
export { createAssistantSettingRouteFor } from "./assistant-setting/index.ts";
export { createInstitutionConfigRoutesFor } from "./institution-config/index.ts";
export { createInstitutionBrandingRoutesFor } from "./institution-branding/index.ts";
// NF-O-USTANOVE-SRV: the operator brings a new institution in.
export {
  createInstitutionOnboardingRoutes,
  createInstitutionOnboardingRoutesFor,
  onboardingIssuer,
} from "./institution-onboarding/index.ts";
// PRISTUP-POPIS-SRV: the access list of the institution and its CSV extract.
export {
  createAccessListExportRoute,
  createAccessListRoute,
  createAccessListRoutesFor,
} from "./access-list/index.ts";
// ADM-KOR-1-SRV: a page of the users of the institution.
export {
  createInstitutionUsersRoute,
  createInstitutionUsersRoutesFor,
  createInstitutionUsersSearchRoute,
} from "./institution-users/index.ts";
export { createWorkAccessRoute, createWorkAccessRouteFor } from "./access-log/index.ts";
export {
  createWorkAccessTrailRoute,
  createWorkAccessTrailRouteFor,
  workAccessTrailFilterOf,
} from "./access-log/index.ts";
export {
  createDeadlineExtensionRoutes,
  createDeadlineExtensionRoutesFor,
} from "./deadline-extensions/index.ts";
export { createStudentDeadlineHistoryRouteFor } from "./student-deadline-history.ts";
export {
  createSubmissionWithdrawalRoutes,
  createSubmissionWithdrawalRoutesFor,
} from "./submissions/index.ts";
export {
  createAssignmentCopyRoute,
  createAssignmentCopyRouteFor,
} from "./assignment-copy/index.ts";
export { createCourseCopyRoute, createCourseCopyRouteFor } from "./course-copy/index.ts";
export {
  createAdminCourseHandoverRoute,
  createAdminCourseOpeningResolutionRoute,
  createAdminCourseOpeningsRoute,
  createCourseOpeningRoutes,
  createCourseOpeningRoutesFor,
  createTeacherCourseOpeningRoute,
} from "./course-openings/index.ts";
export { createCourseUnitRoutes, createCourseUnitRoutesFor } from "./course-units/index.ts";
export { createAiRecordRoutes, createAiRecordRoutesFor } from "./ai-records/index.ts";
export { createRhythmUnitRoutes, createRhythmUnitRoutesFor } from "./rhythm-units/index.ts";
export {
  createAdminYearOpeningPreviewRoute,
  createAdminYearOpeningsRoute,
  createYearOpeningRoutes,
  createYearOpeningRoutesFor,
} from "./year-openings/index.ts";
export {
  createStatusExportRoutesFor,
  createTeacherSubmissionDetailRoutesFor,
} from "./teacher-submissions/index.ts";
export {
  createTeacherDeclarationConversationRouteFor,
  createTeacherDeclarationRouteFor,
  createTeacherDeclarationV2RouteFor,
  createTeacherDeclarationV3RouteFor,
  createTeacherDeclarationV4RouteFor,
} from "./teacher-declaration/index.ts";
export { createTeacherSubmissionNotesRouteFor } from "./teacher-submission-notes/index.ts";
export { createMerlinRosterRoutes, createMerlinRosterRoutesFor } from "./merlin-roster/index.ts";
export {
  createMerlinPackageRoutes,
  createMerlinPackageRoutesFor,
} from "./merlin-packages/index.ts";
export {
  createAssistantRoutes,
  createAssistantRoutesFor,
  // PROC-RAZGOVOR-SRV: suggested questions for the conversation about a submitted work.
  createInterviewQuestionSuggestionRoutes,
  createInterviewQuestionSuggestionRoutesFor,
  // FUN-ASISTENT-POVRATNA-SRV: feedback of the assistant on a practice assignment.
  createPracticeFeedbackRoutes,
  createPracticeFeedbackRoutesFor,
  createPracticeFeedbackSwitchRoutes,
  createPracticeFeedbackSwitchRoutesFor,
  openAiProviderFrom,
  type OpenAiEnv,
} from "./assistant/index.ts";
// AI-EU-ADRESA: the OpenAI base address from a closed list, Europe by default.
export { openAiBaseUrlOf, openAiBaseUrlProblems } from "../external/assistant/index.ts";
export { createSourceLookupRoutesFor } from "./source-lookup.ts";
export { createSourceSearchRouteFor } from "./source-search.ts";
export { createCitationCheckRoutesFor } from "./citation-check.ts";
export { createPublicVerificationRoutesFor } from "./public-verification.ts";
export {
  CLIENT_CONTEXT_MAX_BYTES,
  createClientContextRoute,
  parseClientContext,
  type ClientContext,
  type ClientContextOptions,
} from "./client-context.ts";
export {
  CLIENT_ERROR_MAX_BYTES,
  createClientErrorRoute,
  parseClientError,
  type ClientError,
  type ClientErrorOptions,
} from "./client-error.ts";
export {
  CSP_REPORT_LOG_MAX_PER_MINUTE,
  createCspReportRoutes,
  type CspReportOptions,
} from "./csp-reports.ts";
export { createDownloadsManifestRoute } from "./downloads-manifest.ts";
export {
  createTeacherSubmissionsBulkRoutes,
  createTeacherSubmissionsBulkRoutesFor,
  type TeacherSubmissionsBulkDeps,
} from "./teacher-submissions-bulk/index.ts";
export {
  createSubmissionPackageRoutes,
  createSheetCsvRoute,
  createSheetCsvRouteFor,
  createSubmissionPackageRoutesFor,
  createSheetXlsxRouteFor,
  createVerifiedSheetXlsxRouteFor,
  createWorkPdfRouteFor,
  createWorkPdfWithUncitedRouteFor,
  createWorkPdfChoiceRouteFor,
  type SubmissionPackageRouteDeps,
} from "./export/index.ts";
export {
  failureHtml,
  finishLogin,
  LOGIN_COOKIE_MAX_AGE,
  LOGIN_COOKIE_NAME,
  loginAttemptOf,
  logout,
  logoutAll,
  startLogin,
  type AuthDeps,
} from "./auth-flow.ts";
export { AREA_NAMES, routesOf, type AreaWithRoutes } from "./areas.ts";
export { createDatabases, type Databases } from "./databases.ts";
export {
  catalogErrorFor,
  catalogErrorOf,
  createServerErrorReporter,
  ERROR_CATALOG,
  reportServerError,
  SERVER_ERROR_CLASSES,
  SESSION_EXPIRED,
  type CatalogError,
  type ServerErrorClass,
  type ServerErrorRecord,
  type ServerErrorReporter,
  type ServerErrorSite,
} from "./error-catalog.ts";
export {
  createEvidenceCommitRouteFor,
  createEvidenceReplayAuthorsRouteFor,
  createEvidenceReplayRouteFor,
  createTeamChangesRouteFor,
  evidenceIngestDependencies,
  type EvidenceIngestDependencies,
  REFUSING_SIGNER,
  STORAGE_NOT_CONFIGURED,
} from "./evidence-deps.ts";
export {
  COMMIT_TIMEOUT_MS,
  createEvidenceCommitRoute,
  type EvidenceCommitOptions,
} from "./evidence-commit.ts";
export {
  createEvidenceOpenRoute,
  OPEN_MAX_BYTES,
  OPEN_PROTOCOLS,
  OPEN_TIMEOUT_MS,
  type EvidenceOpenOptions,
} from "./evidence-open.ts";
export {
  createEvidenceReplayAuthorsRoute,
  createEvidenceReplayRoute,
  parseReplayRequest,
  REPLAY_MAX_BYTES,
  REPLAY_PROTOCOLS,
  REPLAY_TIMEOUT_MS,
  replayAnswer,
  type EvidenceReplayOptions,
} from "./evidence-replay.ts";
export {
  createTeamChangesRoute,
  parseTeamChangesRequest,
  teamChangesAnswer,
  type TeamChangesRouteOptions,
} from "./team-changes.ts";
export { TEAM_CHANGES_PLACES, TEAM_CHANGES_WAIT_MS } from "./team-changes-gate.ts";
export {
  parseClosedObject,
  readEvidenceBody,
  sendEvidenceAnswer,
  type EvidenceAnswer,
  type GuardedBody,
} from "./evidence-request.ts";
export { evidenceSession, type EvidenceRefusal, type EvidenceSession } from "./evidence-session.ts";
export { CHECK_DEADLINE_MS, createHealthRoute, type HealthState } from "./health.ts";
export {
  createInstitutionCourseRoutes,
  createInstitutionCourseRoutesFor,
  decodeOnce,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  type InstitutionCourseRouteOptions,
} from "./institution-courses.ts";
export {
  ACKNOWLEDGMENT_BODY_TIMEOUT_MS,
  type AcknowledgmentRouteOptions,
  createAcknowledgmentRoute,
  createAcknowledgmentRouteFor,
} from "./acknowledgment.ts";
export {
  createLiveRoutes,
  createLiveRoutesFor,
  LIVE_BODY_TIMEOUT_MS,
  LIVE_STATE_HEADER,
  type LiveRouteOptions,
} from "./live.ts";
export {
  createSubmissionRoute,
  createSubmissionRouteFor,
  SUBMISSION_MAX_BYTES,
  SUBMISSION_TIMEOUT_MS,
  submissionAnswer,
  SUBMISSION_TSA_FLAG,
  submissionTimeStampingFor,
  type SubmissionOutcome,
  type SubmissionMajor,
  type SubmissionRouteOptions,
  type SubmitWork,
} from "./submission.ts";
export {
  createDeclarationRequiredRoutes,
  createDeclarationRequiredRoutesFor,
} from "./declaration-required.ts";
export { createProfileToolsRoutes, createProfileToolsRoutesFor } from "./profile-tools.ts";
export {
  createWorkAccommodationRoutes,
  createWorkAccommodationRoutesFor,
  type WorkAccommodationPort,
} from "./work-accommodation.ts";
export { createLateRuleRoutes, createLateRuleRoutesFor } from "./late-rule/index.ts";
export { createSourceRuleRoutes, createSourceRuleRoutesFor } from "./source-rule/index.ts";
export { createOwnReuseRoute, createOwnReuseRouteFor } from "./own-reuse/index.ts";
export {
  createSubmissionContentsRoutes,
  createSubmissionContentsRoutesFor,
} from "./submission-contents/index.ts";
export {
  createSubmissionReflectionRoutes,
  createSubmissionReflectionRoutesFor,
} from "./submission-reflections/index.ts";
export { createLateSubmissionRoutes, createLateSubmissionRoutesFor } from "./late-submission.ts";
export {
  createSubmissionReconstructionRoutes,
  createSubmissionReconstructionRoutesFor,
} from "./submission-reconstruction.ts";
export { createCourseAssistantRoutes, createCourseAssistantRoutesFor } from "./course-assistant.ts";
export { createQualitativeMaterialsRoutesFor } from "./qualitative-materials.ts";
export { createQualitativeSegmentsRoutesFor } from "./qualitative-segments.ts";
export {
  createQuestionnaireResponsesRoutes,
  createQuestionnaireResponsesRoutesFor,
  type QuestionnaireResponsesPort,
} from "./questionnaire-responses.ts";
export {
  createQuestionnaireExportRoutes,
  createQuestionnaireExportRoutesFor,
  type QuestionnaireExportPort,
} from "./questionnaire-export.ts";
export {
  createQuestionnaireResultsRoutes,
  createQuestionnaireResultsRoutesFor,
  type QuestionnaireResultsPort,
} from "./questionnaire-results.ts";
export {
  createDeclarationQuestionRoutes,
  createDeclarationQuestionRoutesFor,
} from "./declaration-question.ts";
export {
  createProcessSummaryDetailsRouteFor,
  createProcessSummaryRoute,
  createProcessSummaryRouteFor,
  parseProcessSummaryBody,
  PROCESS_SUMMARY_TIMEOUT_MS,
  type ProcessSummaryRouteOptions,
  type ReadProcessSummary,
} from "./process-summary.ts";
export {
  createTeacherFastPathRoute,
  createTeacherFastPathRouteFor,
  parseTeacherFastPathBody,
  TEACHER_FAST_PATH_TIMEOUT_MS,
  type ReadTeacherFastPath,
  type TeacherFastPathRouteOptions,
} from "./teacher-fast-path.ts";
export {
  ADDIN_ROUTES,
  CSP_REPORT_ROUTES,
  LTI_PLATFORM_ROUTES,
  declaredLengthRefusal,
  readBodyWithLimit,
  type LimitedBodyResult,
} from "./mutation-request.ts";
export {
  knownError,
  problemOf,
  sendBareRefusal,
  sendHtmlProblem,
  sendDeclaredResponse,
  sendProblem,
  sendProblemWith,
  sendRouteRefusal,
  type Problem,
} from "./problem.ts";
export { createStatusRouteFor } from "./status/index.ts";
export { singleFlight } from "./ready-outcomes.ts";
export {
  createReadyCheck,
  READY_TIMEOUT_MS,
  type ReadyCapability,
  type ReadyCapabilityName,
  type ReadyCheckOptions,
  type ReadyProbe,
  type ReadyReport,
  type ReadyStatus,
} from "./ready.ts";
export { createReadyRoute, type ReadyRouteOptions } from "./ready-route.ts";
export {
  CAPABILITY_TIMEOUT_MS,
  loggedReadyCheck,
  MIGRATIONS_MISSING,
  MIGRATIONS_RUNNING,
  readinessCapabilities,
  readinessCheckFor,
  type ReadinessDependencies,
} from "./ready-capabilities.ts";
export { logStartupFailed, logStartupRefused } from "./startup-log.ts";
// The worker process's composition (F4-PM2-R01B); only server/worker-main.ts uses it.
export {
  createWorkerProcess,
  WORKER_EVIDENCE_DOMAIN_VARIABLE,
  workerEnvironmentProblems,
  type WorkerProcess,
} from "./worker-composition.ts";
export { REQUEST_ID_HEADER, requestIdOf, requestIdQuiet } from "./request-id.ts";
export {
  createOperatorTrail,
  operatorTrailFor,
  type OperatorTrail,
  type OperatorTrailOptions,
  type TrailRefusal,
} from "./operator-trail.ts";
export { ADMIN_TRAIL_ACTIONS, withAdminTrail } from "./admin-trail.ts";
export {
  needsSecondFactor,
  secondFactorReason,
  withSecondFactorGate,
} from "./second-factor-gate.ts";
export { withFreshSecondFactor } from "./fresh-second-factor.ts";
export { NO_TEACHING_RECORD, teachingRecordFor, type TeachingRecord } from "./teaching-record.ts";
export { withDeviceLabel } from "./device-label.ts";
export { parseJson } from "./request-json.ts";
export { isRealDate, ROW_JUDGED_IMPORTS, storableText } from "./storable-body.ts";
export { refuse } from "./security-headers.ts";
export { createRateLimitLog } from "./rate-limit-layer.ts";
export {
  createAccountRateLimiter,
  createAddressRateLimiter,
  createEgressRateLimiter,
  createLiveRateLimits,
  readRateLimitConfig,
} from "./rate-limit/index.ts";
export {
  enforceSecurityHeaders,
  guardIdleSessions,
  PRODUCTION_SECURITY,
  type SecurityMode,
} from "./security/index.ts";
export {
  createRouter,
  routePath,
  type Handler,
  type Route,
  type Router,
  sendJson,
} from "./router.ts";
export {
  createLayers,
  createPipeline,
  PIPELINE_STEPS,
  trafficLogFor,
  type App,
  type Layer,
  type Layers,
  type Step,
} from "./pipeline.ts";
export {
  createOperatorDenialLog,
  OPERATOR_DENIAL_REASONS,
  operatorDenialRecord,
  type OperatorDenialLog,
  type OperatorDenialReason,
} from "./operator-denial-log.ts";
export {
  NO_OPERATORS,
  NO_SECOND_FACTOR,
  type OperatorList,
  operatorPolicyLayer,
  type SecondFactor,
} from "./operator-policy-layer.ts";
export { clientIpOf, parseTrustedProxies, type TrustedProxies } from "../traffic/index.ts";
export { createOperatorPolicyFor, operatorNetworkProblems } from "./operator-policy-source.ts";
export { type EdgeIpKeys, parseEdgeIpKeys } from "../traffic/index.ts";
export { cloudflareOperatorProblems } from "../traffic/index.ts";
export {
  createFreshSecondFactorReader,
  createDeviceLabelReader,
  createIdleMinutesFor,
  facultyRulesProblems,
} from "../database/index.ts";
export {
  createSettingsValuesPutRoute,
  createSettingsValuesPutRouteFor,
  SETTINGS_PUT_MAX_BYTES,
  SETTINGS_PUT_TIMEOUT_MS,
  type SettingsValuesPutOptions,
} from "./settings-values.ts";
export {
  createPersonalSettingsRoutes,
  createPersonalSettingsRoutesFor,
  createSettingsReadRoutes,
} from "./settings/index.ts";
export {
  createInterfaceLocaleRoutes,
  createInterfaceLocaleRoutesFor,
  INTERFACE_LOCALE_MAX_BYTES,
  INTERFACE_LOCALE_TIMEOUT_MS,
  type InterfaceLocaleRouteOptions,
} from "./profile-interface-locale.ts";
export {
  createMeRoute,
  createMeRouteFor,
  createMeStandingReader,
  type MeStanding,
  type MeStandingReader,
} from "./profile-me.ts";
export {
  createStaffAffiliationRoute,
  createStaffAffiliationRouteFor,
} from "./staff-affiliation.ts";
export { createIsvuSyncRoute, createIsvuSyncRouteFor } from "./isvu-sync.ts";
export { createStudentAssignmentWorkRouteFor } from "./student-assignment-work.ts";
export { createStudentMyAssignmentsRouteFor } from "./student-my-assignments.ts";
export { createStudentCoursePageRoute, createStudentCoursePageRouteFor } from "./student/index.ts";
export {
  createCourseAnnouncementsRoutes,
  createCourseAnnouncementsRoutesFor,
} from "./course-announcements/index.ts";
export { createMessagesRoutes, createMessagesRoutesFor } from "./messages/index.ts";
// NF-N-PRIGOVOR-SRV: the student's objection to a published assessment and the teacher's answer.
export {
  createAssessmentObjectionRoutes,
  createAssessmentObjectionRoutesFor,
} from "./assessment-objections/index.ts";
export {
  createCourseWeeklyPlanRoutes,
  createCourseWeeklyPlanRoutesFor,
} from "./course-weekly-plan/index.ts";
export {
  createTeacherCoursePassingRulesRoutes,
  createTeacherCoursePassingRulesRoutesFor,
} from "./teacher/index.ts";
export {
  createCourseSyllabusRoutes,
  createCourseSyllabusRoutesFor,
} from "./course-syllabus/index.ts";
export { createStudentAssignmentsProgressRouteFor } from "./student-assignments-progress.ts";
export { createStudentArchiveRouteFor } from "./student-archive.ts";
export { createStudentEnrollmentsRouteFor } from "./student-enrollments/index.ts";
export { createStudentMaterialsRouteFor } from "./student-materials/index.ts";
export { createAdminCourseRoute, createAdminCourseRouteFor } from "./admin-courses.ts";
export {
  createRosterImportRoutes,
  createRosterImportRoutesFor,
  previewAnswer as rosterPreviewAnswer,
} from "./roster-imports.ts";
export {
  createTeacherImportRoutes,
  createTeacherImportRoutesFor,
  teacherPreviewAnswer,
} from "./teacher-imports.ts";
export {
  createGradePreviews,
  createIsvuGradeRoutes,
  createIsvuSourceRoutes,
  createIsvuSourceRoutesFor,
} from "./isvu-source/index.ts";
export { createLegalHoldRoutes, createLegalHoldRoutesFor } from "./legal-hold/index.ts";
export { createWithheldItemRoutes, createWithheldItemRoutesFor } from "./withheld-item/index.ts";
export { createWorkDeletionRoutes, createWorkDeletionRoutesFor } from "./work-deletion/index.ts";
export {
  createInstitutionLegalAddendumRoutes,
  createInstitutionLegalAddendumRoutesFor,
} from "./institution-legal-addendum/index.ts";
export {
  createInstitutionGroupRoutes,
  createInstitutionGroupRoutesFor,
} from "./institution-groups.ts";
export {
  createInstitutionAssignmentRoutes,
  createInstitutionAssignmentRoutesFor,
} from "./institution-assignments.ts";
export {
  createAssignmentCurrentVersionRouteFor,
  createMentorshipAssignmentRouteFor,
} from "./assignment-current-version.ts";
export { createEnrollmentCodeStateRouteFor } from "./enrollment-code-state.ts";
export { createAssignmentGradeRouteFor, excludePracticeAssignment } from "./assignments/index.ts";
export {
  createTeacherAccessRoute,
  createTeacherCoursesRoute,
  createTeacherReadRoutes,
  createTeacherReadRoutesFor,
  MAX_ASSIGNMENT_IDS,
  parseAssignmentIdsBody,
  type TeacherReadOptions,
} from "./teacher-reads.ts";
export { createTeacherRosterRoutesFor } from "./teacher-roster.ts";
export { createInstitutionReadRoutesFor } from "./institution-reads.ts";
export { createTeacherMentorshipRequestRoutesFor } from "./teacher-mentorship-requests.ts";
export {
  createStudentAssignmentsRoute,
  createStudentAssignmentsRouteFor,
  createStudentMentoredAssignmentsRoute,
  createStudentMentoredAssignmentsRouteFor,
} from "./student-assignments.ts";
// FUN-ROKOVI-LJUSKA-SRV: the caller's nearest deadlines for the shell.
export {
  createUpcomingDeadlinesRoute,
  createUpcomingDeadlinesRouteFor,
} from "./upcoming-deadlines.ts";
export {
  calendarRangeOf,
  createTeacherDeadlineCalendarRoute,
  createTeacherDeadlineCalendarRouteFor,
} from "./teacher-deadline-calendar.ts";
export {
  createTeacherPendingSummaryRoutes,
  createTeacherPendingSummaryRoutesFor,
} from "./teacher-pending-summary.ts";
// STU-KALENDAR-VEZA: the student's calendar link and its public feed.
export {
  CALENDAR_CONTENT_TYPE,
  createCalendarFeedRoutes,
  createCalendarFeedRoutesFor,
} from "./calendar-feed.ts";
// EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the evidence log and the keys.
export { createEvidenceLogRoutes, createEvidenceLogRoutesFor } from "./evidence-log.ts";
export {
  createStudentWriteRoutes,
  createStudentWriteRoutesFor,
  STUDENT_WRITE_TIMEOUT_MS,
} from "./student-writes.ts";
export {
  createStudentAccessLogRoute,
  createStudentAccessLogRouteFor,
} from "./student-access-log.ts";
export {
  createWorkVersionsRoute,
  createWorkVersionsRouteFor,
  createWorkVersionsSecondRoute,
  createWorkVersionsSecondRouteFor,
} from "./work-versions.ts";
export {
  createWorkExportOdtRoute,
  createWorkExportOdtRouteFor,
  createWorkExportRoute,
  createWorkExportRouteFor,
  createWorkExportWithUncitedRouteFor,
  createWorkExportChoiceRouteFor,
  createWorkExportCommentsRouteFor,
  createWorkExportWithListsRouteFor,
  createWorkExportWithAbbreviationsRouteFor,
  createWorkExportChapterRouteFor,
  createWorkExportWithAllListsRouteFor,
  createWorkExportRulesRoute,
  createWorkExportRulesRouteFor,
  createWorkExportTextRoute,
  createWorkExportTextRouteFor,
  createWorkPageShapeRoute,
  createWorkPageShapeRouteFor,
  createWorkCitationStylePutRoute,
  createWorkCitationStyleRoute,
  createWorkCitationStyleRoutesFor,
} from "./work-export/index.ts";
// NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository.
export {
  createRepositoryPackageRoute,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRoute,
  createRepositoryPackageSecondRouteFor,
} from "./work-export/index.ts";
export {
  createWorkExportSlidesRoute,
  createWorkExportSlidesRouteFor,
  type SlideImageReader,
} from "./work-export-slides/index.ts";
export {
  createPortableRecordRoute,
  createPortableRecordRouteFor,
  createSignedPortableRecordRouteFor,
} from "./portable-record/index.ts";
export {
  createEvidenceExportRoute,
  createEvidenceExportRouteFor,
} from "./portable-record/index.ts";
export { createGradeRecordRoute, createGradeRecordRouteFor } from "./portable-record/index.ts";
export {
  createProcessPortfolioRoute,
  createProcessPortfolioRouteFor,
} from "./portable-record/index.ts";
export { createWorkVersionRouteFor } from "./time-machine/index.ts";
export { createWorkCompareRoute, createWorkCompareRouteFor } from "./work-compare/index.ts";
export {
  createCommentBankRoutes,
  createCommentDraftRoutes,
  createCommentRoutesFor,
  createWorkReviewRoutes,
} from "./comments/index.ts";
export { createTeacherNotesRoutes, createTeacherNotesRoutesFor } from "./teacher-notes/index.ts";
export {
  createTeacherDefenceQuestionsRoutes,
  createTeacherDefenceQuestionsRoutesFor,
} from "./teacher-defence-questions/index.ts";
export { createWorkDefenceRoutes, createWorkDefenceRoutesFor } from "./work-defence/index.ts";
export {
  createStudioMentoringRoutes,
  createStudioMentoringRoutesFor,
} from "./studio-mentoring/index.ts";
export {
  createWorkMessagesGetRoute,
  createWorkMessagesPostRoute,
  createWorkMessagesRoutesFor,
} from "./work-messages/index.ts";
export { createDictationRouteFor, dictationProblems } from "./dictation/index.ts";
export {
  createVoiceCommentAudioGetRoute,
  createVoiceCommentDeleteRoute,
  createVoiceCommentsGetRoute,
  createVoiceCommentsPostRoute,
  createVoiceCommentsRoutesFor,
} from "./voice-comments/index.ts";
export {
  createMentorshipFollowRoutes,
  createMentorshipFollowRoutesFor,
} from "./mentorship-follow/index.ts";
export { createWorkPlanRoutes, createWorkPlanRoutesFor } from "./work-plan/index.ts";
export {
  createSelfNoteSealedRoutes,
  createSelfNoteSealedRoutesFor,
} from "./self-note-sealed/index.ts";
export { createNotificationsRoutesFor } from "./notifications/index.ts";
export {
  createInstitutionAnnouncementRoutes,
  createInstitutionAnnouncementRoutesFor,
} from "./institution-announcements/index.ts";
export {
  createNotificationsArchiveRoutes,
  createNotificationsArchiveRoutesFor,
} from "./notifications-archive.ts";
export {
  createDirectEditGetRoute,
  createDirectEditPutRoute,
  createDirectEditRoutesFor,
} from "./direct-edit/index.ts";
export { createSuggestionRoutesFor } from "./suggestions/index.ts";
export {
  createImportConfirmRoute,
  createImportListRoute,
  createImportPostRoute,
  createImportRoutesFor,
  createMilestoneVersionRoutesFor,
} from "./import/index.ts";
export {
  cloudImportProblems,
  createCloudImportRoutes,
  createCloudImportRoutesFor,
  createCloudSessionStore,
  type CloudImportDeps,
  type CloudSessionStore,
} from "./cloud-import/index.ts";
// SRV-GDOCS: import from and export to Google Docs, off behind GDOCS_ENABLED.
export { createGdocsRoutes, createGdocsRoutesFor, type GdocsDeps } from "./gdocs/index.ts";
export {
  createStudentSubmissionRoutes,
  createStudentSubmissionRoutesFor,
} from "./student-submission.ts";
export { createStudentNoticeRoute, createStudentNoticeRouteFor } from "./student-notice.ts";
export { createReceiptPdfRoutesFor } from "./receipt-pdf.ts";
export {
  additionsForRecord,
  createSubmissionConfirmationCode,
  createReceiptAdditionsFor,
  showsReceiptOf,
  type SubmissionConfirmationCode,
  type SubmissionConfirmationCodeRefusal,
  type SubmissionElements,
  type SubmissionTitles,
  type SubmissionElementsReader,
  type SubmissionTitlesReader,
} from "./submission-confirmation-code.ts";
export {
  createStudentConversationsRoute,
  createStudentConversationsRouteFor,
} from "./student-assistant-conversations.ts";
export {
  bearerMatches,
  checkProvisionBody,
  createInternalInstitutionRoutes,
  INTERNAL_INSTITUTION_GET,
  INTERNAL_INSTITUTIONS_POST,
  INTERNAL_PATH_PREFIX,
  provisioningToken,
  PROVISIONING_MAX_BODY_BYTES,
  PROVISIONING_TOKEN_MIN_LENGTH,
  PROVISIONING_TOKEN_VARIABLE,
} from "./internal-institutions.ts";
export type { InternalInstitutionRouteOptions } from "./internal-institutions.ts";
export {
  createProblemReportRoute,
  createProblemReportRouteFor,
  PROBLEM_REPORT_MAX_BYTES,
  PROBLEM_REPORT_TIMEOUT_MS,
  type ProblemReportFault,
  type ProblemReportFaultRecord,
  type ProblemReportRouteOptions,
} from "./support-problem-report.ts";
export { createProblemReportsRouteFor } from "./problem-report/index.ts";
export {
  createTotpRoutes,
  createTotpRoutesFor,
  parseTotpKey,
  totpKeyProblems,
  type TotpFault,
  type TotpRouteOptions,
} from "./totp.ts";
export {
  createWebAuthnRoutes,
  createWebAuthnRoutesFor,
  decodeBase64url,
  WEBAUTHN_BODY_TIMEOUT_MS,
  WEBAUTHN_CHALLENGE_MAX_BYTES,
  WEBAUTHN_TIMEOUT_MS,
  type WebAuthnRouteOptions,
  WEBAUTHN_FAULTS,
  type WebAuthnFault,
  type WebAuthnFaultRecord,
  webauthnRpId,
} from "./webauthn.ts";
export { createIdleTracker, startServer, type Running, type StartOptions } from "./start.ts";
export {
  createMetricsSampling,
  type MetricsSampling,
  type MetricsSamplingOptions,
  serverShutdownHooks,
} from "./metrics-sampling.ts";
export {
  createShutdownCoordinator,
  FLUSH_LOGS,
  installShutdown,
  SHUTDOWN_GRACE_MS,
  type ShutdownCoordinator,
  type ShutdownHook,
} from "./shutdown.ts";
export { createStatementRoutesFor } from "./statement/index.ts";
// KONZ-ZAPIS-SRV: the operator console's action record, for server/server.ts.
export { actionRecorderFor } from "../log/index.ts";
