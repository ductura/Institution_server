// The one entry point of the server (S-1B-a, DAN-775), built into
// dist/server.js by `pnpm build` (scripts/build). Read top to bottom it is the overview: the environment check, the
// databases, the layers, the areas whose routes are mounted, the start and the
// place for shutdown. It may import only http, settings and config
// (docs/server-map.md §2); it never opens a database connection itself.
import {
  COMPONENTS_SHA256,
  appOrigin,
  environmentProblems,
  EXIT_CONFIGURATION,
  listenAddress,
  listenProblems,
  originProblems,
  releaseOf,
  SERVER_VERSION,
  shutdownGraceMs,
  shutdownProblems,
} from "./config/index.ts";
import {
  type AreaWithRoutes,
  createAccountRateLimiter,
  createAuthRoutes,
  createClientContextRoute,
  createEgressRateLimiter,
  createLiveRateLimits,
  createClientErrorRoute,
  createCspReportRoutes,
  createDownloadsManifestRoute,
  createWorkPdfRouteFor,
  createWorkPdfWithUncitedRouteFor,
  createWorkPdfChoiceRouteFor,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRouteFor,
  createDatabases,
  createErrorReporter,
  createUncaughtCapture,
  exitAfterReports,
  createDeviceLabelReader,
  createIdleMinutesFor,
  createIdleTracker,
  createEvidenceCommitRouteFor,
  createInstitutionCourseRoutesFor,
  createInternalInstitutionRoutes,
  createInternalOperatorSignInRoute,
  createMeRouteFor,
  createStaffAffiliationRouteFor,
  createIsvuSyncRouteFor,
  createStudentAssignmentWorkRouteFor,
  createStudentMyAssignmentsRouteFor,
  createStudentCoursePageRouteFor,
  createTeacherCoursePassingRulesRoutesFor,
  createCourseSyllabusRoutesFor,
  createCourseWeeklyPlanRoutesFor,
  createCourseAnnouncementsRoutesFor,
  createMessagesRoutesFor,
  createStudentAssignmentsProgressRouteFor,
  createStudentArchiveRouteFor,
  createStudentTaskPlanRoutesFor,
  createWritingPaceRouteFor,
  createStudentEnrollmentsRouteFor,
  createStudentMaterialsRouteFor,
  createStudentSubmissionRoutesFor,
  createReceiptPdfRoutesFor,
  createStudentNoticeRouteFor,
  createStudentConversationsRouteFor,
  createStudentAssignmentsRouteFor,
  createStudentMentoredAssignmentsRouteFor,
  createUpcomingDeadlinesRouteFor,
  createTeacherDeadlineCalendarRouteFor,
  createTeacherPendingSummaryRoutesFor,
  createCalendarFeedRoutesFor,
  createEvidenceLogRoutesFor,
  createStudentAccessLogRouteFor,
  createStudentWriteRoutesFor,
  createStudentNotesRoutesFor,
  createTextCheckConfigRoute,
  createTeacherWorkRoutesFor,
  createTeacherSubmittedVersionRoutesFor,
  createWorkFileRoutesFor,
  createOriginCompositionRoutesFor,
  createAssistantMatchRoutesFor,
  createReportExclusionRoutesFor,
  createWorkSimilarityRoutesFor,
  createLti13RoutesFor,
  lti13ConfigFrom,
  lti13Problems,
  createAiTransferRoutesFor,
  createInputRhythmRoutesFor,
  createCourseAnalyticsRoutesFor,
  createAutotyperFlagRouteFor,
  createReviewFlagsRouteFor,
  createRevisionPointRouteFor,
  createReplayMomentsRoutesFor,
  createWorkRecordStateRoutesFor,
  createWorkRulesAtStartRoutesFor,
  createVersionNotesRoutesFor,
  createEditingPlaceRoutesFor,
  createRevisionRestoreRouteFor,
  createParagraphRestoreRoutesFor,
  createFacultyThresholdRoutesFor,
  createTeacherSecondFactorRoutesFor,
  createAiLevelRoutesFor,
  createTeacherSourceRoutesFor,
  createTeacherWorkingCriteriaRoutesFor,
  createTeacherPrivateNotesRoutesFor,
  createTeacherStudioRoutesFor,
  createStudentStudioRoutesFor,
  createStudioExchangeRoutesFor,
  createStudioAssessmentRoutesFor,
  createTeacherReadingProgressRoutesFor,
  createTeacherSubmissionVersionRoutesFor,
  createTeacherConsultationMinutesRoutesFor,
  createWorkRevisionDueRoutesFor,
  createWorkRetentionRoutesFor,
  createWorkConclusionRoutesFor,
  createSourceProofRoutesFor,
  createWorkSourceBibliographyRoutesFor,
  createWorkSourceCheckRouteFor,
  createWorkSourceExistenceRouteFor,
  createWorkSourceRoutesFor,
  createSourceCheckRoutesFor,
  createSourceNotebookRoutesFor,
  createSourceAnnotationRoutesFor,
  createAttachmentRoutesFor,
  createImportImageStoreFor,
  createResearchAttachmentRoutesFor,
  createWorkDrawingRoutesFor,
  createPushRoutesFor,
  createWorkVersionsRouteFor,
  createWorkVersionsSecondRouteFor,
  createWorkExportOdtRouteFor,
  createWorkExportRouteFor,
  createWorkExportWithUncitedRouteFor,
  createWorkExportChoiceRouteFor,
  createWorkExportCommentsRouteFor,
  createWorkExportWithListsRouteFor,
  createWorkExportWithAbbreviationsRouteFor,
  createWorkExportChapterRouteFor,
  createWorkExportWithAllListsRouteFor,
  createWorkExportTextRouteFor,
  createWorkExportRulesRouteFor,
  createWorkPageShapeRouteFor,
  createWorkCitationStyleRoutesFor,
  createWorkExportSlidesRouteFor,
  createSheetCsvRouteFor,
  createSheetXlsxRouteFor,
  createVerifiedSheetXlsxRouteFor,
  createPortableRecordRouteFor,
  createSignedPortableRecordRouteFor,
  createEvidenceExportRouteFor,
  createGradeRecordRouteFor,
  createOwnReuseRouteFor,
  createProcessPortfolioRouteFor,
  createSubmissionPackageRoutesFor,
  createTeacherSubmissionsBulkRoutesFor,
  createWorkVersionRouteFor,
  createWorkCompareRouteFor,
  createConsultationSlotRoutesFor,
  createWorkInterviewRoutesFor,
  createWorkInterviewPdfRouteFor,
  createMentorshipRequestRoutesFor,
  createMentorshipStudentRoutesFor,
  createMentorshipConsultationRoutesFor,
  createStudentWorkRoutesFor,
  createKeyDatesRoutesFor,
  createTeachingTeamRoutesFor,
  createMentorNotesRoutesFor,
  createMentorWorkingStyleRoutesFor,
  createPracticeJournalRoutesFor,
  createWorkTeamRoutesFor,
  createPeerReviewRoutesFor,
  createQualitativeCodesRoutesFor,
  createThesisRoutesFor,
  createThesisTopicRoutesFor,
  createRepositoryDetailsRoutesFor,
  createThesisCommitteeRoutesFor,
  createThesisOverviewRoutesFor,
  createSourceLookupRoutesFor,
  createSourceSearchRouteFor,
  createCitationCheckRoutesFor,
  createPublicVerificationRoutesFor,
  createTeacherReadRoutesFor,
  createTeacherSubmissionDetailRoutesFor,
  createStatusExportRoutesFor,
  createTeacherDeclarationConversationRouteFor,
  createTeacherDeclarationRouteFor,
  createTeacherDeclarationV2RouteFor,
  createTeacherDeclarationV3RouteFor,
  createTeacherDeclarationV4RouteFor,
  createTeacherSubmissionNotesRouteFor,
  createCourseAggregateRouteFor,
  createInstitutionUsageMetricsRouteFor,
  createMentorWorkloadRouteFor,
  createInstitutionReportsRouteFor,
  createPilotMetricsRouteFor,
  createInstitutionUsageRouteFor,
  createSessionsLiveRoutesFor,
  createProfileSessionsRoutesFor,
  createNetworkToolsRoutesFor,
  createInfrastructurePermissionRoutesFor,
  createInstitutionExitRoutesFor,
  createAppAdminRouteFor,
  createFeedbackSnippetRoutesFor,
  createTeacherEditorRoutesFor,
  createRevisionPlanMarksRoutesFor,
  createLektaFacultyRequestRoutesFor,
  createLektaEditorRepairRoutesFor,
  createInstitutionOnboardingRoutesFor,
  onboardingIssuer,
  createOpsAlarmBoardRoutesFor,
  createOperatorActionRoutesFor,
  createInfrastructureHostSampler,
  createInfrastructureMetricsRouteFor,
  createAppStateRoutesFor,
  createOpsEventsRouteFor,
  createActionLogRoutesFor,
  createOpsBackupsRouteFor,
  apsSignInRefusalRedirect,
  apsSignInRefusedLine,
  createOpsApsSignInRoute,
  createOpsCertificatesRouteFor,
  createOpsStatusRouteFor,
  analysisEnabledFor,
  createAnalysisRoutesFor,
  createProblemReportInboxRoutesFor,
  createOperatorProblemReportRoutesFor,
  createAdminActionLogRouteFor,
  createAdminActionLogPageRouteFor,
  createAdminActionLogSecondPageRouteFor,
  createWorkAccessTrailRouteFor,
  createAccessListRoutesFor,
  createInstitutionUsersRoutesFor,
  createRetentionRouteFor,
  createFacultyRuleRoutesFor,
  createFacultyExamTermRoutesFor,
  createCourseRolloutRoutesFor,
  createFacultyExamTermV2RoutesFor,
  createFacultyExamTermProposalRoutesFor,
  createMePinsRoutesFor,
  createProfilePhotoRoutesFor,
  createProfilePresenceRoutesFor,
  createProfileAppearanceRoutesFor,
  createProfileAwayRoutesFor,
  addinReceptionMounted,
  createAddinLinkRoutesFor,
  createAssistantSettingRouteFor,
  createInstitutionBrandingRoutesFor,
  createInstitutionConfigRoutesFor,
  createWorkAccessRouteFor,
  createTeacherRosterRoutesFor,
  createInstitutionReadRoutesFor,
  createDeadlineExtensionRoutesFor,
  createAssessmentObjectionRoutesFor,
  createLegalHoldRoutesFor,
  createWithheldItemRoutesFor,
  createWorkDeletionRoutesFor,
  createInstitutionLegalAddendumRoutesFor,
  createStudentDataExportRoutesFor,
  createMyDataExportRoutesFor,
  createSubmissionWithdrawalRoutesFor,
  createStudentDeadlineHistoryRouteFor,
  createAssignmentCopyRouteFor,
  createCourseCopyRouteFor,
  createCourseOpeningRoutesFor,
  createCourseUnitRoutesFor,
  createRhythmUnitRoutesFor,
  createAiRecordRoutesFor,
  createYearOpeningRoutesFor,
  createMerlinRosterRoutesFor,
  createMerlinPackageRoutesFor,
  createAssistantRoutesFor,
  createPracticeFeedbackRoutesFor,
  createInterviewQuestionSuggestionRoutesFor,
  openAiBaseUrlOf,
  openAiBaseUrlProblems,
  openAiProviderFrom,
  createStatementRoutesFor,
  createTeacherMentorshipRequestRoutesFor,
  createInstitutionAssignmentRoutesFor,
  createAssignmentCurrentVersionRouteFor,
  createMentorshipAssignmentRouteFor,
  createEnrollmentCodeStateRouteFor,
  createTeacherRoleRoutesFor,
  createMentorshipTransferRoutesFor,
  createPersonOffboardingRoutesFor,
  createInstitutionAppointmentRoutesFor,
  createRoleExpiryRoutesFor,
  createRoleEndsRoutesFor,
  createStudyConfirmationRoutesFor,
  createMentorSubstitutionRoutesFor,
  createAssignmentGradeRouteFor,
  excludePracticeAssignment,
  createInstitutionGroupRoutesFor,
  createAdminCourseRouteFor,
  createRosterImportRoutesFor,
  createTeacherImportRoutesFor,
  createIsvuSourceRoutesFor,
  createInterfaceLocaleRoutesFor,
  createProblemReportRouteFor,
  createProblemReportsRouteFor,
  createLiveRoutesFor,
  createCollaborationCommentsRouteFor,
  createCommentConfirmationRouteFor,
  createCommentCriterionRouteFor,
  createCommentPlaceRouteFor,
  createPlacedCommentRouteFor,
  createRevisionRequestsRouteFor,
  createRevisionSendRouteFor,
  createCommentRoutesFor,
  createTeacherNotesRoutesFor,
  createTeacherDefenceQuestionsRoutesFor,
  createWorkDefenceRoutesFor,
  createStudioMentoringRoutesFor,
  createDictationRouteFor,
  createVoiceCommentsRoutesFor,
  dictationProblems,
  createWorkMessagesRoutesFor,
  createMentorshipFollowRoutesFor,
  createWorkPlanRoutesFor,
  createSelfNoteSealedRoutesFor,
  createNotificationsRoutesFor,
  createInstitutionAnnouncementRoutesFor,
  createNotificationsArchiveRoutesFor,
  createDirectEditRoutesFor,
  createSuggestionRoutesFor,
  createImportRoutesFor,
  createMilestoneVersionRoutesFor,
  createCloudImportRoutesFor,
  createCloudSessionStore,
  createGdocsRoutesFor,
  cloudImportProblems,
  createConsultationRecordRoutesFor,
  createEventDisputeRoutesFor,
  createEventExplanationRoutesFor,
  createWorkMilestonesRoutesFor,
  createMilestoneTemplateRoutesFor,
  createAssignmentRubricRoutesFor,
  createRubricVariantRoutesFor,
  createAssignmentMilestonesRoutesFor,
  createAssignmentCodeTestsRoutesFor,
  createQuestionnaireRoutesFor,
  createWorkRubricRoutesFor,
  createChangeCriteriaRoutesFor,
  createWorkTemplateRoutesFor,
  createAssignmentTemplateRoutesFor,
  createAssignmentTitlePageRoutesFor,
  createAnonymousGradingRoutesFor,
  createFormatRulesRoutesFor,
  createWorkRulesRoutesFor,
  createReturnForRevisionRoutesFor,
  createAcknowledgmentRouteFor,
  createWebAuthnRoutesFor,
  createTotpRoutesFor,
  createEvidenceOpenRoute,
  createEvidenceReplayAuthorsRouteFor,
  createEvidenceReplayRouteFor,
  createTeamChangesRouteFor,
  createSubmissionRouteFor,
  submissionTimeStampingFor,
  createDeclarationRequiredRoutesFor,
  createProfileToolsRoutesFor,
  createDeclarationQuestionRoutesFor,
  createLateSubmissionRoutesFor,
  createLateRuleRoutesFor,
  createSourceRuleRoutesFor,
  createSubmissionContentsRoutesFor,
  createSubmissionReflectionRoutesFor,
  createSubmissionReconstructionRoutesFor,
  createCourseAssistantRoutesFor,
  createQuestionnaireResponsesRoutesFor,
  createQuestionnaireExportRoutesFor,
  createQuestionnaireResultsRoutesFor,
  createQualitativeMaterialsRoutesFor,
  createQualitativeSegmentsRoutesFor,
  createProcessSummaryRouteFor,
  createProcessSummaryDetailsRouteFor,
  createTeacherFastPathRouteFor,
  createSettingsReadRoutes,
  createPersonalSettingsRoutesFor,
  createSettingsValuesPutRouteFor,
  operatorTrailFor,
  withAdminTrail,
  withSecondFactorGate,
  createFreshSecondFactorReader,
  withFreshSecondFactor,
  evidenceIngestDependencies,
  createLayers,
  createOperatorPolicyFor,
  operatorNetworkProblems,
  cloudflareOperatorProblems,
  createMetricsSampling,
  createShutdownCoordinator,
  createHealthRoute,
  createReadyRoute,
  createStatusRouteFor,
  installShutdown,
  logStartupFailed,
  logStartupRefused,
  facultyRulesProblems,
  installUncaughtCapture,
  parseEdgeIpKeys,
  parseTrustedProxies,
  readRateLimitConfig,
  readinessCheckFor,
  routesOf,
  serverShutdownHooks,
  startServer,
  trafficLogFor,
  createWorkAccommodationRoutesFor,
  actionRecorderFor,
  teachingRecordFor,
  parseTotpKey,
  totpKeyProblems,
} from "./http/index.ts";
import {
  deploymentProblems,
  errorReportEnvironment,
  errorReportProblems,
  errorReportSettings,
  institutionsProblems,
  isNonProductionBuild,
  isStagingDeployment,
  kmsProblems,
  metricsIntervalMs,
  metricsIntervalProblems,
  nonProductionAddressProblems,
  originSegmentNotes,
  originSegmentNotesProblems,
  originTypedBound,
  originTypedBoundProblems,
  originTypedBoundUnsetLine,
  testModeProblems,
} from "./settings/index.ts";

// 0. Errors nobody caught (DAN-1567). Node would print the error with its
//    message and stack, which can quote a value; here it is one line of two
//    closed codes (server/log/uncaught.ts), and the process exits 1 all the same.
type Uncaught = "uncaughtException" | "unhandledRejection";
//    The same codes go to the error monitor when SENTRY_DSN is set (error-report.ts).
const errorReporter = createErrorReporter({
  settings: errorReportSettings(process.env),
  release: SERVER_VERSION,
  environment: errorReportEnvironment(process.env),
});
installUncaughtCapture(
  {
    on: (event: Uncaught, listener: (error: unknown) => void) => process.on(event, listener),
    off: (event: Uncaught, listener: (error: unknown) => void) => process.off(event, listener),
  },
  {
    exit: exitAfterReports(errorReporter, (code) => process.exit(code)),
    capture: createUncaughtCapture({ raise: (group) => void errorReporter.report(group) }),
  },
);

// 1. Environment. A bad value stops the start before anything listens; the
//    line names the variable, never its value. TRUSTED_PROXIES (addresses and
//    CIDR ranges) is optional; unset, X-Forwarded-For is never read. The
//    institutions file built into the server must pass its schema (DAN-911),
//    and so must every config/faculties/<faculty>/rules.json (SRV-1405).
//    DUCTURA_MODE=test never starts in production (S-1H.7, DAN-938-1), and
//    NODE_ENV development or test never on a public https address. Any
//    DUCTUS_KMS_* variable asks for all three, usable (DAN-963).
//    DUCTURA_EDGE_IP_KEY (one or two keys of at least 32 UTF-8 bytes) is
//    optional; unset, the web server's signed client address is never read
//    (SRV-IP-LANAC). TRUSTED_PROXIES with cloudflare and a non-empty
//    OPERATOR_ALLOWED_NETWORKS start only with DUCTURA_EDGE_IP_KEY
//    (POGON-CLOUDFLARE-PROXY-SRV).
const TRUSTED_PROXIES = parseTrustedProxies(process.env.TRUSTED_PROXIES);
const EDGE_IP_KEYS = parseEdgeIpKeys(process.env.DUCTURA_EDGE_IP_KEY);
// IDE-2FA-SRV: parsed once; a malformed key is a startup problem (below),
// a missing one answers 503 on the TOTP routes that need it.
const TOTP_KEY = parseTotpKey(process.env.DUCTURA_TOTP_KEY);
const rateLimitConfig = readRateLimitConfig(process.env);
// ARH-S5g: the limits in force; the stored settings are read once the server runs.
const rateLimits = createLiveRateLimits(process.env, rateLimitConfig.limits);
// SRV-NAT-POLITIKA: one policy for the early check and the route check; no
// DUCTURA_RATE_LIMIT_EGRESS_POLICY is the base limiter alone.
const egressLimiter = createEgressRateLimiter(
  rateLimits.current,
  rateLimitConfig.egress,
  undefined,
  rateLimitConfig.limits,
);
const problems = [
  ...environmentProblems(process.env),
  ...listenProblems(process.env),
  ...shutdownProblems(process.env),
  ...originProblems(process.env),
  ...operatorNetworkProblems(process.env),
  ...cloudflareOperatorProblems({
    trustedProxies: process.env.TRUSTED_PROXIES,
    operatorNetworks: process.env.OPERATOR_ALLOWED_NETWORKS,
    edgeIpKey: process.env.DUCTURA_EDGE_IP_KEY,
  }),
  ...cloudImportProblems(process.env),
  ...dictationProblems(process.env),
  ...metricsIntervalProblems(process.env),
  ...originTypedBoundProblems(process.env),
  ...originSegmentNotesProblems(process.env),
  ...errorReportProblems(process.env),
  ...institutionsProblems(),
  ...facultyRulesProblems(),
  ...testModeProblems(process.env),
  // F4S-16: NODE_ENV development or test never starts on a public https address.
  ...nonProductionAddressProblems(process.env),
  ...deploymentProblems(process.env),
  ...rateLimitConfig.problems,
  ...kmsProblems(process.env),
  // AI-EU-ADRESA: OPENAI_BASE_URL unset is Europe; a value outside the closed
  // list refuses the start instead of falling back to the US.
  ...openAiBaseUrlProblems(process.env),
  ...(TRUSTED_PROXIES === null
    ? ["TRUSTED_PROXIES is not a list of addresses and CIDR ranges"]
    : []),
  ...(EDGE_IP_KEYS === null
    ? ["DUCTURA_EDGE_IP_KEY is not one or two keys of at least 32 bytes"]
    : []),
  ...totpKeyProblems(process.env),
  ...lti13Problems(process.env),
];

// 2. Databases. Building the registry opens nothing: server/database connects
//    on first use, one pool per database (main, logs, legal; S-1F-a), so a
//    database that is down fails only its own calls.
// 3. Layers, in the order of docs/server-map.md §3, steps 2 to 8: client IP,
//    IP rules, rate limit, traffic record, security headers, origin check,
//    operator policy. The order is fixed in http (PIPELINE_STEPS); step 5 records
//    traffic (DAN-1536), step 4 limits requests (DAN-814). Explicit operator
//    client networks enable the database membership and session-factor source;
//    without them step 8 stays closed. Without APP_ORIGIN every write gets 403.
// One origin for the pipeline's check and for WebAuthn's client data and rpId
// (DAN-840-3f1), so the two can never differ.
const APP_ORIGIN = appOrigin(process.env);
// LTI13-SRV: the registrations and the tool's key, from the secrets (§6); null keeps the tool off.
const LTI13_CONFIG =
  lti13Problems(process.env).length === 0 ? lti13ConfigFrom(process.env, APP_ORIGIN) : null;
// Step 5 writes traffic.request through the log service into log_entry of the
// logs database (ductus_logs_writer, the pool of metricSamples); the service
// never throws and a request never waits for it (DAN-1536).
// Without LOGS_DATABASE_URL every record would fail and put a log_store_failed
// line on stderr, so traffic is recorded only where the logs database is set.
const logsConfigured = (env: NodeJS.ProcessEnv): boolean =>
  (env.LOGS_DATABASE_URL ?? "").trim() !== "";
const layersFor = (databases: ReturnType<typeof createDatabases>) =>
  createLayers({
    expectedOrigin: APP_ORIGIN,
    ...createOperatorPolicyFor(databases.main, process.env),
    trustedProxies: TRUSTED_PROXIES ?? [],
    edgeIpKeys: EDGE_IP_KEYS ?? [],
    rateLimiter: egressLimiter.limiter,
    operatorRefusalRedirect: apsSignInRefusalRedirect(process.env),
    ...(logsConfigured(process.env) ? { trafficLog: trafficLogFor(databases.metricSamples) } : {}),
  });

// SRV-1401 (M1.6): CSP, Permissions-Policy and HSTS on every answer, HSTS
// only outside local work (NODE_ENV development or test, the one definition
// of production); idle sessions get 401 session_idle_expired after
// network.session_idle_minutes (settings.session_idle_minutes(), read once a
// minute per session), or after 30 minutes when it is not set (MAIN-FIX-ISTEK).
// STG-PRIJAVA (Ductus#2055): DUCTURA_DEPLOYMENT=staging on an APP_ORIGIN
// outside the production domain marks every answer X-Ductura-Deployment:
// staging and is announced at start; staging on a production origin or any
// other value is a startup problem above.
const STAGING = isStagingDeployment(process.env);
// SRV-ANALIZA-LOKALNO: the analysis routes answer only on the local stack (variable plus marker).
const ANALYSIS_LOCAL = analysisEnabledFor(process.env);
const SECURITY = { local: isNonProductionBuild(process.env.NODE_ENV), staging: STAGING };

// 4. Areas whose routes are mounted. Every server/<area>/routes.ts is named
//    here (server/server.test.ts); test-server mounts its own.
const AREAS: readonly AreaWithRoutes[] = [
  "traffic",
  "metrics",
  "settings",
  "roles",
  "legal",
  "backup",
  "deletion",
  "downloads",
  "external/email",
];

async function main(): Promise<void> {
  if (problems.length > 0) {
    // One structured line per problem (server/log), then EX_CONFIG (SRV-1812).
    logStartupRefused(problems);
    process.exitCode = EXIT_CONFIGURATION;
    return;
  }
  if (STAGING) {
    // A warning on every start, before anything listens: this process may
    // accept the fake OIDC provider and must never serve real students (D-09).
    console.warn(
      JSON.stringify({
        event: "server.staging",
        warning: "staging deployment: fake OIDC login may be enabled, never for real students",
      }),
    );
  }
  // ED-NEMOGUC-UNOS-SRV: one line when the check of typed ranges is off. On
  // stdout, as server.listening: an unset check is a supported setup, and
  // stderr stays empty on a normal start (server-shutdown.integration.test.ts).
  const typedBoundUnset = originTypedBoundUnsetLine(process.env);
  if (typedBoundUnset !== null) console.log(typedBoundUnset);
  // ARH-S7c: one line, names only, when a variable of the APS sign-in is set but refused.
  const apsSignInRefused = apsSignInRefusedLine(process.env);
  if (apsSignInRefused !== null) console.warn(apsSignInRefused);
  const { host, port } = listenAddress(process.env);
  const databases = createDatabases();
  // SRV-USTANOVA-ZNAK: the log service of the institution.branding_updated record, as step 5's.
  const institutionBrandingLog = logsConfigured(process.env)
    ? trafficLogFor(databases.metricSamples)
    : undefined;
  // KONZ-ZAPIS-SRV: the operator console's action record (public.action_record
  // of the logs database, ductus_logs_writer), where the logs database is set.
  const consoleLog = logsConfigured(process.env)
    ? {
        log: trafficLogFor(databases.metricSamples),
        record: actionRecorderFor(databases.metricSamples),
      }
    : {};
  // SIG-OPERATER-TRAG: the audit trail of the operator paths and of the
  // settings of institution, network security and system, one trail for every route that needs it.
  const operatorTrail = operatorTrailFor(databases.main, consoleLog.log);
  // IDE-2FA-SRV: the TOTP routes; a missing key answers 503 where it is needed.
  const totpOptions = {
    key: TOTP_KEY instanceof Buffer ? TOTP_KEY : null,
    ...(consoleLog.log === undefined ? {} : { log: consoleLog.log }),
  };
  // KONZ-NASTAVA-SRV: the accepted actions of teaching in the same action record.
  const recordTeaching = teachingRecordFor(
    databases.main.actorReader,
    consoleLog.record,
    createDeviceLabelReader(databases.main.withActor),
  );
  // F4-PM2-R11 (D-316): OpenAI behind the assistant port; null without a key and
  // prices, so ai_disabled. Only metadata is logged, never text, key or identity.
  // The address is checked above, so it is never null here; Europe by default.
  const openAiBaseUrl = openAiBaseUrlOf(process.env);
  const assistantProvider = openAiProviderFrom(process.env, {
    ...(openAiBaseUrl === null ? {} : { baseUrl: openAiBaseUrl }),
    transport: (request) =>
      fetch(request.url, {
        method: "POST",
        headers: { ...request.headers },
        body: request.body,
        signal: request.signal,
      }),
    record: (metadata) =>
      console.info(JSON.stringify({ event: "assistant.provider_call", ...metadata })),
  });
  const reminderCooldown = process.env.DUCTURA_NOTIFICATION_REMINDER_INTERVAL_SECONDS;
  const limitAccount = createAccountRateLimiter(
    rateLimits.current,
    databases.main.actorReader,
    undefined,
    egressLimiter,
  );
  // One signer and one storage per process, shared by commit and replay.
  const evidenceDeps = evidenceIngestDependencies(process.env, process.cwd());
  // F4-PM2-R21-SRV and SRV-GDOCS: one in-memory store of the session-bound cloud connections.
  const cloudSessions = createCloudSessionStore();
  // EVID-ZIG-PREDAJE: one time stamping of submission receipts for both majors of the route.
  const submissionDeps = {
    ...evidenceDeps,
    timeStamping: submissionTimeStampingFor(process.env, evidenceDeps.payloads, (url, init) =>
      fetch(url, init),
    ),
    // R-189: the build recorded with every submission.
    build: { commit: releaseOf(process.env).commit, componentsSha256: COMPONENTS_SHA256 },
  };
  // One reader of session idle limits per process: the idle tracker reads
  // through it and the network engineer's cache_clear empties its cache.
  const idleMinutesFor = createIdleMinutesFor(databases.main.withActor);
  const checkReadiness = readinessCheckFor(databases.main, evidenceDeps);
  // SRV-INFRA-METRIKE: the numbers of the host and of this process for the
  // infrastructure view, one reading of /proc and the cgroup every 15 s, the
  // newest hour kept in memory; the timer never keeps the process alive.
  const hostSampler = createInfrastructureHostSampler();
  hostSampler.start();
  const shutdown = createShutdownCoordinator({ graceMs: shutdownGraceMs(process.env) });
  const draining = () => shutdown.state() !== "running";
  // UVOZ-SLIKA-SRV: stores the pictures of a previewed DOCX as attachments of the work.
  const imageStore = { env: process.env, root: process.cwd() };
  const importImageStore = createImportImageStoreFor(databases.main, process.env, process.cwd());
  const options = {
    host,
    port,
    databases,
    shutdown,
    layers: layersFor(databases),
    security: SECURITY,
    routes: [
      createHealthRoute({ health: databases.health, serverVersion: SERVER_VERSION }),
      // Readiness (SRV-1812, M11.3): 503 until the main database answers and
      // its migrations are done; storage and signing are reported. Draining
      // answers 503 too, so a balancer stops sending before the listener closes.
      createReadyRoute({ check: checkReadiness, draining }),
      createStatusRouteFor(databases.main, checkReadiness, draining),
      // The preloader's environment (S-1M-b, D-300); no log writer is wired
      // into the process yet, so it is checked and answered, not recorded.
      createClientContextRoute(),
      // An error nobody caught in the browser (DAN-1568): closed codes only,
      // written as one line of the process log until a log writer is wired.
      createClientErrorRoute({ report: (group) => errorReporter.report(group) }),
      // What the web's Content-Security-Policy blocked (SIG-OTPORNOST-SRV):
      // the directive and the disposition only, under a per-minute cap.
      ...createCspReportRoutes(),
      createEvidenceOpenRoute(databases.main),
      createStudentAssignmentWorkRouteFor(databases.main),
      createStudentMyAssignmentsRouteFor(databases.main),
      createStudentCoursePageRouteFor(databases.main),
      ...createTeacherCoursePassingRulesRoutesFor(databases.main),
      ...createCourseSyllabusRoutesFor(databases.main),
      ...createCourseWeeklyPlanRoutesFor(databases.main, process.env, process.cwd()),
      ...createCourseAnnouncementsRoutesFor(databases.main),
      ...createMessagesRoutesFor(databases.main),
      createStudentAssignmentsProgressRouteFor(databases.main),
      // NF-S-ARHIVA-SRV: the caller's own works, also of a course left.
      createStudentArchiveRouteFor(databases.main),
      // SRV-TEMPO-PISANJA-RUTA: the caller's writing pace on one assignment.
      createWritingPaceRouteFor(databases.main),
      ...createStudentTaskPlanRoutesFor(databases.main),
      createStudentEnrollmentsRouteFor(databases.main),
      createStudentMaterialsRouteFor(databases.main),
      ...createStudentNotesRoutesFor(databases.main),
      ...createWorkSourceRoutesFor(databases.main),
      // SRV-LIT-UVOZ: the literature of a work as BibTeX, RIS or CSL JSON.
      ...createWorkSourceBibliographyRoutesFor(databases.main),
      // NF-IZVORI-PROVJERA: does the source exist in a public catalogue (a fact, no verdict).
      createWorkSourceCheckRouteFor(databases.main, process.env),
      // SRV-LEKTA-REFERENCA-RUTA: a source without DOI or ISBN, searched by title, names and year.
      createWorkSourceExistenceRouteFor(databases.main, process.env),
      ...createSourceNotebookRoutesFor(databases.main),
      // R-8: the recorded checks of the sources of a work.
      ...createSourceCheckRoutesFor(databases.main, process.env),
      // SRV-PDF-CITAC: the student's annotations on the PDF of an own source.
      ...createSourceAnnotationRoutesFor(databases.main),
      ...createSourceProofRoutesFor(databases.main),
      createTextCheckConfigRoute(databases.main),
      // The teacher's read of one work by its document id (SRV-2003).
      ...createTeacherWorkRoutesFor(databases.main),
      ...createTeacherSubmittedVersionRoutesFor(databases.main),
      // R-94: whether a file is the submitted work, by its SHA-256.
      ...createWorkFileRoutesFor(databases.main),
      // The composition of a work by the kind of origin (SRV-0910, P-1).
      // ED-NEMOGUC-UNOS-SRV: the bound of typed ranges, from the settings.
      ...createOriginCompositionRoutesFor(
        databases.main,
        originTypedBound(process.env),
        originSegmentNotes(process.env),
      ),
      // The match of a segment with the answers of the assistant (SRV-1230, P-1 rule 13).
      ...createAssistantMatchRoutesFor(databases.main),
      ...createReportExclusionRoutesFor(databases.main),
      // PODUDARNOST-SRV (D-260): the similarity check; only in local development with the fake identity.
      ...createWorkSimilarityRoutesFor(databases.main, process.env),
      // LTI13-SRV: the LTI 1.3 tool for Merlin and Moodle; off unless its three secrets are set.
      ...createLti13RoutesFor(databases.main, { config: LTI13_CONFIG }),
      ...createAiTransferRoutesFor(databases.main),
      // The rhythm of typing and the teacher's switch of it (PIL-P1-RITAM-SRV, P-1 rule 4).
      ...createInputRhythmRoutesFor(databases.main),
      // EF-217: the teacher switches an analytic of a course off; the student reads which are shown.
      ...createCourseAnalyticsRoutesFor(databases.main),
      // A1-AUTOTIPKAC-ZASTAVICA (C14): the autotyper flag for review, off unless the faculty switches it on.
      createAutotyperFlagRouteFor(databases.main),
      // IDE-F3-SRV-ZASTAVICE-PRAGOVI: review flags against the institution's thresholds, class average from five.
      createReviewFlagsRouteFor(databases.main),
      createRevisionRestoreRouteFor(databases.main),
      // R-205: the paragraphs put back from an earlier revision.
      ...createParagraphRestoreRoutesFor(databases.main),
      createRevisionPointRouteFor(databases.main),
      ...createVersionNotesRoutesFor(databases.main),
      ...createEditingPlaceRoutesFor(databases.main),
      ...createReplayMomentsRoutesFor(databases.main),
      // R-203: whether the record of a work could be confirmed.
      ...createWorkRecordStateRoutesFor(databases.main),
      ...createWorkRulesAtStartRoutesFor(databases.main),
      // The thresholds of a faculty per kind of origin and the comparison of a work (SRV-1111, P-1).
      ...createFacultyThresholdRoutesFor(databases.main),
      ...createTeacherSecondFactorRoutesFor(databases.main),
      ...createAiLevelRoutesFor(databases.main),
      // The guidance of a teacher on sources (SRV-1605, WEB-2133).
      ...createTeacherSourceRoutesFor(databases.main),
      // The teacher's private working criteria of a work (SRV-1107, B-9).
      ...createTeacherWorkingCriteriaRoutesFor(databases.main, recordTeaching),
      // The mentor's private notes beside a paragraph of a work (SRV-PREDANO-1).
      ...createTeacherPrivateNotesRoutesFor(databases.main),
      ...createTeacherStudioRoutesFor(databases.main),
      ...createStudentStudioRoutesFor(databases.main),
      ...createStudioExchangeRoutesFor(databases.main),
      ...createStudioAssessmentRoutesFor(databases.main),
      // The mentor's reading progress on a work (SRV-PREDANO-3).
      ...createTeacherReadingProgressRoutesFor(databases.main),
      // An earlier submitted version and the reading progress per version (SRV-PREDANO-7).
      ...createTeacherSubmissionVersionRoutesFor(databases.main),
      // The teacher confirms a consultation record and downloads the confirmed minutes (SRV-PREDANO-8).
      ...createTeacherConsultationMinutesRoutesFor(databases.main),
      // The revision due date of a returned work (F4-NAS-R16-SRV, NAS-R16).
      ...createWorkRevisionDueRoutesFor(databases.main),
      ...createWorkRetentionRoutesFor(databases.main),
      // The mentor's closing review of a submitted work, published to the student (SRV-PREDANO-4).
      ...createWorkConclusionRoutesFor(databases.main),
      ...createSourceLookupRoutesFor(databases.main, process.env),
      createSourceSearchRouteFor(databases.main, process.env),
      // Crossref existence check and enrichment of one reference (SRV-CITAT-PROVJERA).
      ...createCitationCheckRoutesFor(databases.main, process.env),
      // The public check of a receipt (SRV-9B, C-6): no session read or issued (D-09).
      ...createPublicVerificationRoutesFor(databases.main),
      // The desktop packages over the release configuration built in (S-1H.5-b, DAN-932).
      createDownloadsManifestRoute(),
      // Settings by level (S-1J-g, DAN-826; SRV-7E).
      createSettingsValuesPutRouteFor(databases.main, operatorTrail),
      ...createSettingsReadRoutes(databases.main),
      // POST-SRV-OSOBNO-TEMELJ: the caller's personal settings, read and written together.
      ...createPersonalSettingsRoutesFor(databases.main),
      // The interface language (S-M-1, DAN-851): GET and POST over the profile service.
      ...createInterfaceLocaleRoutesFor(databases.main),
      // The problem report (S-M-2, DAN-851): POST over the support service.
      createProblemReportRouteFor(databases.main),
      createProblemReportsRouteFor(databases.main),
      // Courses of an institution, the enrolment code and its revocation (S-M-2a, DAN-852).
      ...createInstitutionCourseRoutesFor(databases.main),
      // Whether the course has a current enrolment code (Ductus#2028 c.7019844365).
      createEnrollmentCodeStateRouteFor(databases.main),
      // SRV-ULOGA-POTVRDA-OPOZIV: the administrator confirms and revokes a teacher role (Ductus#2058).
      ...createTeacherRoleRoutesFor(databases.main),
      // NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's work and the student's notice.
      ...createMentorshipTransferRoutesFor(databases.main),
      // PRISTUP-ODLAZAK-SRV: a person leaves the institution.
      ...createPersonOffboardingRoutesFor(databases.main),
      // PRISTUP-ROK-SRV: the end date of a role.
      ...createRoleExpiryRoutesFor(databases.main),
      // NAS-ROK-1-SRV: the end of a role and the work of people without one.
      ...createRoleEndsRoutesFor(databases.main, consoleLog),
      // IDN-1-SRV: the institution confirms a student's study status.
      ...createStudyConfirmationRoutesFor(databases.main, consoleLog),
      // NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute and the student's notice.
      ...createMentorSubstitutionRoutesFor(databases.main),
      // A course's new assignment and an assignment's next version (SRV-14, Ductus#2028).
      ...createInstitutionAssignmentRoutesFor(databases.main, recordTeaching),
      createAssignmentCurrentVersionRouteFor(databases.main),
      createMentorshipAssignmentRouteFor(databases.main),
      createAssignmentGradeRouteFor(databases.main),
      // A course's seminar groups and their teachers (SRV-15, Ductus#2028).
      ...createInstitutionGroupRoutesFor(databases.main),
      // The administrator creates a course with its holder (SRV-12 over SRV-07, Ductus#2028).
      createAdminCourseRouteFor(databases.main),
      // The administrator imports a course's students from Merlin or ISVU in two steps (SRV-ADMIN-2, NF-7 OA-10).
      ...createRosterImportRoutesFor(databases.main),
      // NF-A-UVOZ-NASTAVNIKA-SRV: the administrator's import of teacher candidates.
      ...createTeacherImportRoutesFor(databases.main),
      // SRV-V22-ISVU-POPIS (val 22): the trial ISVU source's courses and the preview of a course's students; off (404) in production.
      ...createIsvuSourceRoutesFor(databases.main, { local: SECURITY.local }),
      // The live view (B-LIVE): the owner publishes the last state of a work
      // with PUT, every reader gets the same bytes and ETag with GET.
      ...createLiveRoutesFor(databases.main),
      createCollaborationCommentsRouteFor(databases.main),
      // SRV-ED-KOM-POTVRDA (D47): the teacher confirms or sends back a must comment.
      createCommentConfirmationRouteFor(databases.main),
      // OC-22: the teacher links a comment to a criterion of the rubric.
      createCommentCriterionRouteFor(databases.main),
      // SRV-ED-KOM-VISE-MJESTA (D56): the teacher adds a further place to a comment.
      createCommentPlaceRouteFor(databases.main),
      // ED-OGL-18-MJESTO-SRV: the teacher's comment on the title or on a whole node of the text.
      createPlacedCommentRouteFor(databases.main),
      // SRV-2006: revision requests (DAN-314), the teacher asks for a rework of a passage.
      createRevisionRequestsRouteFor(databases.main),
      createRevisionSendRouteFor(databases.main),
      // SRV-1106: the short messages next to a work, one conversation for its student and teachers.
      ...createWorkMessagesRoutesFor(databases.main),
      // DIKTAT-GOVOR-SRV: speech to text in our own network; off (503) unless DUCTURA_DICTATION_ENABLED is 1.
      createDictationRouteFor(databases.main, process.env),
      ...createVoiceCommentsRoutesFor(databases.main),
      // SRV-MENTOR-3: note to self and reading place (MK-9), seen marks (MK-11), the mentor's overview (MK-8).
      ...createMentorshipFollowRoutesFor(databases.main),
      // SRV-F4-PM2-R15: the plan of a work behind the panel Struktura (D-234).
      ...createWorkPlanRoutesFor(databases.main),
      // SRV-NF6-SIFRA: the note to self sealed on the device and the wrapped note key (B2).
      ...createSelfNoteSealedRoutesFor(databases.main),
      ...createNotificationsRoutesFor(databases.main, reminderCooldown),
      // NF-A-OBAVIJEST-SRV: an administrator's announcement to the institution (in the application;
      // by e-mail only with a key, a provider and an address book, none of which is given here).
      ...createInstitutionAnnouncementRoutesFor(databases.main, process.env),
      // SRV-OBAV-ARHIVA: archive, snooze and muted kinds per account.
      ...createNotificationsArchiveRoutesFor(databases.main),
      // SRV-1703: delayed comments (D-51), the comment bank (N-03) and the changes since the last review (N-05).
      ...createCommentRoutesFor(databases.main, evidenceDeps),
      ...createTeacherNotesRoutesFor(databases.main),
      // SRV-PREDANO-2: the mentor's own questions for the defence of a work.
      ...createTeacherDefenceQuestionsRoutesFor(databases.main),
      // STUDIO-15-SRV: the live defence of a work between its teachers and its student.
      ...createWorkDefenceRoutesFor(databases.main),
      // STUDIO-13-SRV: preparation, two mentors, reading notes, agreements and group guides.
      ...createStudioMentoringRoutesFor(databases.main),
      // SRV-1702: the direct-edit setting of a work; the teacher's edit goes through the live put.
      ...createDirectEditRoutesFor(databases.main),
      // SRV-ED42-PRIJEDLOZI: a teacher's text suggestions; the student owner accepts or rejects.
      ...createSuggestionRoutesFor(databases.main),
      // SRV-1803: a DOCX import into a work and its idempotent confirmation.
      // UVOZ-SLIKA: the pictures of the previewed DOCX are stored as attachments of the work.
      ...createImportRoutesFor(databases.main, undefined, importImageStore),
      // PROC-KT-SRV: versions of a work written outside Ductura against its milestones.
      ...createMilestoneVersionRoutesFor(databases.main),
      // F4-PM2-R21-SRV (M8.11, D-198 t. 1): saved versions from OneDrive, SharePoint
      // and Google Drive; off (503) until the OAuth clients are in the environment.
      ...createCloudImportRoutesFor(databases.main, process.env, {
        fetch,
        appOrigin: APP_ORIGIN,
        store: cloudSessions,
      }),
      // SRV-GDOCS: Google Docs status, consent and export; off (503) behind GDOCS_ENABLED.
      ...createGdocsRoutesFor(databases.main, process.env, {
        fetch,
        appOrigin: APP_ORIGIN,
        store: cloudSessions,
      }),
      ...createConsultationRecordRoutesFor(databases.main),
      // SRV-1315: amendments and disputes of process summary events of a work.
      ...createEventDisputeRoutesFor(databases.main),
      // NF-STUDENT-OBJASNJENJE: the student's context to any timeline event or checkpoint.
      ...createEventExplanationRoutesFor(databases.main),
      ...createWorkMilestonesRoutesFor(databases.main),
      ...createMilestoneTemplateRoutesFor(databases.main),
      // SRV-V17-RUBRIC-DEF: the rubric of an assignment (teacher defines, student reads).
      ...createAssignmentRubricRoutesFor(databases.main, recordTeaching),
      ...createRubricVariantRoutesFor(databases.main, recordTeaching),
      ...createAssignmentMilestonesRoutesFor(databases.main, recordTeaching),
      // SRV-V21-KOD-TESTOVI-RUTA: the code tests of an assignment (teacher writes, both read).
      ...createAssignmentCodeTestsRoutesFor(databases.main),
      // SRV-V18-UPITNIK-AUTOR: the questionnaires of a course (teacher makes, edits a draft, opens, closes).
      ...createQuestionnaireRoutesFor(databases.main),
      // SRV-V17-RUBRIC-LEVEL: the teacher's mark of a level per rubric criterion on a work.
      ...createWorkRubricRoutesFor(databases.main, recordTeaching),
      // OC-60: the teacher's links between the changes of two versions and the rubric's criteria.
      ...createChangeCriteriaRoutesFor(databases.main),
      // SRV-V17-TEMPLATE-ADMIN: the work template of the institution per work type.
      ...createWorkTemplateRoutesFor(databases.main),
      // SRV-V17-TEMPLATE-ASSIGN: the work template frozen on an assignment.
      ...createAssignmentTemplateRoutesFor(databases.main),
      // ED-POCETNI-PAPIR-SRV: the title page of the student's own work.
      ...createAssignmentTitlePageRoutesFor(databases.main),
      ...createAnonymousGradingRoutesFor(databases.main),
      // SRV-V17-FORMAT-RULES: the format rules of an assignment for the check before submission.
      ...createFormatRulesRoutesFor(databases.main),
      // SRV-PRAVILA-FAKULTETA: the student's choice of rules for the own work (unit, other, free).
      ...createWorkRulesRoutesFor(databases.main),
      // SRV-1606: the teacher returns the whole submitted work for revision.
      ...createReturnForRevisionRoutesFor(databases.main, recordTeaching),
      // The student acknowledges the assignment notice shown by the browser (DAN-306).
      createAcknowledgmentRouteFor(databases.main),
      // WebAuthn as the second factor of operators, never a way to sign in (S-1E-g, DAN-840; D-09).
      ...createWebAuthnRoutesFor(databases.main, APP_ORIGIN),
      ...createTotpRoutesFor(databases.main, totpOptions),
      // B-8: the development signer only under NODE_ENV development or test;
      // storage only from EVIDENCE_STORAGE_DOMAINS (503 otherwise); protocol 2
      // only under DUCTUS_EVIDENCE_ASYNC_SIGNING=1 (DAN-821-3).
      createEvidenceCommitRouteFor(databases.main, evidenceDeps),
      // ED-D-AITRANSFER-SRV: the same commit on /api/v1/evidence/commit/v4, the
      // one path that accepts a v4 segment (AI transfer only).
      createEvidenceCommitRouteFor(databases.main, evidenceDeps, true),
      // PASTE-IZVOR-SRV: the same commit on /api/v1/evidence/commit/paste, the
      // v4 path that also accepts the source of a paste.
      createEvidenceCommitRouteFor(databases.main, evidenceDeps, true, true),
      // DAN-818: one replay page, read from the same storage as commit writes.
      createEvidenceReplayRouteFor(databases.main, evidenceDeps),
      createEvidenceReplayAuthorsRouteFor(databases.main, evidenceDeps),
      createTeamChangesRouteFor(databases.main, evidenceDeps),
      // SRV-9A: the versions of a work, the same page for its owner and its teacher.
      createWorkVersionsRouteFor(databases.main),
      createWorkVersionsSecondRouteFor(databases.main),
      // SRV-1310: the DOCX of a saved version of a work, rendered from its export snapshot.
      createWorkExportRouteFor(databases.main, imageStore),
      // ED-POB-106: the same DOCX with the uncited sources the student lists.
      createWorkExportWithUncitedRouteFor(databases.main, imageStore),
      // ED-POB-115: the DOCX with the student's choices (marker colors, uncited sources).
      createWorkExportChoiceRouteFor(databases.main, imageStore),
      // ED-POB-58: the DOCX with the comments of the work, only when asked for here.
      createWorkExportCommentsRouteFor(databases.main, imageStore),
      createWorkExportWithListsRouteFor(databases.main, imageStore),
      createWorkExportWithAbbreviationsRouteFor(databases.main, imageStore),
      createWorkExportWithAllListsRouteFor(databases.main, imageStore),
      createWorkExportChapterRouteFor(databases.main, imageStore),
      createWorkExportOdtRouteFor(databases.main),
      // LEKTA-IZVOZ-VERZIJE: the exact saved text of a version, without the faculty's formatting.
      createWorkExportTextRouteFor(databases.main),
      // LEKTA-IZVOZ-VERZIJE: whether the rules of a version are known, for the reason of a refused export.
      createWorkExportRulesRouteFor(databases.main),
      // REPRO-OBLIK-LISTA: the page of the export for the sheet of the replay, the same readers.
      createWorkPageShapeRouteFor(databases.main),
      // FAK-4-SRV: the citation style of a work from its faculty, without its text.
      ...createWorkCitationStyleRoutesFor(databases.main),
      // SRV-V14-SHEET-CSV: the CSV of one sheet of a spreadsheet work, the same readers as the DOCX.
      createSheetCsvRouteFor(databases.main),
      // SRV-V14-SHEET-XLSX: the .xlsx of a saved version of a spreadsheet work, formulas computed again.
      createSheetXlsxRouteFor(databases.main),
      createVerifiedSheetXlsxRouteFor(databases.main),
      // SRV-V13-RUTA-IZVOZ: the .pptx or the PDF of a saved version of a slides work.
      createWorkExportSlidesRouteFor(databases.main, process.env, process.cwd()),
      // SRV-1312: the portable record of the student's own submission, a checked deterministic ZIP.
      createPortableRecordRouteFor(databases.main, APP_ORIGIN),
      // R-25: the same record with its list of files signed (format v2), over the one signer.
      createSignedPortableRecordRouteFor(databases.main, APP_ORIGIN, evidenceDeps.signer),
      // NF-S-EVID-IZVOZ-SRV: the student's own evidence up to the last confirmed revision, any time.
      createEvidenceExportRouteFor(databases.main, evidenceDeps, SERVER_VERSION),
      // OC-83: the record of the published grade of the student's own work, a deterministic ZIP.
      createGradeRecordRouteFor(databases.main),
      // ED-NOV-05-SRV: where a student's work repeats their own earlier work, for the student alone.
      createOwnReuseRouteFor(databases.main, evidenceDeps),
      // NF-PORTFELJ: the student's process portfolio across the whole study.
      createProcessPortfolioRouteFor(databases.main, APP_ORIGIN),
      // SRV-1807: the 24 hour link to the export package and the confirmation for the registrar.
      ...createSubmissionPackageRoutesFor(databases.main, APP_ORIGIN),
      excludePracticeAssignment(
        createWorkPdfRouteFor(databases.main, process.env.DUCTURA_PDF_RENDERER_ORIGIN, imageStore),
        databases.main,
      ),
      excludePracticeAssignment(
        createWorkPdfWithUncitedRouteFor(
          databases.main,
          process.env.DUCTURA_PDF_RENDERER_ORIGIN,
          imageStore,
        ),
        databases.main,
      ),
      // ED-POB-115: the PDF with the student's choices.
      excludePracticeAssignment(
        createWorkPdfChoiceRouteFor(
          databases.main,
          process.env.DUCTURA_PDF_RENDERER_ORIGIN,
          imageStore,
        ),
        databases.main,
      ),
      // NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository.
      createRepositoryPackageRouteFor(databases.main, process.env.DUCTURA_PDF_RENDERER_ORIGIN),
      createRepositoryPackageSecondRouteFor(
        databases.main,
        process.env.DUCTURA_PDF_RENDERER_ORIGIN,
      ),
      createWorkVersionRouteFor(databases.main, evidenceDeps),
      // SRV-2004: the comparison of two revisions of a work, rebuilt from the record.
      createWorkCompareRouteFor(databases.main, evidenceDeps),
      ...createConsultationSlotRoutesFor(databases.main),
      // SRV-1530: the interview preparation of a work (N-14).
      ...createWorkInterviewRoutesFor(databases.main),
      // SRV-1531: the same preparation as a PDF.
      createWorkInterviewPdfRouteFor(databases.main),
      // SRV-1407: the moves of one mentorship request (D-204).
      ...createMentorshipRequestRoutesFor(databases.main),
      // SRV-1414: the student's own requests and the teachers they may ask.
      ...createMentorshipStudentRoutesFor(databases.main),
      // SRV-MENTOR-1: opening a mentorship, slot details and moves, agreed tasks (NF-6).
      ...createMentorshipConsultationRoutesFor(databases.main),
      // SRV-1412: the student starts the own work and reads the own works.
      ...createStudentWorkRoutesFor(databases.main),
      ...createKeyDatesRoutesFor(databases.main),
      ...createTeachingTeamRoutesFor(databases.main),
      ...createMentorNotesRoutesFor(databases.main),
      ...createMentorWorkingStyleRoutesFor(databases.main),
      ...createPracticeJournalRoutesFor(databases.main),
      ...createWorkTeamRoutesFor(databases.main),
      ...createPeerReviewRoutesFor(databases.main),
      // SRV-V18-KODIRANJE-SIFRARNIK: the codebook of a student's own qualitative coding.
      ...createQualitativeCodesRoutesFor(databases.main),
      // SRV-MENTOR-2: thesis forms, the mentor's consent and the stage after submission.
      ...createThesisRoutesFor(databases.main),
      // SRV-V16-TEMA-PRIJEDLOG: the student proposes the topic of a thesis, the mentor decides.
      ...createThesisTopicRoutesFor(databases.main),
      ...createRepositoryDetailsRoutesFor(databases.main),
      // SRV-V16-POVJERENSTVO-ZAPIS: the committee of a thesis as a list, named by the administrator.
      ...createThesisCommitteeRoutesFor(databases.main),
      // SRV-V16-POPIS-FAKULTET: the theses of the faculty for the registrar, read only.
      ...createThesisOverviewRoutesFor(databases.main),
      ...createAttachmentRoutesFor(databases.main, process.env, process.cwd()),
      ...createResearchAttachmentRoutesFor(databases.main, process.env, process.cwd()),
      ...createWorkDrawingRoutesFor(databases.main, process.env, process.cwd()),
      // SRV-PUSH: Web Push subscriptions and switches, off until PUSH_ENABLED and the VAPID keys.
      ...createPushRoutesFor(databases.main, process.env),
      // B-12 step 4b2 (SRV-18): a student's submission, over the same signer and
      // storage as commit; the time is the database's, never the client's.
      // EVID-ZIG-PREDAJE: each receipt is then time stamped (RFC 3161) in the background.
      createSubmissionRouteFor(databases.main, submissionDeps),
      // PIL-K-IZJAVA-SRV: the second major, with 409 declaration_required, and the teacher's switch.
      createSubmissionRouteFor(databases.main, submissionDeps, 2),
      // IDE-F3-SRV-PREDAJA-BLOK: the third major, with the word range as a warning in its 200.
      createSubmissionRouteFor(databases.main, submissionDeps, 3),
      // ED-OGL-6-SRV: the fourth major, with the student's message to the mentor.
      createSubmissionRouteFor(databases.main, submissionDeps, 4),
      ...createDeclarationRequiredRoutesFor(databases.main),
      // SRV-ED-PROFIL-ALATI: the extra editor tools of an assignment's profile.
      ...createProfileToolsRoutesFor(databases.main),
      // SRV-IZJAVA-PITANJE: the teacher's optional question with the declaration.
      ...createDeclarationQuestionRoutesFor(databases.main),
      // SRV-NF4-KASNA-POLJE: whether a submission after the deadline is allowed.
      ...createLateSubmissionRoutesFor(databases.main, recordTeaching),
      ...createLateRuleRoutesFor(databases.main, recordTeaching),
      ...createSourceRuleRoutesFor(databases.main, recordTeaching),
      // TEH-54: what each submission was made of, with versions and hashes.
      ...createSubmissionContentsRoutesFor(databases.main),
      // EF-14: a student's reflection on a submission.
      ...createSubmissionReflectionRoutesFor(databases.main),
      ...createSubmissionReconstructionRoutesFor(databases.main),
      // SRV-ASIST-PREKIDAC: the assistant switch per course and its availability.
      ...createCourseAssistantRoutesFor(databases.main, assistantProvider),
      // SRV-V18-UPITNIK-ISPUNJAVANJE: a student answers an open questionnaire once; a teacher enters a sheet by hand.
      ...createQuestionnaireResponsesRoutesFor(databases.main),
      // SRV-V18-UPITNIK-IZVOZ: the author reads the answers as questionnaire-export-v1.
      ...createQuestionnaireExportRoutesFor(databases.main),
      // STE-UPI-1-SRV: a teacher publishes the results of a closed questionnaire; its students read the totals.
      ...createQuestionnaireResultsRoutesFor(databases.main),
      // SRV-V18-KODIRANJE-GRADIVO: the student's own material for qualitative coding.
      ...createQualitativeMaterialsRoutesFor(databases.main),
      // SRV-V18-KODIRANJE-OZNAKE: the passages a student marks and the export of the coding.
      ...createQualitativeSegmentsRoutesFor(databases.main),
      // B-13 step 3 (SRV-23): the process summary of one work, the same bytes for
      // its owner and the teacher; the teacher's read writes the access log.
      createProcessSummaryRouteFor(databases.main, evidenceDeps, process.env),
      createProcessSummaryDetailsRouteFor(databases.main, evidenceDeps, process.env),
      // N-05 (SRV-8E): the teacher's fast path through the works of one assignment,
      // over the same storage and thresholds as the process summary.
      createTeacherFastPathRouteFor(databases.main, evidenceDeps, process.env),
      // SRV-22: the student's own submission state and word range of one
      // assignment, the receipt byte for byte as the submission bound it.
      ...createStudentSubmissionRoutesFor(databases.main),
      // SRV-9C, INT-31: the PDF of the receipt, for the student and for the
      // teacher, its verification link on the same origin as the pipeline.
      ...createReceiptPdfRoutesFor(databases.main, APP_ORIGIN),
      // SRV-NG: the notice of the current version for a student of the course (E-6).
      createStudentNoticeRouteFor(databases.main),
      // Faza 3 readiness: the student's assignment list (DAN-803), own access log
      // (DAN-904), enrolment by code and notice read (SRV-02), over the main database.
      createStudentAssignmentsRouteFor(databases.main),
      // INT-31: the assignments of the student's open mentorships (a thesis has no course).
      createStudentMentoredAssignmentsRouteFor(databases.main),
      // FUN-ROKOVI-LJUSKA-SRV: the nearest deadlines of the shell, one statement per read.
      createUpcomingDeadlinesRouteFor(databases.main),
      // NF-N-KAL-SRV: the deadline calendar of a teacher and mentor, one statement per read.
      createTeacherDeadlineCalendarRouteFor(databases.main),
      ...createTeacherPendingSummaryRoutesFor(databases.main),
      // STU-KALENDAR-VEZA: the student's calendar link and its public feed (no session, D-09).
      ...createCalendarFeedRoutesFor(databases.main),
      // EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the evidence log and the
      // public signing keys; the checkpoint from the evidence storage, the keys from the signer.
      ...createEvidenceLogRoutesFor(databases.main, evidenceDeps),
      createStudentAccessLogRouteFor(databases.main),
      ...createStudentWriteRoutesFor(databases.main),
      // The signed-in account for the front of the institution (Ductus#2028 c.6993786629 §3.3).
      createMeRouteFor(databases.main),
      // SRV-1403: the caller's own staff affiliation, or staff_affiliation_missing.
      createStaffAffiliationRouteFor(databases.main),
      // SRV-DS-ISVU-SINK: the caller's own last ISVU sync and whether ISVU did not recognise them.
      createIsvuSyncRouteFor(databases.main),
      // The teacher's courses and access for the teacher shell (SRV-13, Ductus#2028).
      ...createTeacherReadRoutesFor(databases.main),
      ...createTeacherSubmissionDetailRoutesFor(databases.main),
      // NF-N-IZVOZ-SRV: the teacher's export of submission states, CSV or XLSX.
      ...createStatusExportRoutesFor(databases.main),
      createTeacherDeclarationRouteFor(databases.main),
      createTeacherDeclarationV2RouteFor(databases.main),
      createTeacherDeclarationV3RouteFor(databases.main),
      createTeacherDeclarationV4RouteFor(databases.main),
      // F4-NAS-R04-SRV: the conversations attached to the bound declaration.
      createTeacherDeclarationConversationRouteFor(databases.main),
      createTeacherSubmissionNotesRouteFor(databases.main),
      createCourseAggregateRouteFor(databases.main),
      // SRV-1906 (plan P-D6): the operator's pilot numbers, behind step 8.
      createPilotMetricsRouteFor(databases.main),
      // PIL-KORISTENJE-SRV: the usage numbers of the pilot for the
      // institution's administrator (its own institution, aggregate only).
      createInstitutionUsageMetricsRouteFor(databases.main),
      // SRV-MENTOR-OPTEREC: the mentor workload for the institution's
      // administrator (its own institution, counts per mentor only).
      createMentorWorkloadRouteFor(databases.main),
      // SRV-IZVJESCA-USTANOVE-CSV: the aggregate reports of the institution as
      // CSV for its administrator (groups of five or more, each export recorded).
      createInstitutionReportsRouteFor(databases.main),
      // NF-O-POTROSNJA-SRV: the usage of one institution per month, for the
      // operator behind step 8; only totals of the institution.
      createInstitutionUsageRouteFor(databases.main),
      // SRV-OP-SESIJE-UZIVO: the live sessions, for the operator behind step 8
      // (every institution) and for the institution's administrator (its own);
      // each read goes to the log as operator.sessions_viewed when the logs
      // database is set.
      ...createSessionsLiveRoutesFor(databases.main, consoleLog),
      // POST-SRV-MOJE-SESIJE: the signed-in person's own sessions, read and
      // closed; each close is a session_revoked action record when the logs
      // database is set.
      ...createProfileSessionsRoutesFor(databases.main, consoleLog),
      // DAN-843-2: the operator's read of the log, behind step 8, over the
      // reader login of the logs database (LOGS_READER_DATABASE_URL); 503 without it.
      createOpsEventsRouteFor(databases.logsReader, databases.main),
      // KONZ-CITANJE-SRV: the reads of the action record (operator, administrator,
      // teacher of a course, an account about itself), on the same reader login;
      // a read of another's entries is recorded as log_read.
      ...createActionLogRoutesFor(databases.main, databases.logsReader, consoleLog),
      // NF-O-VERZIJA-SRV: the operator's read of the build and its release.
      createOpsStatusRouteFor(databases.main, {
        serverVersion: SERVER_VERSION,
        release: releaseOf(process.env),
      }),
      // NF-O-KOPIJE-SRV: the operator's read of the backups (last set, offsite,
      // last failure, last restore proof), from the journal file named by
      // DUCTURA_BACKUP_STATUS_FILE; 404 where none is named.
      createOpsBackupsRouteFor(databases.main, process.env),
      // ARH-S7c: an operator's one-time code for Aplication_server sign-in;
      // 404 unless DUCTURA_APS_OPERATOR_LOGIN_URL is set.
      createOpsApsSignInRoute({ env: process.env }),
      // OPR-CER-1-SRV: the operator's read of TLS expiry, DNS, SPF and DKIM.
      createOpsCertificatesRouteFor(databases.main, APP_ORIGIN),
      // SRV-V15-HTTP (val 15): the stateless statistical analysis, behind a switch that is off.
      ...createAnalysisRoutesFor(databases.main, { enabled: ANALYSIS_LOCAL }),
      // SRV-ADMIN-1 (NF-7 OA-7, OA-3): problem reports routed by kind and their
      // state; the administrator's log of administrator and operator actions.
      ...createProblemReportInboxRoutesFor(databases.main),
      // NF-O-PRIJAVE-SRV: the operator's inbox across institutions, the escalation, the own reports.
      ...createOperatorProblemReportRoutesFor(databases.main),
      createAdminActionLogRouteFor(databases.main),
      // NF-A-DNEVNIK-IMENA-SRV: the same log by pages, filtered, with who acted.
      createAdminActionLogPageRouteFor(databases.main),
      createAdminActionLogSecondPageRouteFor(databases.main),
      // NF-A-TRAG-PRISTUPA-SRV: the administrator's trail of the openings of
      // works (audit.access_log), by pages; each read is recorded as log_read.
      createWorkAccessTrailRouteFor(databases.main, consoleLog),
      // PRISTUP-POPIS-SRV: the monthly access list of the institution and its
      // CSV extract; each read is recorded as log_read.
      ...createAccessListRoutesFor(databases.main, consoleLog),
      // ADM-KOR-1-SRV: the users of the institution, by pages; each read is
      // recorded as log_read.
      ...createInstitutionUsersRoutesFor(databases.main, consoleLog),
      // ARH-D1: the administrators and network engineers of the institution,
      // their appointment and the revocation of a network engineer (D-297);
      // each read of the list is recorded as log_read.
      ...createInstitutionAppointmentRoutesFor(databases.main, consoleLog),
      // MI-ALATI-SRV: the network engineer's tools (connection check, cache
      // clear) and their trail; each run is recorded in the database and,
      // when the logs database is set, logged as operator.network_tool_run.
      ...createNetworkToolsRoutesFor(databases.main, {
        health: databases.health,
        caches: [{ cache: "session_idle_limits", clear: () => idleMinutesFor.clear() }],
        ...consoleLog,
      }),
      // SRV-DOPUSTENJE-INFRA: the permission infrastructure, granted and
      // revoked by the operator behind step 8 and logged in the database;
      // each change is also logged as operator.infrastructure_permission_changed
      // when the logs database is set. The holder's check is a signed-in route.
      ...createInfrastructurePermissionRoutesFor(databases.main, consoleLog),
      // APP-ADMIN-PRIJAVA: the application administrator's own check, a
      // signed-in route; the database decides who is one.
      createAppAdminRouteFor(databases.main),
      // POST-SRV-PREDLOSCI-KOMENTARA: a teacher's feedback snippets; the
      // database decides who reads, changes and removes each one.
      ...createFeedbackSnippetRoutesFor(databases.main),
      // SRV-ED-1: the teacher editor's template counts and revision plans; the
      // database decides access from the relation to the template or the work.
      ...createTeacherEditorRoutesFor(databases.main),
      // SRV-PLAN-DORADE: the marks of a revision plan and the student's review
      // request; the database decides access from the relation to the work.
      ...createRevisionPlanMarksRoutesFor(databases.main),
      // SRV-LEKTA-ZAHTJEV-USTANOVE: Lekta's waiting list; any signed-in account
      // sends a request, the database decides who reads the list.
      ...createLektaFacultyRequestRoutesFor(databases.main),
      ...createLektaEditorRepairRoutesFor(databases.main),
      // PRAVO-IZVOZ-USTANOVA (M10.6-P02): the exit of an institution behind
      // step 8: the operator records the written request and starts the
      // export, which writes the package to the private exit directory.
      ...createInstitutionExitRoutesFor(databases.main, process.env, process.cwd()),
      // NF-O-ALARMI-SRV: the operator's board of alarms and incidents behind
      // step 8, each acknowledgment, opening and update in the database's
      // journal; any signed-in account reads its institution's public messages.
      ...createOpsAlarmBoardRoutesFor(databases.main, { trail: operatorTrail }),
      // NF-O-USTANOVE-SRV: the operator brings a new institution in behind
      // step 8 (institution, first administrator on a written request, display
      // mark), each change through the operator trail and in the database's
      // onboarding log; an institution's administrator reads its own log.
      ...createInstitutionOnboardingRoutesFor(databases.main, {
        trail: operatorTrail,
        issuer: onboardingIssuer(process.env),
      }),
      // NF-O-DNEVNIK-SRV: the log of the operator's actions across every
      // institution: the operator reads all of it behind step 8, a confirmed
      // administrator only its own institution's rows. Written by the database alone.
      ...createOperatorActionRoutesFor(databases.main),
      // SRV-INFRA-METRIKE: the infrastructure view, read only, for an account
      // with the permission infrastructure in force (the holder's check above);
      // numbers and closed words only, never a host, an address or a secret.
      createInfrastructureMetricsRouteFor(databases.main, {
        health: databases.health,
        readiness: checkReadiness,
        sampler: hostSampler,
      }),
      // SRV-STANJE-APP: the application switch. Anyone reads the state (no
      // session, kept 5 s per process); the operator switches it behind step 8,
      // with a reason, each switch a row of the log in the database and, through
      // the operator trail (SIG-OPERATER-TRAG), one admin.action record per attempt.
      ...createAppStateRoutesFor(databases.main, { ...consoleLog, trail: operatorTrail }),
      // SRV-1304 (plan M10.2, M10.7): the administrator's retention dry run.
      createRetentionRouteFor(databases.main),
      // SRV-1406: the versioned rules of the institution, for its administrator.
      // SRV-2001: faculty rules of the institution, read and published by its administrator.
      ...createFacultyRuleRoutesFor(databases.main),
      // SRV-ED-ROK-FAKULTETA: the faculty's exam terms, entered and withdrawn by its administrator.
      ...createFacultyExamTermRoutesFor(databases.main),
      ...createCourseRolloutRoutesFor(databases.main),
      // SRV-ROK-V2: exam terms v2 (periods with an end, written windows) and the student's view.
      ...createFacultyExamTermV2RoutesFor(databases.main),
      // SRV-ROK-PRIJEDLOZI: exam term proposals loaded from a calendar document, confirmed with one click or rejected.
      ...createFacultyExamTermProposalRoutesFor(databases.main),
      ...createMePinsRoutesFor(databases.main),
      ...createProfilePhotoRoutesFor(databases.main),
      ...createProfilePresenceRoutesFor(databases.main),
      ...createProfileAppearanceRoutesFor(databases.main),
      // POST-SRV-ODSUTNOST: the signed-in person's away period and note.
      ...createProfileAwayRoutesFor(databases.main),
      // PROC-DODATAK-SRV (Ustav v1.13 C-14): the add-in for Word and LibreOffice. Only
      // with invented data until the legal opinion and the DPIA: on in local, CI and
      // staging builds, off (404, no database) in production.
      ...createAddinLinkRoutesFor(databases.main, { enabled: addinReceptionMounted(SECURITY) }),
      // SRV-ADMIN-3 (NF-7 OA-9): the faculty's assistant setting, read only, for its administrator.
      createAssistantSettingRouteFor(databases.main),
      ...createInstitutionConfigRoutesFor(databases.main),
      // SRV-USTANOVA-ZNAK: the display mark of the institution, its logo and the administrator's PUT.
      ...createInstitutionBrandingRoutesFor(databases.main, institutionBrandingLog),
      // SRV-1706 (plan M10.4): who opened the student's own work, in days.
      createWorkAccessRouteFor(databases.main),
      ...createTeacherRosterRoutesFor(databases.main),
      ...createInstitutionReadRoutesFor(databases.main),
      // SRV-1108: the deadline extensions of an assignment for its teacher.
      ...createDeadlineExtensionRoutesFor(databases.main, recordTeaching),
      // NF-N-PRIGOVOR-SRV: the student's objection to a published assessment, the answer, the trail.
      ...createAssessmentObjectionRoutesFor(databases.main),
      // SRV-1306 (plan M10.3): legal holds of the institution, for its administrators.
      ...createLegalHoldRoutesFor(databases.main),
      ...createWithheldItemRoutesFor(databases.main),
      ...createWorkDeletionRoutesFor(databases.main),
      // ARH-D3: the institution's legal addendum.
      ...createInstitutionLegalAddendumRoutesFor(databases, operatorTrail),
      ...createStudentDataExportRoutesFor(databases.main, process.env, process.cwd()),
      // POST-SRV-MOJI-PODACI: the download of the caller's own data, for every role.
      ...createMyDataExportRoutesFor(databases.main),
      createStudentDeadlineHistoryRouteFor(databases.main),
      // SRV-1903: withdrawal of a submission, the history and the teacher's switch,
      // signed with the same signer as the submission receipt.
      ...createSubmissionWithdrawalRoutesFor(databases.main, evidenceDeps),
      // SRV-1904 (P-D4): the teacher copies an assignment into a course they teach.
      createAssignmentCopyRouteFor(databases.main, recordTeaching),
      // FUN-KOPIJA-SRV: the teacher copies the assignments of a course into another they teach.
      createCourseCopyRouteFor(databases.main, recordTeaching),
      // NAS-KOLEGIJ-SRV: a teacher opens a course as a fallback; the administrator keeps or merges it.
      ...createCourseOpeningRoutesFor(databases.main),
      // FAK-15-SRV: the administrator reads and sets which faculty (unit) runs a course.
      ...createCourseUnitRoutesFor(databases.main),
      // RITAM-ROK-SRV: the administrator switches the rhythm of typing per faculty (unit).
      ...createRhythmUnitRoutesFor(databases.main),
      // FAK-10-SRV: the administrator publishes what each faculty (unit) writes about AI.
      ...createAiRecordRoutesFor(databases.main),
      // NF-A-NOVA-GODINA-SRV: the administrator prepares and confirms the opening of an academic year.
      ...createYearOpeningRoutesFor(databases.main),
      // SRV-1109: the Merlin roster of an assignment and its CSV, for its teacher.
      ...createMerlinRosterRoutesFor(databases.main).map((route) =>
        excludePracticeAssignment(route, databases.main),
      ),
      // SRV-1110: the Merlin package of an assignment and its download, for its teacher.
      ...createMerlinPackageRoutesFor(databases.main),
      // SRV-1902 (P-D2): the 24 hour link to the ZIP of all submissions of an assignment, for its teacher.
      ...createTeacherSubmissionsBulkRoutesFor(databases.main, APP_ORIGIN).map((route) =>
        excludePracticeAssignment(route, databases.main),
      ),
      // SRV-1204: the AI assistant proxy; no provider in production, so ai_disabled.
      ...createAssistantRoutesFor(databases.main, assistantProvider),
      // FUN-ASISTENT-POVRATNA-SRV: feedback on a practice assignment, the same provider (P6).
      ...createPracticeFeedbackRoutesFor(databases.main, assistantProvider),
      // PROC-RAZGOVOR-SRV: suggested questions for the conversation about a submitted work (P6).
      ...createInterviewQuestionSuggestionRoutesFor(databases.main, assistantProvider),
      // SRV-ASIST-CITANJE: the student's own assistant conversations of an assignment.
      createStudentConversationsRouteFor(databases.main),
      ...createStatementRoutesFor(databases.main),
      ...createTeacherMentorshipRequestRoutesFor(databases.main),
      // F4-PM2-R08-SRV: student.accommodation.get.
      ...createWorkAccommodationRoutesFor(databases.main),
      // Provisioning of an institution instance by Aplication_server, server
      // to server (§2): 404 unless DUCTURA_PROVISIONING_TOKEN is set.
      ...createInternalInstitutionRoutes({ env: process.env }),
      // ARH-S7c: Aplication_server redeems that code, server to server: 404
      // unless DUCTURA_OPERATOR_EXCHANGE_TOKEN is set.
      createInternalOperatorSignInRoute({ env: process.env }),
      // Login over AAI@EduHr (S-1E-a; D-09: the fake provider only in development and test).
      ...createAuthRoutes(process.env),
      ...routesOf(AREAS),
    ],
  };
  const running = await startServer({
    ...options,
    // SIG-ADMIN-TRAG: every route of an institution's administrator runs through the trail.
    // IDE-2FA-SRV-PROVEDBA: and, before it, needs a confirmed second factor in this session.
    routes: limitAccount(
      withSecondFactorGate(
        // OC-85: a sensitive action asks for a confirmation at most 15 minutes old.
        withFreshSecondFactor(
          withAdminTrail(options.routes, operatorTrail),
          createFreshSecondFactorReader(databases.main.withActor),
        ),
        databases.main.totp.status,
      ),
    ),
    idle: createIdleTracker({ minutesFor: idleMinutesFor }),
  }).catch((error: unknown) => {
    // A system error has a code (EADDRINUSE, EACCES); anything else is a
    // programming error of the route table, whose message names no value.
    logStartupFailed(error);
    process.exitCode = 1;
    return undefined;
  });
  if (running === undefined) return;

  // Metrics (S-1K.4-b, DAN-834-5a): every METRICS_INTERVAL_MS one round of
  // database_connections into metric_sample of the logs database; a failing
  // round is skipped and logged by its reason, never stopping the server.
  const metrics = createMetricsSampling({
    intervalMs: metricsIntervalMs(process.env),
    health: databases.health,
    store: databases.metricSamples,
  });
  metrics.start();
  // ARH-S5g: without a main database there is no setting to read, only the variables.
  if (rateLimitConfig.readsSettings && (process.env.APP_DATABASE_URL ?? "").trim() !== "") {
    rateLimits.start(databases.rateLimitSettings);
  }

  // 5. Shutdown (S-1B-c). The first SIGTERM or SIGINT: stop accepting, finish
  //    the started requests, end the receipt time stamps (writing their stamps
  //    or gaps), stop metrics (waiting for the round in progress),
  //    flush the logs, close the databases, exit 0;
  //    whatever is left at the deadline exits 1 (server/http/shutdown.ts).
  type Signal = "SIGTERM" | "SIGINT";
  const signals = {
    on: (signal: Signal, listener: () => void) => process.on(signal, listener),
    off: (signal: Signal, listener: () => void) => process.off(signal, listener),
  };
  installShutdown(signals, {
    coordinator: shutdown,
    listener: running,
    // EVID-ZIG-PREDAJE: the receipt time stamps still running are written first.
    // KONZ-PREGLED-VIDLJIV-SRV: the queued action records before the databases close.
    hooks: serverShutdownHooks({
      metrics,
      databases,
      timeStamping: submissionDeps.timeStamping,
      actionRecords: consoleLog.record,
      rateLimits,
    }),
    exit: (code) => process.exit(code),
  });
  // Announced only once the signals are handled: a SIGTERM sent on this line
  // must reach installShutdown, not the default action that kills the process.
  console.log(JSON.stringify({ event: "server.listening", host, port: running.port }));
}

await main();
