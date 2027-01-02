import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Value } from "@sinclair/typebox/value";
import { createSoftwareAuthenticator } from "@ductura/test-fakes/fido2";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { COMPOSE_DATABASE_URL } from "../../scripts/lokalno/index.ts";
import { SERVER_VERSION } from "../../server/config/index.ts";
import { createOpenSession, createTotpAuth } from "../../server/database/index.ts";
import {
  AREA_NAMES,
  createAcknowledgmentRouteFor,
  createTotpRoutesFor,
  createAdminCourseRouteFor,
  createEnrollmentCodeStateRouteFor,
  createTeacherRoleRoutesFor,
  createMentorshipTransferRoutesFor,
  createPersonOffboardingRoutesFor,
  createRoleExpiryRoutesFor,
  createRoleEndsRoutesFor,
  createStudyConfirmationRoutesFor,
  createMentorSubstitutionRoutesFor,
  createRosterImportRoutesFor,
  createTeacherImportRoutesFor,
  createIsvuSourceRoutesFor,
  createAssignmentCurrentVersionRouteFor,
  createMentorshipAssignmentRouteFor,
  createAssignmentGradeRouteFor,
  createAttachmentRoutesFor,
  createResearchAttachmentRoutesFor,
  createWorkDrawingRoutesFor,
  createPushRoutesFor,
  createAuthRoutes,
  createClientContextRoute,
  createClientErrorRoute,
  createCspReportRoutes,
  createCollaborationCommentsRouteFor,
  createRevisionRequestsRouteFor,
  createRevisionSendRouteFor,
  createCommentConfirmationRouteFor,
  createCommentCriterionRouteFor,
  createCommentPlaceRouteFor,
  createPlacedCommentRouteFor,
  createSuggestionRoutesFor,
  createConsultationRecordRoutesFor,
  createEventDisputeRoutesFor,
  createEventExplanationRoutesFor,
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
  createDatabases,
  createDownloadsManifestRoute,
  createEvidenceCommitRouteFor,
  createEvidenceOpenRoute,
  createEvidenceReplayAuthorsRouteFor,
  createEvidenceReplayRouteFor,
  createTeamChangesRouteFor,
  createSubmissionRouteFor,
  createProcessSummaryRouteFor,
  createProcessSummaryDetailsRouteFor,
  createTeacherFastPathRouteFor,
  createCommentRoutesFor,
  createWorkMessagesRoutesFor,
  createDictationRouteFor,
  createVoiceCommentsRoutesFor,
  createMentorshipFollowRoutesFor,
  createWorkPlanRoutesFor,
  createSelfNoteSealedRoutesFor,
  createNotificationsRoutesFor,
  createInstitutionAnnouncementRoutesFor,
  createNotificationsArchiveRoutesFor,
  createDirectEditRoutesFor,
  createImportRoutesFor,
  createMilestoneVersionRoutesFor,
  createCloudImportRoutesFor,
  createCloudSessionStore,
  createGdocsRoutesFor,
  createWorkVersionsRouteFor,
  createWorkVersionsSecondRouteFor,
  createRevisionRestoreRouteFor,
  createParagraphRestoreRoutesFor,
  createRevisionPointRouteFor,
  createReplayMomentsRoutesFor,
  createWorkRecordStateRoutesFor,
  createWorkRulesAtStartRoutesFor,
  createVersionNotesRoutesFor,
  createEditingPlaceRoutesFor,
  createWorkExportOdtRouteFor,
  createWorkExportTextRouteFor,
  createWorkExportRulesRouteFor,
  createWorkPageShapeRouteFor,
  createWorkCitationStyleRoutesFor,
  createWorkExportRouteFor,
  createWorkExportWithUncitedRouteFor,
  createWorkExportChoiceRouteFor,
  createWorkExportCommentsRouteFor,
  createWorkExportWithListsRouteFor,
  createWorkExportWithAbbreviationsRouteFor,
  createWorkExportWithAllListsRouteFor,
  createWorkExportChapterRouteFor,
  createSheetCsvRouteFor,
  createSheetXlsxRouteFor,
  createVerifiedSheetXlsxRouteFor,
  createWorkExportSlidesRouteFor,
  createPortableRecordRouteFor,
  createSignedPortableRecordRouteFor,
  createEvidenceExportRouteFor,
  createGradeRecordRouteFor,
  createOwnReuseRouteFor,
  createProcessPortfolioRouteFor,
  createSubmissionPackageRoutesFor,
  createTeacherSubmissionsBulkRoutesFor,
  createWorkPdfRouteFor,
  createWorkPdfWithUncitedRouteFor,
  createWorkPdfChoiceRouteFor,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRouteFor,
  createWorkVersionRouteFor,
  createWorkCompareRouteFor,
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
  createStudentNotesRoutesFor,
  createStudentSubmissionRoutesFor,
  createReceiptPdfRoutesFor,
  createStudentNoticeRouteFor,
  createStudentAssignmentsRouteFor,
  createStudentMentoredAssignmentsRouteFor,
  createUpcomingDeadlinesRouteFor,
  createTeacherDeadlineCalendarRouteFor,
  createTeacherPendingSummaryRoutesFor,
  createCalendarFeedRoutesFor,
  createEvidenceLogRoutesFor,
  createStudentAccessLogRouteFor,
  createStudentConversationsRouteFor,
  createStudentWriteRoutesFor,
  createHealthRoute,
  createReadyRoute,
  createStatusRouteFor,
  createInstitutionAssignmentRoutesFor,
  createInstitutionCourseRoutesFor,
  createInstitutionGroupRoutesFor,
  createInterfaceLocaleRoutesFor,
  createInternalInstitutionRoutes,
  createInternalOperatorSignInRoute,
  createLiveRoutesFor,
  createLayers,
  createMeRouteFor,
  createStaffAffiliationRouteFor,
  createIsvuSyncRouteFor,
  createProblemReportRouteFor,
  createProblemReportsRouteFor,
  createSettingsReadRoutes,
  createPersonalSettingsRoutesFor,
  createSettingsValuesPutRouteFor,
  createSourceLookupRoutesFor,
  createSourceSearchRouteFor,
  createCitationCheckRoutesFor,
  createPublicVerificationRoutesFor,
  createTeacherReadRoutesFor,
  createTeacherSubmissionDetailRoutesFor,
  createStatusExportRoutesFor,
  createTeacherDeclarationRouteFor,
  createTeacherDeclarationV2RouteFor,
  createTeacherDeclarationV3RouteFor,
  createTeacherDeclarationV4RouteFor,
  createTeacherDeclarationConversationRouteFor,
  createTeacherNotesRoutesFor,
  createTeacherDefenceQuestionsRoutesFor,
  createWorkDefenceRoutesFor,
  createStudioMentoringRoutesFor,
  createTeacherSubmissionNotesRouteFor,
  createCourseAggregateRouteFor,
  createInstitutionUsageMetricsRouteFor,
  createAppAdminRouteFor,
  createFeedbackSnippetRoutesFor,
  createTeacherEditorRoutesFor,
  createRevisionPlanMarksRoutesFor,
  createLektaFacultyRequestRoutesFor,
  createLektaEditorRepairRoutesFor,
  createMentorWorkloadRouteFor,
  createInstitutionReportsRouteFor,
  createPilotMetricsRouteFor,
  createInstitutionUsageRouteFor,
  createSessionsLiveRoutesFor,
  createProfileSessionsRoutesFor,
  createOpsEventsRouteFor,
  createActionLogRoutesFor,
  createOpsBackupsRouteFor,
  createOpsApsSignInRoute,
  createOpsCertificatesRouteFor,
  createOpsStatusRouteFor,
  createAnalysisRoutesFor,
  createProblemReportInboxRoutesFor,
  createOperatorProblemReportRoutesFor,
  createNetworkToolsRoutesFor,
  createInfrastructurePermissionRoutesFor,
  createInstitutionExitRoutesFor,
  createInstitutionOnboardingRoutesFor,
  onboardingIssuer,
  createOpsAlarmBoardRoutesFor,
  createOperatorActionRoutesFor,
  createInfrastructureMetricsRouteFor,
  createAppStateRoutesFor,
  createAdminActionLogRouteFor,
  createAdminActionLogPageRouteFor,
  createAdminActionLogSecondPageRouteFor,
  createWorkAccessTrailRouteFor,
  createAccessListRoutesFor,
  createInstitutionUsersRoutesFor,
  createInstitutionAppointmentRoutesFor,
  createRetentionRouteFor,
  createFacultyRuleRoutesFor,
  createFacultyExamTermRoutesFor,
  createFacultyExamTermV2RoutesFor,
  createFacultyExamTermProposalRoutesFor,
  createCourseRolloutRoutesFor,
  createMePinsRoutesFor,
  createProfilePhotoRoutesFor,
  createProfilePresenceRoutesFor,
  createProfileAppearanceRoutesFor,
  createProfileAwayRoutesFor,
  createAddinLinkRoutesFor,
  ADDIN_ROUTES,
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
  createStudentDeadlineHistoryRouteFor,
  createSubmissionWithdrawalRoutesFor,
  createAssignmentCopyRouteFor,
  createCourseCopyRouteFor,
  createCourseOpeningRoutesFor,
  createCourseUnitRoutesFor,
  createRhythmUnitRoutesFor,
  createAiRecordRoutesFor,
  createYearOpeningRoutesFor,
  createAutotyperFlagRouteFor,
  createReviewFlagsRouteFor,
  createMerlinRosterRoutesFor,
  createMerlinPackageRoutesFor,
  createAssistantRoutesFor,
  createPracticeFeedbackRoutesFor,
  createInterviewQuestionSuggestionRoutesFor,
  createStatementRoutesFor,
  createTeacherMentorshipRequestRoutesFor,
  createWebAuthnRoutesFor,
  createSourceProofRoutesFor,
  createWorkSourceBibliographyRoutesFor,
  createWorkSourceCheckRouteFor,
  createWorkSourceExistenceRouteFor,
  createWorkSourceRoutesFor,
  createSourceCheckRoutesFor,
  createSourceNotebookRoutesFor,
  createSourceAnnotationRoutesFor,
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
  createAiTransferRoutesFor,
  createInputRhythmRoutesFor,
  createCourseAnalyticsRoutesFor,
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
  createWorkConclusionRoutesFor,
  createWorkRevisionDueRoutesFor,
  createWorkRetentionRoutesFor,
  evidenceIngestDependencies,
  INTERNAL_PATH_PREFIX,
  type Running,
  routesOf,
  startServer,
  createWorkAccommodationRoutesFor,
  operatorTrailFor,
} from "../../server/http/index.ts";
import { issuePackageLink } from "../../server/downloads/index.ts";
import { newSessionToken } from "../../server/session/index.ts";

// S-1D-d, DAN-829-2: after POST /api/v1/auth/logout the old session cookie is
// 401 on every mounted route whose contract has a 401, over real HTTP, the real
// pipeline and router, and the real closeSession of the main database (the
// routes are built as server/server.ts builds them). The two sign-outs have no
// 401 (they are idempotent): there the old cookie closes nothing. Every person,
// token and password is random and synthetic; the auth login lives only here.
const ADMIN_URL = process.env.DATABASE_URL ?? COMPOSE_DATABASE_URL;
const AUTH_LOGIN = `it_logout_${randomBytes(8).toString("hex")}`;
const ORIGIN = "https://ductura.example.invalid";
const ROOT = join(import.meta.dirname, "../..");
const ENV = {
  NODE_ENV: "test",
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  OIDC_ISSUER: "http://127.0.0.1:9",
  OIDC_CLIENT_ID: randomUUID(),
  OIDC_CLIENT_SECRET: randomBytes(24).toString("hex"),
  OIDC_REDIRECT_URI: `${ORIGIN}/api/v1/auth/callback`,
};
// OPR-CER-1-SRV: the certificates read must not reach the network from a test.
const NO_NETWORK = {
  addresses: () => Promise.resolve({ ok: false as const }),
  mail: () => Promise.resolve({ ok: false as const }),
  nameservers: () => Promise.resolve({ ok: false as const }),
  txt: () => Promise.resolve({ ok: false as const }),
  handshake: () => Promise.resolve({ ok: false as const, reason: "unreachable" as const }),
};
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const homeOrg = `it-loc-${suffix}.ductus.test`;
const issuer = `https://issuer-loc-${suffix}.test`;

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const databases = createDatabases();
const operatorTrail = operatorTrailFor(databases.main, undefined);
let auth: pg.Pool;
let server: Running;

// The answer of each route that needs a session to a complete, valid request
// with a live session, so 426, 415 and 422 can never hide the outcome. Both
// 404s are reached only with a live actor (the functions check it first).
// `method` is POST unless given; `old` is the 401 body each contract gives.
const EVIDENCE_401 = { status: "unauthenticated" };
function requestVector(route: string, name: string): unknown {
  const file = join(ROOT, "server/contracts/vectors", route + ".json");
  const { vectors } = JSON.parse(readFileSync(file, "utf8")) as {
    vectors: { name: string; request: { body: unknown } }[];
  };
  const vector = vectors.find((item) => item.name === name);
  if (!vector) throw new Error("Missing request vector " + route + " " + name);
  return vector.request.body;
}
/** A valid document whose JSON.stringify is its JCS form (the vector of a first write). */
const LIVE_DOCUMENT = requestVector("live.document.put", "first-write");
/** A course that does not exist: a non-teacher is refused as for any course (C-23). */
const COURSE = randomUUID();
/** A student and an assignment that do not exist either (C-23). */
const STUDENT = randomUUID();
const ASSIGNMENT = randomUUID();
const WORK_SOURCE = {
  id: "00000000-0000-4000-8000-00000000c0a1",
  type: "book",
  authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
  year: 2019,
  title: "Izmišljena knjiga o kućnom kompostiranju",
  place: "Izmišljeni grad",
  publisher: "Izmišljena naklada",
};
const SOURCE_NOTES = `/api/v1/works/doc-izmisljeni-rad/sources/${WORK_SOURCE.id}/notes`;
const SOURCE_NOTE_ID = "00000000-0000-4000-8000-00000000b001";
const SOURCE_ANNOTATIONS = `/api/v1/works/doc-izmisljeni-rad/sources/${WORK_SOURCE.id}/annotations`;

const IMPORT_ID = randomUUID();
/** A submission that does not exist; the package link is signed for it (SRV-1807). */
const PACKAGE_SUBMISSION = randomUUID();
function rubricCriterion() {
  const level = { label: "Dobro", descriptor: "Izmišljeni opis." };
  return { id: "tema", title: "Izmišljena tema", levels: [level, level, level] };
}

/** FAK-10-SRV: a record of a faculty that does not exist. */
const AI_RECORD = {
  documents: [
    {
      name: "Smjernice Fakulteta Alfa (test)",
      body: null,
      dated: null,
      url: "https://alfa.example.invalid/smjernice.pdf",
    },
  ],
  items: [
    {
      topic: "declaration",
      applies: "all",
      force: "required",
      quote: false,
      level: null,
      heading: null,
      text: "Student navodi alat i svrhu.",
      document: 0,
      place: "t. 4",
    },
  ],
};

const SESSION_ROUTES = {
  // F4-PM2-R08-SRV: a live session that is no student or holder of the work gets 404.
  "teacher.student-accommodation.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/accommodation`,
    body: () => undefined,
    live: 404,
  },
  // NF-PRAVEDNOST: a live session setting the kinds of a work that is not its own gets 403.
  "student.accommodation-kinds.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/accommodation/kinds`,
    body: () => ({ kinds: [] }),
    live: 403,
  },
  // F4-PM2-R08-SRV: a live session marking a work that is not its own gets 403.
  "student.accommodation.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/accommodation`,
    body: () => ({ marked: true }),
    live: 403,
  },
  // F4-PM2-R08-SRV: a live session that is no student or holder of the work gets 404.
  "student.accommodation.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/accommodation`,
    body: () => undefined,
    live: 404,
  },
  "evidence.open.post": {
    path: "/api/v1/evidence/open",
    body: () => ({ assignmentId: randomUUID() }),
    live: 404,
  },
  "evidence.commit.post": { path: "/api/v1/evidence/commit", body: () => ({}), live: 422 },
  // ED-D-AITRANSFER-SRV: the same commit on the v4 path, the same answers.
  "evidence.commit-four.post": {
    path: "/api/v1/evidence/commit/v4",
    body: () => ({}),
    live: 422,
  },
  // PASTE-IZVOR-SRV: the same commit on the paste source path, the same answers.
  "evidence.commit-paste.post": {
    path: "/api/v1/evidence/commit/paste",
    body: () => ({}),
    live: 422,
  },
  "evidence.replay.post": {
    path: "/api/v1/evidence/replay",
    body: () => ({ documentId: randomUUID(), from: 0 }),
    live: 404,
  },
  "evidence.replay-authors.post": {
    path: "/api/v1/evidence/replay-authors",
    body: () => ({ documentId: randomUUID(), from: 0 }),
    live: 404,
  },
  "evidence.team-changes.post": {
    path: "/api/v1/evidence/team-changes",
    body: () => ({ documentId: randomUUID(), fromRevision: "0" }),
    live: 404,
  },
  "collaboration.comments.post": {
    path: "/api/v1/comments/list",
    body: () => ({ documentId: randomUUID() }),
    live: 403,
  },
  "collaboration.revision-requests.post": {
    path: "/api/v1/revision-requests/list",
    body: () => ({ documentId: randomUUID() }),
    live: 403,
  },
  // SRV-ED43-DORADA-POSALJI: a work that is not the caller's is 404.
  "collaboration.revision-send.post": {
    path: "/api/v1/revision-send",
    body: () => ({ documentId: randomUUID(), message: null }),
    live: 404,
  },
  // SRV-ED-KOM-POTVRDA: a thread that is not the caller's is 404.
  "collaboration.comment-confirmation.post": {
    path: "/api/v1/comment-confirmation/confirm",
    body: () => ({ threadId: randomUUID() }),
    live: 404,
  },
  // OC-22: a thread that is not the caller's is 404.
  "collaboration.comment-criterion.post": {
    path: "/api/v1/comment-criteria",
    body: () => ({
      criterion: { rubricVersion: 0, criterionId: "sources" },
      documentId: randomUUID(),
      threadId: randomUUID(),
    }),
    live: 404,
  },
  // SRV-ED-KOM-VISE-MJESTA: a thread that is not the caller's is 404.
  "collaboration.comment-place.post": {
    path: "/api/v1/comment-places",
    body: () => ({
      anchor: {
        nodeId: "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3b",
        quote: "drugo",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 5,
      },
      documentId: randomUUID(),
      threadId: randomUUID(),
    }),
    live: 404,
  },
  // ED-OGL-18-MJESTO-SRV: a work that is not the caller's is 403, as for a new comment.
  "collaboration.placed-comment.post": {
    path: "/api/v1/placed-comments",
    body: () => ({
      body: "Izmišljeni komentar.",
      documentId: randomUUID(),
      place: { type: "title", quote: "Izmišljeni naslov" },
      revision: 1,
    }),
    live: 403,
  },
  // SRV-ED42-PRIJEDLOZI: a work or suggestion that is not the caller's is 404.
  "collaboration.suggestions-list.post": {
    path: "/api/v1/suggestions/list",
    body: () => ({ documentId: randomUUID() }),
    live: 404,
  },
  "collaboration.suggestions-list-reasons.post": {
    path: "/api/v1/suggestions/list-with-reasons",
    body: () => ({ documentId: randomUUID() }),
    live: 404,
  },
  "collaboration.suggestions.post": {
    path: "/api/v1/suggestions",
    body: () => ({
      anchor: {
        nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
        quote: "izmišljeni",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 10,
      },
      documentId: randomUUID(),
      text: "drugi",
    }),
    live: 404,
  },
  "collaboration.suggestion-accept.post": {
    path: "/api/v1/suggestions/accept",
    body: () => ({ suggestionId: randomUUID() }),
    live: 404,
  },
  "collaboration.suggestion-reject.post": {
    path: "/api/v1/suggestions/reject",
    body: () => ({ suggestionId: randomUUID() }),
    live: 404,
  },
  // NAS-PROTO-PODRIJETLO-SRV: the ranges of a work it may not read are 404.
  "collaboration.suggestion-origins.post": {
    path: "/api/v1/suggestions/origins",
    body: () => ({ documentId: randomUUID(), revision: 1 }),
    live: 404,
  },
  // SRV-1105: a work it may not read is 404 for the list and for both writes.
  "work.consultation-records.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/consultation-records`,
    body: () => undefined,
    live: 404,
  },
  "work.consultation-records.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-records`,
    body: () => ({ heldOn: "2026-11-18", revision: 1, topic: "Tema", agreement: "" }),
    live: 404,
  },
  "work.consultation-additions.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-records/${randomUUID()}/additions`,
    body: () => ({ text: "Dopuna." }),
    live: 404,
  },
  // SRV-ED-ZAPISNIK-POTVRDA: an answer on a work it may not read is 404.
  "work.consultation-confirmation.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-records/${randomUUID()}/confirmation`,
    body: () => ({ state: "confirmed" }),
    live: 404,
  },
  // SRV-1315: a work it may not read is 404 for the list and for the write.
  "work.event-disputes.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/event-disputes`,
    body: () => undefined,
    live: 404,
  },
  "work.event-disputes.post": {
    path: `/api/v1/works/${randomUUID()}/event-disputes`,
    body: () => ({ kind: "dispute", eventId: "pastes/0", text: "Opis." }),
    live: 404,
  },
  // NF-STUDENT-OBJASNJENJE: a work it may not read is 404 for the list and for the write.
  "work.event-explanations.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/event-explanations`,
    body: () => undefined,
    live: 404,
  },
  "work.event-explanations.post": {
    path: `/api/v1/works/${randomUUID()}/event-explanations`,
    body: () => ({ eventId: "pastes/0", context: "dictated" }),
    live: 404,
  },
  // SRV-1106: a work it may not read is 404 for the conversation and for a message.
  "work.messages.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/messages`,
    body: () => undefined,
    live: 404,
  },
  "work.messages.post": {
    path: `/api/v1/works/${randomUUID()}/messages`,
    body: () => ({ text: "Izmišljena poruka." }),
    live: 404,
  },
  // DIKTAT-GOVOR-SRV: a work it may not write in is 404 before the audio is read.
  "work.dictation.post": {
    path: `/api/v1/works/${randomUUID()}/dictation`,
    body: () => ({ audioBase64: "UklGRg==" }),
    live: 404,
  },
  // GLASOVNI-KOMENTAR-SRV: a work it may not read is 404 for the list, the audio, a recording and a deletion.
  "work.voice-comments.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/voice-comments`,
    body: () => undefined,
    live: 404,
  },
  "work.voice-comments.post": {
    path: `/api/v1/works/${randomUUID()}/voice-comments`,
    body: () => ({
      anchor: {
        nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
        quote: "prvi odlomak",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 12,
      },
      mediaType: "audio/webm",
      durationMs: 1000,
      audioBase64: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.alloc(16, 0xab),
      ]).toString("base64"),
    }),
    live: 404,
  },
  "work.voice-comment-audio.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/voice-comments/${randomUUID()}/audio`,
    body: () => undefined,
    live: 404,
  },
  "work.voice-comment.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/voice-comments/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-MENTOR-3: a work that is not the caller's is 404 for the note, the reading place and the marks; the overview of nobody is empty.
  "work.self-note.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/self-note`,
    body: () => undefined,
    live: 404,
  },
  "work.self-note.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/self-note`,
    body: () => ({ text: "Izmišljena bilješka." }),
    live: 404,
  },
  "work.self-note.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/self-note`,
    body: () => undefined,
    live: 404,
  },
  // SRV-F4-PM2-R15: a work that is not the caller's is 404 for the plan.
  "work.plan.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/plan`,
    body: () => undefined,
    live: 404,
  },
  "work.plan.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/plan`,
    body: () => ({
      question: null,
      purposes: [],
      terms: [{ term: "Pojam", definition: "Izmišljena definicija.", kind: "term" }],
    }),
    live: 404,
  },
  // SRV-PLAN-VERZIJA: the same for the plan with its version.
  "work.plan.state.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/plan-state`,
    body: () => undefined,
    live: 404,
  },
  "work.plan.state.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/plan-state`,
    body: () => ({
      question: null,
      purposes: [],
      terms: [{ term: "Pojam", definition: "Izmišljena definicija.", kind: "term" }],
      expectedStateVersion: "0",
    }),
    live: 404,
  },
  // SRV-NF6-SIFRA: a work that is not the caller's is 404 for the sealed note; the caller's own key answers.
  "work.sealed-self-note.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/sealed-self-note`,
    body: () => undefined,
    live: 404,
  },
  "work.sealed-self-note.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/sealed-self-note`,
    body: () => ({
      sealed: {
        v: 1,
        keyId: randomUUID(),
        iv: Buffer.alloc(12, 1).toString("base64url"),
        ct: Buffer.alloc(1296, 2).toString("base64url"),
      },
    }),
    live: 404,
  },
  "work.sealed-self-note.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/sealed-self-note`,
    body: () => undefined,
    live: 404,
  },
  // IDE-R1: the same for the sealed notes at the holes of the work.
  "work.sealed-hole-notes.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/sealed-hole-notes`,
    body: () => undefined,
    live: 404,
  },
  "work.sealed-hole-note.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/sealed-hole-notes/${randomUUID()}`,
    body: () => ({
      sealed: {
        v: 1,
        keyId: randomUUID(),
        iv: Buffer.alloc(12, 1).toString("base64url"),
        ct: Buffer.alloc(4112, 2).toString("base64url"),
      },
    }),
    live: 404,
  },
  "work.sealed-hole-note.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/sealed-hole-notes/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "profile.self-note-key.get": {
    method: "GET",
    path: "/api/v1/me/self-note-key",
    body: () => undefined,
    live: 200,
  },
  "profile.self-note-key.put": {
    method: "PUT",
    path: "/api/v1/me/self-note-key",
    body: () => ({
      v: 1,
      keyId: randomUUID(),
      kdf: { alg: "PBKDF2-SHA-256", iterations: 600000 },
      phrase: {
        salt: Buffer.alloc(16, 1).toString("base64url"),
        iv: Buffer.alloc(12, 2).toString("base64url"),
        ct: Buffer.alloc(48, 3).toString("base64url"),
      },
      recovery: {
        salt: Buffer.alloc(16, 4).toString("base64url"),
        iv: Buffer.alloc(12, 5).toString("base64url"),
        ct: Buffer.alloc(48, 6).toString("base64url"),
      },
      ifVersion: null,
    }),
    live: 200,
  },
  "profile.self-note-key.delete": {
    method: "DELETE",
    path: "/api/v1/me/self-note-key",
    body: () => undefined,
    live: 200,
  },
  // SRV-NF6-SIFRA-2: a key the caller does not keep is 409 and deletes nothing.
  "profile.self-note-key-checked.delete": {
    method: "DELETE",
    path: `/api/v1/me/self-note-key/${randomUUID()}?ifVersion=1`,
    body: () => undefined,
    live: 409,
  },
  "work.reading-place.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/reading-place`,
    body: () => ({ place: { nodeId: "1f0e2d3c-4b5a-4968-8776-655443322110", offset: 1 } }),
    live: 404,
  },
  "work.reading-place.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/reading-place`,
    body: () => undefined,
    live: 404,
  },
  "work.seen.post": {
    path: `/api/v1/works/${randomUUID()}/seen`,
    body: () => ({ items: [{ kind: "message", id: randomUUID() }] }),
    live: 404,
  },
  "work.seen-by-student.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/seen-by-student`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.overview.get": {
    method: "GET",
    path: "/api/v1/teacher/mentorship-overview",
    body: () => undefined,
    live: 200,
  },
  "notifications.list.get": {
    method: "GET",
    path: "/api/v1/notifications",
    body: () => undefined,
    live: 200,
  },
  "notifications.returned-for-revision.list.get": {
    method: "GET",
    path: "/api/v1/notifications/returned-for-revision",
    body: () => undefined,
    live: 200,
  },
  "notifications.messages-and-slots.list.get": {
    method: "GET",
    path: "/api/v1/notifications/messages-and-slots",
    body: () => undefined,
    live: 200,
  },
  "notifications.questionnaires.list.get": {
    method: "GET",
    path: "/api/v1/notifications/questionnaires",
    body: () => undefined,
    live: 200,
  },
  "notifications.read.post": {
    path: `/api/v1/notifications/${randomUUID()}/read`,
    body: () => undefined,
    live: 404,
  },
  // SRV-OBAV-ARHIVA: a notification that is not the session's own is 404 and changes nothing; the
  // account's own muted kinds are read and set again unchanged.
  "notifications.archive.post": {
    path: `/api/v1/notifications/${randomUUID()}/archive`,
    body: () => undefined,
    live: 404,
  },
  "notifications.restore.post": {
    path: `/api/v1/notifications/${randomUUID()}/restore`,
    body: () => undefined,
    live: 404,
  },
  "notifications.snooze.post": {
    path: `/api/v1/notifications/${randomUUID()}/snooze`,
    body: () => ({ until: new Date(Date.now() + 3_600_000).toISOString() }),
    live: 404,
  },
  "notifications.muted-kinds.get": {
    method: "GET",
    path: "/api/v1/notifications/muted-kinds",
    body: () => undefined,
    live: 200,
  },
  "notifications.muted-kinds.put": {
    method: "PUT",
    path: "/api/v1/notifications/muted-kinds",
    body: () => ({ kinds: [] }),
    live: 200,
  },
  // NF-N-OBAV-SRV: the teacher's work events and the muted kinds over every kind.
  "notifications.work-events.list.get": {
    method: "GET",
    path: "/api/v1/notifications/work-events",
    body: () => undefined,
    live: 200,
  },
  // NF-N-OBJAVA-SRV: the student's list of announcement notices.
  "notifications.course-announcements.list.get": {
    method: "GET",
    path: "/api/v1/notifications/course-announcements",
    body: () => undefined,
    live: 200,
  },
  "notifications.muted-kinds-all.get": {
    method: "GET",
    path: "/api/v1/notifications/muted-kinds/all",
    body: () => undefined,
    live: 200,
  },
  "notifications.muted-kinds-all.put": {
    method: "PUT",
    path: "/api/v1/notifications/muted-kinds/all",
    body: () => ({ kinds: [] }),
    live: 200,
  },
  // SRV-1703: a work it may not teach, a draft or an entry that is not its own, and a student asking for a bank are all 404.
  "work.comment-drafts.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/comment-drafts`,
    body: () => undefined,
    live: 404,
  },
  "work.comment-drafts.post": {
    path: `/api/v1/works/${randomUUID()}/comment-drafts`,
    body: () => ({
      text: "Izmišljena napomena.",
      anchor: {
        nodeId: randomUUID(),
        quote: "odlomak",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 7,
      },
    }),
    live: 404,
  },
  "work.comment-drafts-second.post": {
    path: `/api/v1/works/${randomUUID()}/comment-drafts/v2`,
    body: () => ({ text: "Izmišljen opći komentar.", anchor: null, kind: "q" }),
    live: 404,
  },
  "work.comment-draft.delete": {
    method: "DELETE",
    path: `/api/v1/comment-drafts/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "work.comments.publish.post": {
    path: `/api/v1/works/${randomUUID()}/comments/publish`,
    body: () => undefined,
    live: 404,
  },
  "work.comments.publish-selected.post": {
    path: `/api/v1/works/${randomUUID()}/comments/publish-selected`,
    body: () => ({ draftIds: [randomUUID()] }),
    live: 404,
  },
  "work.teacher-notes.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/teacher-notes`,
    body: () => undefined,
    live: 404,
  },
  "work.teacher-notes.post": {
    path: `/api/v1/works/${randomUUID()}/teacher-notes`,
    body: () => ({ text: "Izmišljena bilješka.", anchor: null }),
    live: 404,
  },
  "teacher.defence-questions.get": {
    method: "GET",
    path: `/api/v1/teacher/works/${randomUUID()}/defence-questions`,
    body: () => undefined,
    live: 404,
  },
  "teacher.defence-questions.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/defence-questions`,
    body: () => ({ text: "Izmišljeno pitanje za obranu.", anchor: null }),
    live: 404,
  },
  "work.defence.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/defence`,
    body: () => undefined,
    live: 404,
  },
  "teacher.defence.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/defence`,
    body: () => ({ action: "stop", round: 1, after: 1, feedback: null }),
    live: 404,
  },
  "student.defence.post": {
    path: `/api/v1/student/works/${randomUUID()}/defence`,
    body: () => ({
      round: 1,
      after: 1,
      argument: "Izmišljeno obrazloženje.",
      evidence: {
        nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c03",
        quote: "izmišljena anketa",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 17,
      },
    }),
    live: 404,
  },
  "work.prep.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/prep`,
    body: () => undefined,
    live: 404,
  },
  "teacher.prep.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/prep`,
    body: () => ({ action: "confirm", round: 1, after: 1, text: null }),
    live: 404,
  },
  "student.prep.post": {
    path: `/api/v1/student/works/${randomUUID()}/prep`,
    body: () => ({ round: 1, after: 1, reflection: "Izmišljeni osvrt." }),
    live: 404,
  },
  "teacher.two-mentors.get": {
    method: "GET",
    path: `/api/v1/teacher/works/${randomUUID()}/two-mentors`,
    body: () => undefined,
    live: 404,
  },
  "teacher.two-mentors.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/two-mentors`,
    body: () => ({ action: "agree", proposal: 1, after: 1, text: null }),
    live: 404,
  },
  "work.reading-notes.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/reading-notes`,
    body: () => undefined,
    live: 404,
  },
  "teacher.reading-note.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/reading-notes`,
    body: () => ({ action: "withdraw", id: randomUUID() }),
    live: 404,
  },
  "work.agreements.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/agreements`,
    body: () => undefined,
    live: 404,
  },
  "teacher.agreement.post": {
    path: `/api/v1/teacher/works/${randomUUID()}/agreements`,
    body: () => ({ action: "update", id: randomUUID(), revision: 1, state: "done" }),
    live: 404,
  },
  "student.agreement.post": {
    path: `/api/v1/student/works/${randomUUID()}/agreements`,
    body: () => ({ id: randomUUID(), revision: 1 }),
    live: 404,
  },
  "teacher.group-guides.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/group-guides`,
    body: () => undefined,
    live: 404,
  },
  "teacher.group-guides.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/group-guides`,
    body: () => ({ action: "withdraw", id: randomUUID() }),
    live: 404,
  },
  "student.group-guides.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/group-guides`,
    body: () => undefined,
    live: 404,
  },
  "student.group-guide-step.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/group-guides/${randomUUID()}/steps`,
    body: () => ({ step: 1, done: true }),
    live: 404,
  },
  "teacher.note.delete": {
    method: "DELETE",
    path: `/api/v1/teacher-notes/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.comment-bank.get": {
    method: "GET",
    path: "/api/v1/teacher/comment-bank",
    body: () => undefined,
    live: 200,
  },
  "teacher.comment-bank.post": {
    path: "/api/v1/teacher/comment-bank",
    body: () => ({ text: "Izmišljeno: navedite izvor.", kind: "must" }),
    live: 404,
  },
  "teacher.comment-bank-entry.put": {
    method: "PUT",
    path: `/api/v1/teacher/comment-bank/${randomUUID()}`,
    body: () => ({ text: "Izmišljeno: dopunite izvor.", kind: "sugg", label: "Izvor" }),
    live: 404,
  },
  "teacher.comment-bank.delete": {
    method: "DELETE",
    path: `/api/v1/teacher/comment-bank/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ED-1: the caller's own counts (none here); another's or no template is 404.
  "teacher.comment-bank-usage.get": {
    method: "GET",
    path: "/api/v1/teacher/comment-bank-usage",
    body: () => undefined,
    live: 200,
  },
  "teacher.comment-bank-use.post": {
    path: `/api/v1/teacher/comment-bank/${randomUUID()}/uses`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ED-1: a work it may not read is 404 for the plans and both writes.
  "work.revision-plans.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/revision-plans`,
    body: () => undefined,
    live: 404,
  },
  "work.revision-plans.post": {
    path: `/api/v1/works/${randomUUID()}/revision-plans`,
    body: () => ({ revision: 1, items: [{ text: "Izmišljeno: dopunite metodologiju." }] }),
    live: 404,
  },
  "work.revision-plan-steps.post": {
    path: `/api/v1/works/${randomUUID()}/revision-plans/${randomUUID()}/items/${randomUUID()}/steps`,
    body: () => ({ kind: "response", state: "revised" }),
    live: 404,
  },
  // SRV-PLAN-DORADE: a work it may not read is 404 for the marks and both writes.
  "work.marked-revision-plans.post": {
    path: `/api/v1/works/${randomUUID()}/marked-revision-plans`,
    body: () => ({
      revision: 1,
      items: [{ text: "Izmišljeno: dopunite izvore.", label: "sources", priority: "required" }],
    }),
    live: 404,
  },
  "work.revision-plan-marks.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/revision-plan-marks`,
    body: () => undefined,
    live: 404,
  },
  "work.revision-plan-review.post": {
    path: `/api/v1/works/${randomUUID()}/revision-plans/${randomUUID()}/review`,
    body: () => ({ message: null }),
    live: 404,
  },
  "work.review.post": {
    path: `/api/v1/works/${randomUUID()}/review`,
    body: () => undefined,
    live: 404,
  },
  "work.review-second.post": {
    path: `/api/v1/works/${randomUUID()}/review/v2`,
    body: () => ({ reviewedRevision: 1 }),
    live: 404,
  },
  "work.changes-since-review.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/changes-since-review`,
    body: () => undefined,
    live: 404,
  },
  "work.changes-since-review-structured.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/changes-since-review/structured`,
    body: () => undefined,
    live: 404,
  },
  "work.submitted-round.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/submitted-round`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1702: a work it may not read is 404 for the setting and for setting it.
  "work.direct-edit.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/direct-edit`,
    body: () => undefined,
    live: 404,
  },
  "work.direct-edit.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/direct-edit`,
    body: () => ({ mode: "direct" }),
    live: 404,
  },
  // SRV-1803: a work it may not import into is 404; an import of it is not found.
  "work.imports.post": {
    path: `/api/v1/works/${randomUUID()}/imports`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  // UVOZ-DOCX-FUSNOTE-SRV: the review of a DOCX as v4 asks the same gate.
  "work.imports.preview.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  // UVOZ-SLIKA-SRV: the review with pictures asks the same gate.
  "work.imports.preview-images.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview-images`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  // ED-POB-120-SRV: the review with lists asks the same gate.
  "work.imports.preview-lists.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview-lists`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  // UVOZ-PREGLED-BEZ-SLIKA-SRV: the review that stores nothing asks the same gate.
  "work.imports.review.post": {
    path: `/api/v1/works/${randomUUID()}/imports/review`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.review-full.post": {
    path: `/api/v1/works/${randomUUID()}/imports/review-full`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.preview-full.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview-full`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.review-cited.post": {
    path: `/api/v1/works/${randomUUID()}/imports/review-cited`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.preview-cited.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview-cited`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.review-file.post": {
    path: `/api/v1/works/${randomUUID()}/imports/review-file`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.preview-file.post": {
    path: `/api/v1/works/${randomUUID()}/imports/preview-file`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.review-odt.post": {
    path: `/api/v1/works/${randomUUID()}/imports/review-odt`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.file.post": {
    path: `/api/v1/works/${randomUUID()}/imports/file`,
    body: () => ({ fileBase64: "UEsDBA==", fileName: null }),
    live: 404,
  },
  "work.imports.studio.post": {
    path: `/api/v1/works/${randomUUID()}/imports/studio`,
    body: () => ({ fileBase64: "UEsDBA==", packageHash: "0".repeat(64) }),
    live: 404,
  },
  "work.imports.confirm.post": {
    path: `/api/v1/works/${randomUUID()}/imports/${IMPORT_ID}/confirm`,
    body: () => ({ importId: IMPORT_ID, manifestSha256: "0".repeat(64) }),
    live: 404,
  },
  // PROC-KT-SRV: a version of a work it does not own is 404 before any read of the file.
  "work.milestone-versions.post": {
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/versions`,
    body: () => ({ fileBase64: "UEsDBA==" }),
    live: 404,
  },
  "work.milestone-versions.confirm.post": {
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/versions/${IMPORT_ID}/confirm`,
    body: () => ({ contentSha256: "0".repeat(64) }),
    live: 404,
  },
  "work.milestone-versions.share.post": {
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/versions/${IMPORT_ID}/share`,
    body: () => ({}),
    live: 404,
  },
  "work.milestone-versions.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-versions`,
    body: () => undefined,
    live: 404,
  },
  "work.milestone-versions.compare.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-versions/compare?from=${IMPORT_ID}&to=${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // PROC-META-SRV: the file facts of a version of a work the caller has no part in are 404.
  "work.milestone-versions.file-facts.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-versions/${IMPORT_ID}/file-facts`,
    body: () => undefined,
    live: 404,
  },
  // F4-PM2-R21-SRV: the cloud import; a work it may not import into is 404 before the
  // provider (off here: no OAuth client); the providers list and disconnect need a live session.
  "cloud-imports.providers.get": {
    method: "GET",
    path: "/api/v1/cloud-imports/providers",
    body: () => undefined,
    live: 200,
  },
  "work.cloud-imports.connect.post": {
    path: `/api/v1/works/${randomUUID()}/cloud-imports/google/connect`,
    body: () => ({ returnPath: "/" }),
    live: 404,
  },
  "work.cloud-imports.versions.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/cloud-imports/microsoft/versions?fileRef=b!izmisljeni:01RAD`,
    body: () => undefined,
    live: 404,
  },
  "work.cloud-imports.versions.post": {
    path: `/api/v1/works/${randomUUID()}/cloud-imports/google/versions`,
    body: () => ({ fileRef: "izmisljenaDatoteka", versionId: "r1" }),
    live: 404,
  },
  "cloud-imports.disconnect.post": {
    path: "/api/v1/cloud-imports/google/disconnect",
    body: () => undefined,
    live: 204,
  },
  // PROC-DRIVE-SRV: a work it does not own is 404 before the provider is asked.
  "work.cloud-imports.milestone-versions.post": {
    path: `/api/v1/works/${randomUUID()}/cloud-imports/google/milestones/${randomUUID()}/versions`,
    body: () => ({ fileRef: "izmisljenaDatoteka", versionIds: ["r1"] }),
    live: 404,
  },
  "work.milestone-versions.cloud-source.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-versions/${IMPORT_ID}/cloud-source`,
    body: () => undefined,
    live: 404,
  },
  // SRV-GDOCS: the switch is off in production, so a live session reads enabled false
  // and the consent and the export are 503 gdocs_disabled.
  "gdocs.status.get": {
    method: "GET",
    path: "/api/v1/gdocs",
    body: () => undefined,
    live: 200,
  },
  "gdocs.connect.post": {
    path: "/api/v1/gdocs/connect",
    body: () => ({ returnPath: "/" }),
    live: 503,
  },
  "work.gdocs-export.post": {
    path: `/api/v1/works/${randomUUID()}/gdocs-export`,
    body: () => ({}),
    live: 503,
  },
  // SRV-PUSH: push is off in production, so a live session reads enabled false, a subscription is 503
  // push_disabled, and withdrawing one and the switches still answer.
  "push.status.get": {
    method: "GET",
    path: "/api/v1/push",
    body: () => undefined,
    live: 200,
  },
  "push.subscription.put": {
    method: "PUT",
    path: "/api/v1/push/subscription",
    body: () => requestVector("push.subscription.put", "subscribed"),
    live: 503,
  },
  "push.subscription.delete": {
    method: "DELETE",
    path: "/api/v1/push/subscription",
    body: () => requestVector("push.subscription.delete", "dropped"),
    live: 204,
  },
  "push.preferences.get": {
    method: "GET",
    path: "/api/v1/push/preferences",
    body: () => undefined,
    live: 200,
  },
  "push.preferences.put": {
    method: "PUT",
    path: "/api/v1/push/preferences",
    body: () => ({ revision: true, deadline: true, mentorComment: true }),
    live: 200,
  },
  // SRV-18: a live session naming a work it does not own gets 404 and submits nothing.
  "submission.submit.post": {
    path: "/api/v1/submission",
    body: () => ({ documentId: randomUUID(), revision: 1 }),
    live: 404,
  },
  // PIL-K-IZJAVA-SRV: the second major, the same 404 for a work the session does not own.
  "submission.submit-second.post": {
    path: "/api/v1/submission/v2",
    body: () => ({ documentId: randomUUID(), revision: 1 }),
    live: 404,
  },
  // IDE-F3-SRV-PREDAJA-BLOK: the third major, the same 404 for a work the session does not own.
  "submission.submit-third.post": {
    path: "/api/v1/submission/v3",
    body: () => ({ documentId: randomUUID(), revision: 1 }),
    live: 404,
  },
  // ED-OGL-6-SRV: the fourth major, the same 404 with a message.
  "submission.submit-fourth.post": {
    path: "/api/v1/submission/v4",
    body: () => ({ documentId: randomUUID(), revision: 1, message: "Izmišljena poruka." }),
    live: 404,
  },
  // SRV-23: a live session naming a work it may not read gets 404 and logs nothing.
  "projection.process-summary.post": {
    path: "/api/v1/process-summary",
    body: () => ({ documentId: randomUUID() }),
    live: 404,
  },
  // SRV-9D: the details of a work it may not read are 404 too.
  "projection.process-summary-details.post": {
    path: "/api/v1/process-summary/details",
    body: () => ({ documentId: randomUUID() }),
    live: 404,
  },
  // SRV-8E: an assignment the caller does not teach is the same empty list.
  "teacher.fast-path.post": {
    path: "/api/v1/teacher/fast-path",
    body: () => ({ assignmentId: randomUUID() }),
    live: 200,
  },
  // SRV-9A: the versions of a work it may not read are 404, as a missing work.
  "work.versions.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/versions`,
    body: () => undefined,
    live: 404,
  },
  "work.versions-second.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/versions-v2`,
    body: () => undefined,
    live: 404,
  },
  // INT-21 C: a restore on a work it does not own is 404, as a missing work.
  "work.restore.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/restores`,
    body: () => ({ fromRevision: 1 }),
    live: 404,
  },
  // R-205: the restored paragraphs of a work it does not own or read are 404, as a missing work.
  "work.paragraph-restores.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/paragraph-restores`,
    body: () => ({ fromRevision: 1, revision: 2, blockId: randomUUID() }),
    live: 404,
  },
  "work.paragraph-restores.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/paragraph-restores`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ED-VERZIJA-TOCKA: a saved point on a work it does not own is 404, as a missing work.
  "work.checkpoints.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/checkpoints`,
    body: () => ({ name: "Izmišljena točka" }),
    live: 404,
  },
  // R-13-SRV: the replay moments of a work it may not read are 404, as a missing work.
  "work.replay-moments.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/replay-moments`,
    body: () => undefined,
    live: 404,
  },
  // R-203: the state of the record of a work it may not read is 404, as a missing work.
  "work.record-state.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/record-state`,
    body: () => undefined,
    live: 404,
  },
  // R-155: the rules at the start of a work it may not read are 404, as a missing work.
  "work.rules-at-start.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/rules-at-start`,
    body: () => undefined,
    live: 404,
  },
  // ED-POB-54-SRV: the notes on the versions of a work it does not own are 404, as a missing work.
  "work.version-notes.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/version-notes`,
    body: () => undefined,
    live: 404,
  },
  "work.version-note.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/checkpoints/1/note`,
    body: () => ({ note: "Izmišljena bilješka" }),
    live: 404,
  },
  // ED-POB-10.a: the place of a work it does not own is 404, as a missing work.
  "work.editing-place.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/editing-place`,
    body: () => undefined,
    live: 404,
  },
  "work.editing-place.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/editing-place`,
    body: () => ({ place: { block: "izmisljeni-odlomak", offset: 0 } }),
    live: 404,
  },
  // SRV-1310: the export of a work it may not read is 404, as a missing work.
  "work.export.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export?format=docx`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V14-SHEET-CSV: the CSV of a work it may not read is 404, as a missing work.
  "work.export-sheet-csv.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/csv`,
    body: () => undefined,
    live: 404,
  },
  // IZVOZ-ODT-SRV: the ODT of a work it may not read is 404, as a missing work.
  "work.export-odt.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/odt`,
    body: () => undefined,
    live: 404,
  },
  // LEKTA-IZVOZ-VERZIJE: the saved text of a work it may not read is 404, as a missing work.
  "work.export-text.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/text`,
    body: () => undefined,
    live: 404,
  },
  // ED-POB-106: the DOCX with uncited sources of a work it may not read is 404, as a missing work.
  // ED-POB-129-SRV: the export with lists of a work it may not read is 404, as a missing work.
  "work.export-chapter.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/chapter?format=docx&chapter=${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "work.export-with-all-lists.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/with-all-lists?format=odt&lists=appendices`,
    body: () => undefined,
    live: 404,
  },
  "work.export-with-lists.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/with-lists?format=odt&lists=tables`,
    body: () => undefined,
    live: 404,
  },
  // ED-POB-51-SRV: the export with abbreviations of a work it may not read is 404 too.
  "work.export-with-abbreviations.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/with-abbreviations?format=docx`,
    body: () => undefined,
    live: 404,
  },
  "work.export-with-uncited.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/with-uncited?uncited=all`,
    body: () => undefined,
    live: 404,
  },
  "work.export-choice.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/choice?highlights=none`,
    body: () => undefined,
    live: 404,
  },
  // ED-POB-58: the DOCX with comments of a work it may not read is 404, as a missing work.
  "work.export-comments.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/comments`,
    body: () => undefined,
    live: 404,
  },
  // LEKTA-IZVOZ-VERZIJE: the rules of a work it may not read are 404, as a missing work.
  "work.export-rules.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/rules`,
    body: () => undefined,
    live: 404,
  },
  // REPRO-OBLIK-LISTA: the page of a work it may not read is 404, as a missing work.
  "work.page-shape.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/page-shape`,
    body: () => undefined,
    live: 404,
  },
  // FAK-4-SRV: the citation style of a work it may not read is 404, as a missing work.
  "work.citation-style.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/citation-style`,
    body: () => undefined,
    live: 404,
  },
  "work.citation-style.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/citation-style`,
    body: () => ({ style: "apa" }),
    live: 404,
  },
  // SRV-V14-SHEET-XLSX: the .xlsx of a work it may not read is 404, as a missing work.
  "work.export-sheet-xlsx.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/xlsx`,
    body: () => undefined,
    live: 404,
  },
  "work.export-sheet-xlsx-verified.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export/xlsx/verified?versionId=1`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V13-RUTA-IZVOZ: the slides export of a work it may not read is 404, as a missing work.
  "work.export-slides.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/export-slides?format=pptx`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1312: the portable record of a submission that is not the caller's is 404, as a missing one.
  "student.portable-record.get": {
    method: "GET",
    path: `/api/v1/student/submissions/${randomUUID()}/portable-record`,
    body: () => undefined,
    live: 404,
  },
  // R-25: the same record with a signed list, the same 404.
  "student.portable-record-second.get": {
    method: "GET",
    path: `/api/v1/student/submissions/${randomUUID()}/portable-record/v2`,
    body: () => undefined,
    live: 404,
  },
  // NF-S-EVID-IZVOZ-SRV: the evidence export of a work that is not the caller's is 404, as a missing one.
  "student.evidence-export.get": {
    method: "GET",
    path: `/api/v1/student/works/${randomUUID()}/evidence-export`,
    body: () => undefined,
    live: 404,
  },
  // OC-83: the grade record of a work that is not the caller's is 404, as a missing one.
  "student.grade-record.get": {
    method: "GET",
    path: `/api/v1/student/works/${randomUUID()}/grade-record`,
    body: () => undefined,
    live: 404,
  },
  // ED-NOV-05-SRV: two works that are not the caller's are 404, as missing ones.
  "student.work-own-reuse.get": {
    method: "GET",
    path: `/api/v1/student/works/${randomUUID()}/own-reuse/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // NF-PORTFELJ: a work that is not in the caller's archive makes the whole portfolio 404.
  "student.process-portfolio.post": {
    method: "POST",
    path: "/api/v1/student/process-portfolio",
    body: () => ({ assignmentIds: [randomUUID()] }),
    live: 404,
  },
  // SRV-1807: a link that is not this session's, or a submission that is not the caller's, is 404.
  "student.submission-package-link.post": {
    method: "POST",
    path: `/api/v1/student/submissions/${randomUUID()}/package-link`,
    body: () => ({ kind: "package" }),
    live: 404,
  },
  // The link is this session's own (issued with its token), so the download
  // reaches the session check: a live session reads no such submission (404),
  // and the same link with the cookie after logout is 401, not the 404 of a
  // foreign link.
  "student.submission-package.get": {
    method: "GET",
    path: `/api/v1/student/submissions/${PACKAGE_SUBMISSION}/package/package`,
    pathFor: (token: string) =>
      `/api/v1/student/submissions/${PACKAGE_SUBMISSION}/package/package?token=${
        issuePackageLink(token, PACKAGE_SUBMISSION, "package", Date.now()).token
      }`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1902: a link that is not this session's, or an assignment the caller does not teach, is 404.
  "teacher.submissions-bulk-link.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/submissions-bulk-link`,
    body: () => ({ format: "pdf" }),
    live: 404,
  },
  "teacher.submissions-bulk.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/submissions-bulk/pdf?token=1763800000000.${"A".repeat(43)}`,
    body: () => undefined,
    live: 404,
  },
  "work.export-pdf-with-uncited.get": {
    method: "GET",
    path: `/api/v1/assignments/${randomUUID()}/works/${randomUUID()}/export/pdf/with-uncited?uncited=all`,
    body: () => undefined,
    live: 404,
  },
  "work.export-pdf-choice.get": {
    method: "GET",
    path: `/api/v1/assignments/${randomUUID()}/works/${randomUUID()}/export/pdf/choice?highlights=none`,
    body: () => undefined,
    live: 404,
  },
  "work.export-pdf.get": {
    method: "GET",
    path: `/api/v1/assignments/${randomUUID()}/works/${randomUUID()}/export/pdf`,
    body: () => undefined,
    live: 404,
  },
  "work.version.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/versions/1`,
    body: () => undefined,
    live: 404,
  },
  "work.compare.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/compare?from=1&to=2`,
    body: () => undefined,
    live: 404,
  },
  "work.consultation-slots.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/consultation-slots`,
    body: () => undefined,
    live: 403,
  },
  "work.consultation-slots.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-slots`,
    body: () => ({ startsAt: new Date(Date.now() + 86_400_000).toISOString() }),
    live: 403,
  },
  "work.consultation-slots.patch": {
    method: "PATCH",
    path: `/api/v1/works/${randomUUID()}/consultation-slots/${randomUUID()}`,
    body: () => ({ action: "confirm" }),
    live: 403,
  },
  // SRV-MENTOR-1: a work the live account has no relation to; slots 403, tasks 404.
  "work.consultation-slot-details.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/consultation-slot-details`,
    body: () => undefined,
    live: 403,
  },
  "work.consultation-slot-requests.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-slot-requests`,
    body: () => ({ startsAt: new Date(Date.now() + 86_400_000).toISOString() }),
    live: 403,
  },
  "work.consultation-slot-close.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-slots/${randomUUID()}/close`,
    body: () => ({ action: "withdraw" }),
    live: 403,
  },
  "work.consultation-tasks.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/consultation-tasks`,
    body: () => undefined,
    live: 404,
  },
  "work.consultation-tasks.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-records/${randomUUID()}/tasks`,
    body: () => ({ text: "Izmišljeni zadatak." }),
    live: 404,
  },
  "work.consultation-task-mark.post": {
    path: `/api/v1/works/${randomUUID()}/consultation-tasks/${randomUUID()}/mark`,
    body: () => ({ done: true }),
    live: 404,
  },
  // SRV-MENTOR-1: the live account is no teacher, so opening reads 404; its own lists are empty.
  "mentorship.open.post": {
    path: "/api/v1/mentorships",
    body: () => ({ studentId: randomUUID(), workType: "master_thesis" }),
    live: 404,
  },
  "mentorship.student-mentorships.get": {
    method: "GET",
    path: "/api/v1/student/mentorships",
    body: () => undefined,
    live: 200,
  },
  "notifications.mentorship-opened.list.get": {
    method: "GET",
    path: "/api/v1/notifications/mentorship-opened",
    body: () => undefined,
    live: 200,
  },
  "work.interview.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/interview`,
    body: () => undefined,
    live: 403,
  },
  "work.interview-pdf.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/interview/pdf`,
    body: () => undefined,
    live: 403,
  },
  "work.interview-questions.post": {
    path: `/api/v1/works/${randomUUID()}/interview/questions`,
    body: () => ({ questionText: "Kako je nastao ovaj odlomak?" }),
    live: 403,
  },
  "work.interview-questions.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/interview/questions/${randomUUID()}`,
    body: () => undefined,
    live: 403,
  },
  "work.interview-question-close.post": {
    path: `/api/v1/works/${randomUUID()}/interview/questions/${randomUUID()}/close`,
    body: () => ({ systemError: false, reason: "Izmišljeni razlog." }),
    live: 403,
  },
  "work.interview-question-criterion.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/interview/questions/${randomUUID()}/criterion`,
    body: () => ({ criterion: null }),
    live: 403,
  },
  "work.interview-invite.post": {
    path: `/api/v1/works/${randomUUID()}/interview/invite`,
    body: () => undefined,
    live: 403,
  },
  "work.interview-appointment.put": {
    method: "PUT",
    path: `/api/v1/works/${randomUUID()}/interview/appointment`,
    body: () => ({ consultationSlotId: randomUUID() }),
    live: 403,
  },
  "work.interview-held.post": {
    path: `/api/v1/works/${randomUUID()}/interview/held`,
    body: () => ({ date: "2026-11-01" }),
    live: 403,
  },
  "work.interview-explanations.post": {
    path: `/api/v1/works/${randomUUID()}/interview/explanations`,
    body: () => ({ text: "Objašnjenje." }),
    live: 403,
  },
  "work.interview-notes.post": {
    path: `/api/v1/works/${randomUUID()}/interview/notes`,
    body: () => ({
      fileName: "biljeska.txt",
      mediaType: "text/plain",
      contentBase64: Buffer.from("Bilješka.").toString("base64"),
    }),
    live: 403,
  },
  "mentorship.key-dates.get": {
    method: "GET",
    path: `/api/v1/mentorships/${randomUUID()}/key-dates`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1414: the student's own requests and candidates; the live account holds no teacher role.
  "mentorship.student-requests.get": {
    method: "GET",
    path: "/api/v1/student/mentorship-requests",
    body: () => undefined,
    live: 200,
  },
  // SRV-MENTOR-PRAVO: the live account has no study data, so it may not ask
  // for a mentor: 403 with reason mentorship_not_eligible.
  "mentorship.student-mentor-candidates.get": {
    method: "GET",
    path: "/api/v1/student/mentor-candidates",
    body: () => undefined,
    live: 403,
  },
  // SRV-1412: an assignment of no course of the account is 404; its own works are none.
  "student-work.start.post": {
    path: `/api/v1/assignments/${randomUUID()}/start`,
    body: () => undefined,
    live: 404,
  },
  "student-work.works.get": {
    method: "GET",
    path: "/api/v1/student/works",
    body: () => undefined,
    live: 200,
  },
  // SRV-1407: a request, or a teacher, the account has no relation to is 404.
  "mentorship.requests.post": {
    path: "/api/v1/mentorship-requests",
    body: () => ({ teacherId: randomUUID(), workType: "master_thesis" }),
    live: 404,
  },
  "mentorship.request-approve.post": {
    path: `/api/v1/mentorship-requests/${randomUUID()}/approve`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.request-decline.post": {
    path: `/api/v1/mentorship-requests/${randomUUID()}/decline`,
    body: () => ({}),
    live: 404,
  },
  "mentorship.request-withdraw.post": {
    path: `/api/v1/mentorship-requests/${randomUUID()}/withdraw`,
    body: () => undefined,
    live: 404,
  },
  "institution.teaching-team.get": {
    method: "GET",
    path: `/api/v1/courses/${randomUUID()}/team`,
    body: () => undefined,
    live: 403,
  },
  "institution.teaching-team-view.get": {
    method: "GET",
    path: `/api/v1/courses/${randomUUID()}/team/view`,
    body: () => undefined,
    live: 403,
  },
  "institution.teaching-team-candidates.get": {
    method: "GET",
    path: `/api/v1/courses/${randomUUID()}/team/candidates`,
    body: () => undefined,
    live: 403,
  },
  "institution.teaching-team.post": {
    path: `/api/v1/courses/${randomUUID()}/team`,
    body: () => ({ assistantIds: [] }),
    live: 403,
  },
  "institution.teaching-group-members.put": {
    method: "PUT",
    path: `/api/v1/courses/${randomUUID()}/groups/${randomUUID()}/members`,
    body: () => ({ assistantIds: [], studentIds: [] }),
    live: 403,
  },
  "mentorship.notes.get": {
    method: "GET",
    path: `/api/v1/mentorships/${randomUUID()}/notes`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.working-style.get": {
    method: "GET",
    path: `/api/v1/student/mentors/${randomUUID()}/working-style`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.working-style.put": {
    method: "PUT",
    path: "/api/v1/teacher/mentor-working-style",
    body: () => ({ text: "Izmisljeni nacin rada." }),
    live: 403,
  },
  "mentorship.notes.post": {
    path: `/api/v1/mentorships/${randomUUID()}/notes`,
    body: () => ({ body: "Izmisljena biljeska." }),
    live: 404,
  },
  // SRV-V19-DNEVNIK-RUTE: a live session with no part in any practice reads 404 (or an empty list).
  "practice.placements.post": {
    path: "/api/v1/practice/placements",
    body: () => ({
      mentorshipId: randomUUID(),
      organisationName: "Izmisljena organizacija",
      startsOn: "2026-10-01",
      endsOn: "2026-12-01",
    }),
    live: 404,
  },
  "practice.placements.get": {
    method: "GET",
    path: "/api/v1/practice/placements",
    body: () => undefined,
    live: 200,
  },
  "practice.entries.get": {
    method: "GET",
    path: `/api/v1/practice/placements/${randomUUID()}/entries`,
    body: () => undefined,
    live: 404,
  },
  "practice.entries.post": {
    path: `/api/v1/practice/placements/${randomUUID()}/entries`,
    body: () => ({ date: "2026-11-02", hours: 4, text: "Izmisljeni zapis." }),
    live: 404,
  },
  "practice.signoffs.post": {
    path: `/api/v1/practice/placements/${randomUUID()}/signoffs`,
    body: () => ({ throughDate: "2026-11-02" }),
    live: 404,
  },
  "practice.signoffs.get": {
    method: "GET",
    path: `/api/v1/practice/placements/${randomUUID()}/signoffs`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V19-GRUPA-RUTE: a live session with no part in any assignment of teams reads 404.
  "institution.assignment-team-setting.put": {
    method: "PUT",
    path: `/api/v1/institution/assignments/${randomUUID()}/team-setting`,
    body: () => ({ enabled: true, minSize: 2, maxSize: 4, formation: "student_choice" }),
    live: 404,
  },
  "institution.assignment-team-setting.get": {
    method: "GET",
    path: `/api/v1/institution/assignments/${randomUUID()}/team-setting`,
    body: () => undefined,
    live: 404,
  },
  "student.work-team.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/team`,
    body: () => undefined,
    live: 404,
  },
  "student.work-team.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/team`,
    body: () => ({ action: "create" }),
    live: 404,
  },
  "teacher.work-teams.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams`,
    body: () => undefined,
    live: 404,
  },
  "teacher.work-teams.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams`,
    body: () => undefined,
    live: 404,
  },
  "teacher.work-teams-second.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams-v2`,
    body: () => ({ requestKey: randomUUID() }),
    live: 404,
  },
  "teacher.work-team-member.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams/${randomUUID()}/members`,
    body: () => ({ studentId: randomUUID(), action: "add" }),
    live: 404,
  },
  "student.work-team-contribution.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/team/contribution`,
    body: () => undefined,
    live: 404,
  },
  "teacher.work-team-contribution.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams/${randomUUID()}/contribution`,
    body: () => undefined,
    live: 404,
  },
  // NF-S-TIM-DOK-SRV-2: a live session with no part in the assignment or team reads 404.
  "student.work-team-document.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/team/document`,
    body: () => undefined,
    live: 404,
  },
  "teacher.work-team-document.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/teams/${randomUUID()}/document`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V19-RECENZIJA-RUTE: a live session with no part in any peer review reads 404.
  "peer-review.round.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review`,
    body: () => ({
      opensAt: "2026-12-01T08:00:00.000Z",
      dueAt: "2026-12-08T08:00:00.000Z",
      reviewsPerStudent: 2,
      rubrics: [{ key: "clarity", label: "Clarity" }],
    }),
    live: 404,
  },
  "peer-review.round.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review`,
    body: () => undefined,
    live: 404,
  },
  "peer-review.allocate.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/allocations`,
    body: () => undefined,
    live: 404,
  },
  "peer-review.teacher-overview.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/overview`,
    body: () => undefined,
    live: 404,
  },
  "peer-review.review.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/reviews/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "peer-review.moderation.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/reviews/${randomUUID()}/moderation`,
    body: () => ({ action: "approve" }),
    live: 404,
  },
  "student.peer-review-response.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/reviews/${randomUUID()}/response`,
    body: () => ({ response: "Invented response." }),
    live: 404,
  },
  "peer-review.calibration-sample.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/calibration-samples`,
    body: () => ({
      title: "Invented sample",
      text: "Invented text.",
      levels: [{ key: "clarity", level: 3 }],
    }),
    live: 404,
  },
  "peer-review.calibration-overview.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/calibration`,
    body: () => undefined,
    live: 404,
  },
  "student.peer-review-calibration.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/calibration`,
    body: () => undefined,
    live: 404,
  },
  "student.peer-review-calibration-rating.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/calibration/${randomUUID()}/rating`,
    body: () => ({ levels: [{ key: "clarity", level: 3 }] }),
    live: 404,
  },
  "student.peer-review-usefulness.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/reviews/${randomUUID()}/usefulness`,
    body: () => ({ level: 4 }),
    live: 404,
  },
  "peer-review.review-withdrawal.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/peer-review/reviews/${randomUUID()}/withdrawal`,
    body: () => ({ reason: "Invented reason." }),
    live: 404,
  },
  "student.peer-review-tasks.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/tasks`,
    body: () => undefined,
    live: 404,
  },
  "student.peer-review-work.get": {
    method: "GET",
    path: `/api/v1/student/peer-review/tasks/${randomUUID()}/work`,
    body: () => undefined,
    live: 404,
  },
  "student.peer-review.post": {
    method: "POST",
    path: `/api/v1/student/peer-review/tasks/${randomUUID()}/review`,
    body: () => ({ byRubric: [{ key: "clarity", text: "Invented text." }] }),
    live: 404,
  },
  "student.peer-reviews-received.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/peer-review/received`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V18-KODIRANJE-SIFRARNIK: a live session with no code of that id reads 404; the codebook itself is the caller's own.
  "student.qual-codes.get": {
    method: "GET",
    path: "/api/v1/student/qual/codes",
    body: () => undefined,
    live: 200,
  },
  "student.qual-codes.post": {
    method: "POST",
    path: "/api/v1/student/qual/codes",
    body: () => ({ name: "Izmišljeni kod nakon odjave" }),
    live: 201,
  },
  "student.qual-code.patch": {
    method: "PATCH",
    path: `/api/v1/student/qual/codes/${randomUUID()}`,
    body: () => ({ name: "Izmišljeni novi naziv" }),
    live: 404,
  },
  "student.qual-code.delete": {
    method: "DELETE",
    path: `/api/v1/student/qual/codes/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-MENTOR-2: a live session with no part in any thesis.
  "institution.thesis-forms.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-forms",
    body: () => undefined,
    live: 200,
  },
  "institution.thesis-forms.post": {
    path: "/api/v1/institution/thesis-forms",
    body: () => ({
      code: "prijava-teme",
      title: "Izmišljena prijava teme",
      workTypes: ["master_thesis"],
      active: true,
    }),
    live: 403,
  },
  "institution.thesis-settings.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-settings",
    body: () => undefined,
    live: 403,
  },
  "institution.thesis-settings.put": {
    method: "PUT",
    path: "/api/v1/institution/thesis-settings",
    body: () => ({ mentorConsentRequired: true }),
    live: 403,
  },
  "work.thesis-forms.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-forms",
    body: () => undefined,
    live: 404,
  },
  "work.thesis-form.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-forms/prijava-teme",
    body: () => ({ state: "submitted" }),
    live: 404,
  },
  "work.submission-acceptance.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/submission-acceptance",
    body: () => undefined,
    live: 404,
  },
  "work.submission-acceptance.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/submission-acceptance",
    body: () => ({ submissionId: "00000000-0000-4000-8000-000000000a06" }),
    live: 404,
  },
  "work.mentor-consent.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/mentor-consent",
    body: () => undefined,
    live: 404,
  },
  "work.mentor-consent.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/mentor-consent",
    body: () => ({ given: true }),
    live: 404,
  },
  "work.thesis-stage.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-stage",
    body: () => undefined,
    live: 404,
  },
  "work.thesis-stage.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-stage",
    body: () => ({ stage: "submitted_to_office" }),
    live: 404,
  },
  // ED-NOV-02-SRV: a live session with no thesis of its own reads 404 on both.
  "work.repository-details.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/repository-details",
    body: () => undefined,
    live: 404,
  },
  "work.repository-details.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/repository-details",
    body: () => ({
      expectedVersion: 0,
      language: "hr",
      titles: [],
      abstracts: [],
      keywords: [],
      funding: null,
      statement: null,
      access: null,
    }),
    live: 404,
  },
  // SRV-V16-TEMA-PRIJEDLOG: a live session with no part in any thesis reads 404 on all three.
  "work.thesis-topic.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-topic",
    body: () => undefined,
    live: 404,
  },
  "work.thesis-topic.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-topic",
    body: () => ({ title: "Izmišljena tema rada" }),
    live: 404,
  },
  "work.thesis-topic-decision.post": {
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-topic/decision",
    body: () => ({ version: 1, decision: "approved" }),
    live: 404,
  },
  // SRV-V16-POVJERENSTVO-ZAPIS: a live session with no part in any thesis reads 404 on both.
  "work.thesis-committee.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-committee",
    body: () => undefined,
    live: 404,
  },
  "work.thesis-committee.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/thesis-committee",
    body: () => ({ members: [] }),
    live: 404,
  },
  // NF-S-REPOZITORIJ-SRV: a live session with no part in any thesis reads 404.
  "work.repository-package.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/repository-package",
    body: () => undefined,
    live: 404,
  },
  // ED-NOV-02-SRV: the second version of the package, as the first.
  "work.repository-package-second.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/repository-package/v2",
    body: () => undefined,
    live: 404,
  },
  // SRV-V16-POPIS-FAKULTET: a live session of an account that is no administrator reads 403.
  "institution.thesis-overview.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview",
    body: () => undefined,
    live: 403,
  },
  // NF-A-IZVJESCE-DEKANAT-SRV: the same, for the report and its CSV.
  "institution.thesis-report.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview/report",
    body: () => undefined,
    live: 403,
  },
  "institution.thesis-report-csv.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview/report/csv",
    body: () => undefined,
    live: 403,
  },
  // SRV-IZVJESCA-USTANOVE-DODATAK: the report by week and programme, and its totals.
  "institution.thesis-report-filtered.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview/report/filtered",
    body: () => undefined,
    live: 403,
  },
  "institution.thesis-report-filtered-csv.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview/report/filtered/csv",
    body: () => undefined,
    live: 403,
  },
  "institution.thesis-report-totals-csv.get": {
    method: "GET",
    path: "/api/v1/institution/thesis-overview/report/totals/csv",
    body: () => undefined,
    live: 403,
  },
  "student.my-assignments.get": {
    method: "GET",
    path: "/api/v1/student/my-assignments",
    body: () => undefined,
    live: 200,
  },
  "student.assignment-progress.get": {
    method: "GET",
    path: "/api/v1/student/assignment-progress",
    body: () => undefined,
    live: 200,
  },
  "student.archive.get": {
    method: "GET",
    path: "/api/v1/student/archive",
    body: () => undefined,
    live: 200,
  },
  "student.assignment-writing-pace.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/writing-pace`,
    body: () => undefined,
    live: 404,
  },
  // SRV-STU-PLAN: the caller's own plan of steps for an assignment, and the automatic plan.
  "student.assignment-plan.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/plan`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-plan.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/plan`,
    body: () => ({ expectedStateVersion: "0", steps: [] }),
    live: 404,
  },
  "student.assignment-plan-suggestion.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/plan/suggestion`,
    body: () => undefined,
    live: 404,
  },
  "student.enrollments.get": {
    method: "GET",
    path: "/api/v1/student/enrollments",
    body: () => undefined,
    live: 200,
  },
  "student.materials.list.get": {
    method: "GET",
    path: "/api/v1/student/materials",
    body: () => undefined,
    live: 200,
  },
  "student.assignment-work.get": {
    method: "GET",
    path: "/api/v1/student/assignment-work",
    body: () => undefined,
    live: 200,
  },
  "student.submission-notes.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/submission-notes`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-notes.post": {
    path: "/api/v1/student/submission-notes",
    body: () => ({ assignmentId: ASSIGNMENT, text: "Izmišljena napomena o radu." }),
    live: 404,
  },
  "student.source-self-reports.post": {
    path: "/api/v1/student/source-self-reports",
    body: () => ({ assignmentId: ASSIGNMENT, text: "Izmišljen izostavljeni izvor." }),
    live: 404,
  },
  // Faza 3: the student's assignment list, own access log of a work that is not
  // theirs (404), enrolment by code (503: this institution is inserted without
  // provisioning, so it has no institution_settings row and the RPC raises ZD503)
  // and the notice of an assignment the session cannot see (404).
  "student.assignments.get": {
    method: "GET",
    path: "/api/v1/student/assignments",
    body: () => undefined,
    live: 200,
  },
  // INT-31: the assignments of the caller's open mentorships; none here, so an empty list.
  "student.mentored-assignments.get": {
    method: "GET",
    path: "/api/v1/student/mentored-assignments",
    body: () => undefined,
    live: 200,
  },
  // FUN-ROKOVI-LJUSKA-SRV: the nearest deadlines of the shell.
  "profile.upcoming-deadlines.get": {
    method: "GET",
    path: "/api/v1/me/upcoming-deadlines",
    body: () => undefined,
    live: 200,
  },
  // STU-KALENDAR-VEZA: the student's calendar link (the public feed has no 401).
  "student.calendar-feed.get": {
    method: "GET",
    path: "/api/v1/student/calendar-feed",
    body: () => undefined,
    live: 200,
  },
  "student.calendar-feed.post": {
    method: "POST",
    path: "/api/v1/student/calendar-feed",
    body: () => undefined,
    live: 200,
  },
  "student.calendar-feed-courses.post": {
    method: "POST",
    path: "/api/v1/student/calendar-feed/courses",
    body: () => ({ courseIds: [COURSE] }),
    live: 404,
  },
  "student.calendar-feed.delete": {
    method: "DELETE",
    path: "/api/v1/student/calendar-feed",
    body: () => undefined,
    live: 200,
  },
  // NTE-PLO-1-SRV: what waits for a teacher and mentor.
  "teacher.pending-summary.get": {
    method: "GET",
    path: "/api/v1/teacher/pending-summary",
    body: () => undefined,
    // The live actor of this test is no teacher, as for the calendar below.
    live: 403,
  },
  // ARH-S8c: the same list, with the works whose names are withheld.
  "teacher.pending-summary-second.get": {
    method: "GET",
    path: "/api/v1/teacher/pending-summary-v2",
    body: () => undefined,
    live: 403,
  },
  // NF-N-KAL-SRV: the deadline calendar of a teacher and mentor.
  "teacher.deadline-calendar.get": {
    method: "GET",
    path: "/api/v1/teacher/deadline-calendar?from=2027-01-01&to=2027-01-31",
    body: () => undefined,
    // The live actor of this test is no teacher: 403, never a calendar of someone else.
    live: 403,
  },
  // EVID-KLIJENT-PROVJERA-SRV: a day not yet closed has no checkpoint (404, nothing read); the
  // keys are the process signer's, and this test's environment configures no signing key (503).
  "evidence.log-inclusion.get": {
    method: "GET",
    path: `/api/v1/evidence/log/inclusion?digest=${"0".repeat(64)}&day=2999-01-01`,
    body: () => undefined,
    live: 404,
  },
  "evidence.log-consistency.get": {
    method: "GET",
    path: "/api/v1/evidence/log/consistency?firstSize=0&day=2999-01-01",
    body: () => undefined,
    live: 404,
  },
  "evidence.log-keys.get": {
    method: "GET",
    path: "/api/v1/evidence/log/keys",
    body: () => undefined,
    live: 503,
  },
  "student.access-log.get": {
    method: "GET",
    path: `/api/v1/student/works/${randomUUID()}/access-log`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1706: the same log in days; a work that is not the caller's is 404.
  "work.access.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/access`,
    body: () => undefined,
    live: 404,
  },
  "student.enrollments.post": {
    path: "/api/v1/student/enrollments",
    body: () => ({ code: "IZMISLJENI-KOD-1" }),
    live: 503,
  },
  // F4-OPE-R03-SRV: the v1 enrolment over the same RPC answers the same.
  "institution.enrollments.post": {
    path: "/api/v1/institution/enrollments",
    body: () => ({ code: "IZMISLJENI-KOD-1" }),
    live: 503,
  },
  "student.notice-read.post": {
    path: `/api/v1/student/assignments/${ASSIGNMENT}/notice-read`,
    body: () => ({ versionNo: 1 }),
    live: 404,
  },
  // SRV-1101: the same for the text check configuration.
  // SRV-1102: the proofs of a source; a live session that is no student of the work gets 404.
  // SRV-10C: the attachments of a work; a live session that is no party to the work gets 404.
  "work.attachments.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments`,
    body: () => ({
      imageBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY2BgYGAAAAAFAAGKM+MAAAAAAElFTkSuQmCC",
    }),
    live: 404,
  },
  "work.attachments.get": {
    method: "GET",
    path: `/api/v1/work-attachments/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SLIKA-SVG-SRV: a sanitized SVG image; a live session that is no party to the work gets 404.
  "work.attachments-svg.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments/svg`,
    body: () => ({
      svgBase64: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>',
      ).toString("base64"),
    }),
    live: 404,
  },
  "work.attachments-svg.get": {
    method: "GET",
    path: `/api/v1/work-attachments/${randomUUID()}/svg`,
    body: () => undefined,
    live: 404,
  },
  // SL-1: the used space of a work's images; a live session that is no student of the work gets 404.
  "work.attachments-usage.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments/usage`,
    body: () => undefined,
    live: 404,
  },
  // ED-POB-142-SRV: the blurred copies of a student's pictures; a live session that is no student of the work gets 404.
  "work.attachments-blurs.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments/blurs`,
    body: () => ({ copyAttachmentId: randomUUID(), originalAttachmentId: null }),
    live: 404,
  },
  "work.attachments-blurs.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments/blurs`,
    body: () => undefined,
    live: 404,
  },
  "work.attachments-origins.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/attachments/origins`,
    body: () => undefined,
    live: 404,
  },
  // SRV-PRILOZI-ISTR: the research attachments of a work; a live session that is no party to the work gets 404.
  "student.research-attachments.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/research-attachments`,
    body: () => ({
      kind: "dataset",
      fileName: "anketa.csv",
      contentBase64: Buffer.from("a;b\n1;2\n").toString("base64"),
      title: "Izmišljena anketa",
      authors: ["Horvat, A."],
      year: 2026,
      versionLabel: null,
      description: null,
      license: null,
      includeInSubmission: true,
    }),
    live: 404,
  },
  "student.research-attachments.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/research-attachments`,
    body: () => undefined,
    live: 404,
  },
  "student.research-attachment.put": {
    method: "PUT",
    path: `/api/v1/student/research-attachments/${randomUUID()}`,
    body: () => ({
      expectedVersion: 1,
      title: "Izmišljena anketa",
      authors: ["Horvat, A."],
      year: 2026,
      versionLabel: null,
      description: null,
      license: null,
      includeInSubmission: true,
    }),
    live: 404,
  },
  "work.research-attachment.get": {
    method: "GET",
    path: `/api/v1/research-attachments/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.research-attachments.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/students/${randomUUID()}/research-attachments`,
    body: () => undefined,
    live: 404,
  },
  // PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work; a live session that is no party to the work gets 404.
  "student.work-drawings.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/drawings`,
    body: () => ({
      title: "Tlocrt",
      summary: null,
      fileName: "tlocrt.pdf",
      contentBase64: "JVBERi0xLjcK",
      previewBase64: null,
    }),
    live: 404,
  },
  "student.work-drawing-versions.post": {
    method: "POST",
    path: `/api/v1/student/drawings/${randomUUID()}/versions`,
    body: () => ({
      expectedVersion: 1,
      summary: "Izmjena.",
      fileName: "tlocrt.pdf",
      contentBase64: "JVBERi0xLjcK",
      previewBase64: null,
    }),
    live: 404,
  },
  "student.work-drawings.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/drawings`,
    body: () => undefined,
    live: 404,
  },
  "teacher.work-drawings.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/students/${randomUUID()}/drawings`,
    body: () => undefined,
    live: 404,
  },
  "work.work-drawing-preview.get": {
    method: "GET",
    path: `/api/v1/work-drawing-versions/${randomUUID()}/preview`,
    body: () => undefined,
    live: 404,
  },
  "work.work-drawing-file.get": {
    method: "GET",
    path: `/api/v1/work-drawing-versions/${randomUUID()}/file`,
    body: () => undefined,
    live: 404,
  },
  "work.replay-drawing-versions.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/replay-drawing-versions`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestones`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.patch": {
    method: "PATCH",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}`,
    body: () => ({ dueAt: "2026-12-02T12:00:00.000Z" }),
    live: 404,
  },
  "work.milestone-states.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-states`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.details.patch": {
    method: "PATCH",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/details`,
    body: () => ({ title: "Nacrt" }),
    live: 404,
  },
  "work.milestones.delete": {
    method: "DELETE",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.submit.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/submit`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.request-revision.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/request-revision`,
    body: () => ({ comment: "Dopuni uvod." }),
    live: 404,
  },
  "teacher.assignment-rubric.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-rubric.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric`,
    body: () => ({ expectedVersion: 0, criteria: [rubricCriterion()] }),
    live: 404,
  },
  "student.assignment-rubric.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/rubric`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-rubric-scale.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/scale`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-rubric-scale.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/rubric/scale`,
    body: () => undefined,
    live: 404,
  },
  // RUBRIKA-STATISTIKA-SRV: an unknown assignment is 404 for a live session.
  "teacher.assignment-rubric-stats.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/stats`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-rubric-changes.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/changes`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-rubric-changes.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/rubric/changes`,
    body: () => undefined,
    live: 404,
  },
  // OC-225, OC-226 and OC-309: the rubric in other languages and in plain language, the same.
  "teacher.assignment-rubric-variants.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/variants`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-rubric-language.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/language`,
    body: () => ({ language: "hr" }),
    live: 404,
  },
  "teacher.assignment-rubric-variant.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/variants`,
    body: () => ({
      language: "en",
      plain: false,
      rubricVersion: 1,
      expectedRevision: 0,
      criteria: [rubricCriterion()],
    }),
    live: 404,
  },
  "teacher.assignment-rubric-variant-confirmation.post": {
    method: "POST",
    path: `/api/v1/teacher/assignments/${randomUUID()}/rubric/variants/confirmation`,
    body: () => ({ language: "en", plain: false, revision: 1 }),
    live: 404,
  },
  "student.assignment-rubric-variants.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/rubric/variants`,
    body: () => undefined,
    live: 404,
  },
  // PODUDARNOST-POSTAVKE-SRV: the session before the relation and before the switch.
  "teacher.assignment-similarity.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/similarity-settings`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-similarity.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/similarity-settings`,
    body: () => ({
      own: false,
      categories: ["uncited"],
      minWords: 8,
      minSource: 0,
      without: null,
    }),
    live: 404,
  },
  "teacher.assignment-milestones.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/milestones`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-milestones.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/milestones`,
    body: () => ({ milestones: [{ title: "Izmišljena etapa", dueAt: "2026-12-05T12:00:00Z" }] }),
    live: 404,
  },
  "teacher.assignment-code-tests.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/code-tests`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-code-tests.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/code-tests`,
    body: () => ({ language: "javascript", tests: [] }),
    live: 404,
  },
  "student.assignment-code-tests.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/code-tests`,
    body: () => undefined,
    live: 404,
  },
  "teacher.questionnaires.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/questionnaires`,
    body: () => undefined,
    live: 404,
  },
  "teacher.questionnaires.post": {
    method: "POST",
    path: `/api/v1/teacher/courses/${randomUUID()}/questionnaires`,
    body: () => ({
      title: "Izmišljeni upitnik",
      questions: [{ kind: "text", text: "Primjedba?" }],
    }),
    live: 404,
  },
  "teacher.questionnaire.get": {
    method: "GET",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.questionnaire.patch": {
    method: "PATCH",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}`,
    body: () => ({
      title: "Izmišljeni upitnik",
      questions: [{ kind: "text", text: "Primjedba?" }],
    }),
    live: 404,
  },
  "teacher.questionnaire-state.post": {
    method: "POST",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/state`,
    body: () => ({ state: "open" }),
    live: 404,
  },
  "institution.milestone-template.get": {
    method: "GET",
    path: "/api/v1/institution/milestone-template",
    body: () => undefined,
    live: 403,
  },
  "institution.milestone-template.put": {
    method: "PUT",
    path: "/api/v1/institution/milestone-template",
    body: () => ({ expectedVersion: 0, requireFinalStageApproval: false, milestones: [] }),
    live: 403,
  },
  "institution.work-template.get": {
    method: "GET",
    path: "/api/v1/institution/work-templates/seminar_paper",
    body: () => undefined,
    live: 403,
  },
  "institution.work-template.put": {
    method: "PUT",
    path: "/api/v1/institution/work-templates/seminar_paper",
    body: () => ({ expectedVersion: 0, titlePage: [], sections: [], citationStyle: "fpzg" }),
    live: 403,
  },
  "institution.work-template-second.get": {
    method: "GET",
    path: "/api/v1/institution/work-templates/seminar_paper/v2",
    body: () => undefined,
    live: 403,
  },
  "institution.work-template-second.put": {
    method: "PUT",
    path: "/api/v1/institution/work-templates/seminar_paper/v2",
    body: () => ({ expectedVersion: 0, titlePage: [], sections: [], citationStyle: null }),
    live: 403,
  },
  // SRV-V17-TEMPLATE-ASSIGN: a live session that teaches no such assignment gets 404.
  "teacher.assignment-template.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/template`,
    body: () => ({ useInstitutionTemplate: true }),
    live: 404,
  },
  "student.assignment-template.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/template`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-template-second.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/template/v2`,
    body: () => undefined,
    live: 404,
  },
  // ED-POCETNI-PAPIR-SRV: a live session that is no student of the assignment gets 404.
  "student.assignment-title-page.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/title-page`,
    body: () => undefined,
    live: 404,
  },
  // ANON-OCJENJIVANJE-SRV: a live session that is no teacher of the assignment gets 404.
  "teacher.anonymous-grading.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/anonymous-grading`,
    body: () => undefined,
    live: 404,
  },
  "teacher.anonymous-grading-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/anonymous-grading-v2`,
    body: () => undefined,
    live: 404,
  },
  "teacher.anonymous-grading.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/anonymous-grading`,
    body: () => ({ enabled: true }),
    live: 404,
  },
  "teacher.anonymous-grading.reveal.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/anonymous-grading/reveal`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V17-FORMAT-RULES: a live session that is no student of the assignment's course gets 404.
  "student.assignment-format-rules.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/format-rules`,
    body: () => undefined,
    live: 404,
  },
  // ARH-E5: a live session that is no student of the assignment's course gets 404.
  "student.assignment-format-rules-second.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/format-rules/v2`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-format-rules-third.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/format-rules/v3`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-submission-citation-styles.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submissions/citation-styles`,
    body: () => undefined,
    live: 404,
  },
  // SRV-PRAVILA-FAKULTETA: the live actor is not the student of an unknown work (404).
  "student.work-rules.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/work-rules`,
    body: () => undefined,
    live: 404,
  },
  "student.work-rules.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/work-rules`,
    body: () => ({ mode: "free" }),
    live: 404,
  },
  "work.milestone-plan.get": {
    method: "GET",
    path: `/api/v1/works/${randomUUID()}/milestone-plan`,
    body: () => undefined,
    live: 404,
  },
  "work.milestone-plan.add.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/milestone-plan/milestones`,
    body: () => ({ title: "Nacrt", submits: "topic_text" }),
    live: 404,
  },
  "work.milestone-plan.apply-template.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/milestone-plan/apply-template`,
    body: () => undefined,
    live: 404,
  },
  "work.milestones.approve.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/milestones/${randomUUID()}/approve`,
    body: () => ({}),
    live: 404,
  },
  "work.return-for-revision.post": {
    method: "POST",
    path: `/api/v1/works/${randomUUID()}/return-for-revision`,
    body: () => ({ comment: "Doradi uvod." }),
    live: 404,
  },
  "student.source-proofs.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/proofs`,
    body: () => undefined,
    live: 404,
  },
  "student.source-proofs.post": {
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/proofs`,
    body: () => undefined,
    // A valid form, so the answer comes from the database and not from the input check.
    form: () => {
      const form = new FormData();
      form.append("page", "14");
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      form.append("image", new Blob([jpeg], { type: "image/jpeg" }), "isjecak.jpg");
      return form;
    },
    live: 404,
  },
  "student.source-proof-image.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/proofs/${WORK_SOURCE.id}/image`,
    body: () => undefined,
    live: 404,
  },
  "student.source-proof.delete": {
    method: "DELETE",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/proofs/${WORK_SOURCE.id}`,
    body: () => undefined,
    live: 404,
  },
  "student.text-check-config.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/text-check-config`,
    body: () => undefined,
    live: 404,
  },
  // ARH-E5: a live session that teaches no such work gets 404 on its citation style.
  "teacher.work-citation-style.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/citation-style",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-citation-style-second.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/citation-style/v2",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-submission-citation-styles.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/submissions/citation-styles",
    body: () => undefined,
    live: 404,
  },
  // SRV-2003: a live session that teaches no such work gets 404 on the read of the work.
  "teacher.work.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001",
    body: () => undefined,
    live: 404,
  },
  // F4-NAS-R20-SRV: a live session that teaches no such work gets 404 on the submitted revision.
  "teacher.work.submitted-version.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/submitted-versions/1",
    body: () => undefined,
    live: 404,
  },
  // R-94: a live session that may not read the work gets 404 for any file.
  "work.submitted-file.get": {
    method: "GET",
    path: `/api/v1/works/izmisljeni-rad-0001/submitted-files/${"a".repeat(64)}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-0910: a live session that has no such work gets 404 on the composition by origin.
  // SRV-1111: the thresholds of a faculty; not an administrator, so 403; the comparison of a work that is not the caller's, so 404.
  "institution.origin-thresholds.get": {
    method: "GET",
    path: "/api/v1/institution/origin-thresholds",
    body: () => undefined,
    live: 403,
  },
  "institution.origin-threshold.put": {
    method: "PUT",
    path: "/api/v1/institution/origin-thresholds/typed",
    body: () => ({ thresholdPercent: 90, strictness: "soft" }),
    live: 403,
  },
  "institution.origin-threshold.delete": {
    method: "DELETE",
    path: "/api/v1/institution/origin-thresholds/typed",
    body: () => undefined,
    live: 403,
  },
  // NF-ORIG-SEDMA-VRSTA: the second version of the thresholds; not an administrator, so 403.
  "institution.origin-thresholds-second.get": {
    method: "GET",
    path: "/api/v1/institution/origin-thresholds-v2",
    body: () => undefined,
    live: 403,
  },
  "institution.origin-threshold-second.put": {
    method: "PUT",
    path: "/api/v1/institution/origin-thresholds-v2/unknown_input",
    body: () => ({ thresholdPercent: 20, strictness: "hard" }),
    live: 403,
  },
  "institution.origin-threshold-second.delete": {
    method: "DELETE",
    path: "/api/v1/institution/origin-thresholds-v2/unknown_input",
    body: () => undefined,
    live: 403,
  },
  // SRV-1605: the guidance of a teacher on sources; a live session with no relation to the work or course gets 404 on every one.
  "teacher.source-guidance.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/source-guidance",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-guidance-records.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/source-guidance-records",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-guidance-entries.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/source-guidance-entries",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-recommendation.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/source-recommendations/00000000-0000-4000-8000-00000000c5a1",
    body: () => ({
      record: {
        id: "00000000-0000-4000-8000-00000000c5a1",
        type: "book",
        authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
        year: 2019,
        title: "Izmišljena knjiga",
        place: "Izmišljeni grad",
        publisher: "Izmišljena naklada",
      },
      requirement: "recommended",
    }),
    live: 404,
  },
  "teacher.source-recommendation.delete": {
    method: "DELETE",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/source-recommendations/00000000-0000-4000-8000-00000000c5a1",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-proof-request.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/sources/00000000-0000-4000-8000-00000000c5a1/proof-request",
    body: () => ({ instruction: "Priložite stranicu 14.", dueAt: "2099-01-01T10:00:00.000Z" }),
    live: 404,
  },
  "teacher.source-proof-request.delete": {
    method: "DELETE",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/sources/00000000-0000-4000-8000-00000000c5a1/proof-request",
    body: () => undefined,
    live: 404,
  },
  "teacher.literature-seen.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/literature-seen",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-proofs.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/sources/00000000-0000-4000-8000-00000000c5a1/proofs",
    body: () => undefined,
    live: 404,
  },
  "teacher.source-proof-image.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/sources/00000000-0000-4000-8000-00000000c5a1/proofs/00000000-0000-4000-8000-00000000d5a1/image",
    body: () => undefined,
    live: 404,
  },
  "teacher.course-literature.get": {
    method: "GET",
    path: "/api/v1/teacher/courses/00000000-0000-4000-8000-0000000000c1/required-literature",
    body: () => undefined,
    live: 404,
  },
  "teacher.course-literature.put": {
    method: "PUT",
    path: "/api/v1/teacher/courses/00000000-0000-4000-8000-0000000000c1/required-literature/00000000-0000-4000-8000-00000000c5a1",
    body: () => ({
      record: {
        id: "00000000-0000-4000-8000-00000000c5a1",
        type: "book",
        authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
        year: 2019,
        title: "Izmišljena knjiga",
        place: "Izmišljeni grad",
        publisher: "Izmišljena naklada",
      },
    }),
    live: 404,
  },
  "teacher.course-literature.delete": {
    method: "DELETE",
    path: "/api/v1/teacher/courses/00000000-0000-4000-8000-0000000000c1/required-literature/00000000-0000-4000-8000-00000000c5a1",
    body: () => undefined,
    live: 404,
  },
  "student.course-literature.get": {
    method: "GET",
    path: "/api/v1/student/courses/00000000-0000-4000-8000-0000000000c1/required-literature",
    body: () => undefined,
    live: 404,
  },
  "student.source-proof-requests.get": {
    method: "GET",
    path: "/api/v1/student/assignments/00000000-0000-4000-8000-0000000000a1/source-proof-requests",
    body: () => undefined,
    live: 404,
  },
  "work.origin-thresholds.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-thresholds",
    body: () => undefined,
    live: 404,
  },
  "work.origin-composition.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-composition",
    body: () => undefined,
    live: 404,
  },
  // NF-ORIG-SEDMA-VRSTA: the same for the seven kinds, the comparison of the seven and the writes of a change.
  "work.origin-composition-second.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-composition/v2",
    body: () => undefined,
    live: 404,
  },
  // ORIG-UPIS: the shares from the recorded ranges.
  "work.origin-shares.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-shares",
    body: () => undefined,
    live: 404,
  },
  "work.origin-thresholds-second.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-thresholds/v2",
    body: () => undefined,
    live: 404,
  },
  "work.origin-changes.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-changes",
    body: () => ({ kind: "unknown_input", characters: 12 }),
    live: 404,
  },
  "work.origin-change-explanation.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-changes/explanation",
    body: () => ({ changeId: "5c2a9e14-7b3d-4f61-9a08-2d4e6b8c0f13" }),
    live: 404,
  },
  // SRV-KARTA-RASPON: the same for the ranges of origin of a revision.
  "work.origin-segments.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-segments",
    body: () => undefined,
    live: 404,
  },
  // SRV-KARTA-RASPON-RUTA: the same on the owner's write of the ranges.
  "work.origin-segments.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/origin-segments",
    body: () => ({
      revision: 1,
      segments: [
        { blockId: "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51", start: 0, end: 9, kind: "typed" },
      ],
    }),
    live: 404,
  },
  // SRV-1230: a live session that has no such work gets 404 on the match with the assistant.
  "work.assistant-match.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/assistant-match",
    body: () => undefined,
    live: 404,
  },
  "work.assistant-match.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/assistant-match",
    body: () => ({ segmentRef: "blok-1", text: "izmišljeni tekst odlomka" }),
    live: 404,
  },
  // IZVJ-UKLONI-IZVOR-SRV: the same on a teacher's exclusions of items of the report.
  "work.report-exclusions.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/report-exclusions",
    body: () => undefined,
    live: 404,
  },
  "work.report-exclusions.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/report-exclusions",
    body: () => ({
      target: {
        kind: "assistant_match",
        segmentRef: "blok-1",
        messageId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41",
      },
      reason: "quotation",
      text: "Citirani dio.",
    }),
    live: 404,
  },
  // LTI13-SRV: the signed-in routes of the LTI 1.3 tool; no launch of this session, so 404.
  "lti.launch-claim.post": {
    method: "POST",
    path: "/api/v1/lti/launch/claim",
    body: () => undefined,
    live: 404,
  },
  "lti.resource-link.post": {
    method: "POST",
    path: `/api/v1/lti/launches/${randomUUID()}/resource-link`,
    body: () => ({ assignmentId: randomUUID() }),
    live: 404,
  },
  "lti.deep-link.post": {
    method: "POST",
    path: `/api/v1/lti/launches/${randomUUID()}/deep-link`,
    body: () => ({ assignmentId: randomUUID() }),
    live: 404,
  },
  "lti.scores.post": {
    method: "POST",
    path: `/api/v1/lti/assignments/${randomUUID()}/scores`,
    body: () => ({ studentId: randomUUID(), scoreGiven: 8, scoreMaximum: 10, confirmed: true }),
    live: 404,
  },
  "lti.members.get": {
    method: "GET",
    path: `/api/v1/lti/assignments/${randomUUID()}/members`,
    body: () => undefined,
    live: 404,
  },
  "work.report-exclusion-restore.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/report-exclusions/7b6a5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c51/restore",
    body: () => ({ text: "Vraćam u izvještaj." }),
    live: 404,
  },
  // PODUDARNOST-IZUZIMANJE-SRV: the check is off here, so a live session is told so and nothing is written.
  "work.similarity-exclusions.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/similarity/exclusions",
    body: () => ({
      sourceId: "1f43cecceb48b245",
      reason: "assignment_template",
      text: "Predložak zadatka.",
    }),
    live: 503,
  },
  "work.similarity-exclusion-restore.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/similarity/exclusions/7b6a5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c51/restore",
    body: () => ({ text: "Vraćam u izvještaj." }),
    live: 503,
  },
  // PODUDARNOST-SRV: the same on the similarity check, before the switch says it is off.
  "work.similarity.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/similarity",
    body: () => undefined,
    live: 200,
  },
  "work.similarity.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/similarity",
    body: () => undefined,
    live: 503,
  },
  "work.similarity-source.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/similarity/sources/1f43cecceb48b245",
    body: () => undefined,
    live: 404,
  },
  // PIL-P1-PODUDARANJE-OBJASNJENJE-SRV: the same on the student's explanation of a finding.
  "work.assistant-match-explanation.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/assistant-match/explanation",
    body: () => ({
      segmentRef: "blok-1",
      messageId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41",
      text: "Izmišljeno objašnjenje.",
    }),
    live: 404,
  },
  // SRV-1809: a live session that does not own the work gets 404 on the AI transfer.
  "work.ai-transfer.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/ai-transfers",
    body: () => ({
      responseId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41",
      text: "Izmišljeni odlomak.",
    }),
    live: 404,
  },
  "work.ai-transfers.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/ai-transfers",
    body: () => undefined,
    live: 404,
  },
  // PIL-P1-RITAM-SRV: a live session that has no such work or assignment gets 404 on each rhythm route.
  "work.input-rhythm.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/input-rhythm",
    body: () => ({ gapsMs: [120, 80] }),
    live: 404,
  },
  "work.input-rhythm.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/input-rhythm",
    body: () => undefined,
    live: 404,
  },
  "work.input-rhythm.delete": {
    method: "DELETE",
    path: "/api/v1/works/izmisljeni-rad-0001/input-rhythm",
    body: () => undefined,
    live: 404,
  },
  "work.input-rhythm-setting.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/input-rhythm/setting",
    body: () => undefined,
    live: 404,
  },
  "teacher.input-rhythm.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/input-rhythm`,
    body: () => undefined,
    live: 404,
  },
  "teacher.input-rhythm.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/input-rhythm`,
    body: () => ({ enabled: false }),
    live: 404,
  },
  // PIL-P1-RITAM-PREDMET-SRV: no such assignment or course for the live session: 404.
  "teacher.input-rhythm.delete": {
    method: "DELETE",
    path: `/api/v1/teacher/assignments/${randomUUID()}/input-rhythm`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-input-rhythm.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/input-rhythm`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-input-rhythm.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/input-rhythm`,
    body: () => ({ enabled: false }),
    live: 404,
  },
  // EF-217: the same, and a student of no such assignment.
  "teacher.course-analytics.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/analytics`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-analytics.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/analytics`,
    body: () => ({ kind: "review_flags", enabled: false }),
    live: 404,
  },
  "student.assignment-analytics.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/analytics`,
    body: () => undefined,
    live: 404,
  },
  // R-122: a live session that teaches no such course gets 404 and changes nothing.
  "teacher.course-origin-threshold-kinds.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/origin-threshold-kinds`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-origin-threshold-kinds.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/origin-threshold-kinds`,
    body: () => ({ kinds: [] }),
    live: 404,
  },
  // PIL-K-IZJAVA-SRV: a live session that teaches no such assignment gets 404 and changes nothing.
  "teacher.declaration-required.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/declaration-required`,
    body: () => undefined,
    live: 404,
  },
  "teacher.declaration-required.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/declaration-required`,
    body: () => ({ required: true }),
    live: 404,
  },
  // SRV-ED-PROFIL-ALATI: a live session without a relation to such an assignment gets 404 and changes nothing.
  "teacher.assignment-profile-tools.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/profile-tools`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-profile-tools.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/profile-tools`,
    body: () => ({ tools: ["formula"] }),
    live: 404,
  },
  "student.assignment-profile-tools.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/profile-tools`,
    body: () => undefined,
    live: 404,
  },
  // KOL-SRV-MODEL: a live session that is no student of such a course gets 404.
  "student.course.get": {
    method: "GET",
    path: `/api/v1/student/courses/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // KOL-SRV-PRAVILA: a live session that is no teacher of such a course gets 404 (course unknown).
  "teacher.course-passing-rules.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/passing-rules`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-passing-rules.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/passing-rules`,
    body: () => ({
      elements: [],
      passThreshold: null,
      passThresholdUnit: null,
      signatureCondition: null,
      examCondition: null,
      partialValidity: null,
      gradeScale: [],
    }),
    live: 404,
  },
  // KOL-SILABUS-SRV: a live session that is no member or teacher of such a course gets 404.
  "student.course-syllabus.get": {
    method: "GET",
    path: `/api/v1/student/courses/${randomUUID()}/syllabus`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-syllabus.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/syllabus`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-syllabus.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/syllabus`,
    body: () => ({ summary: null, outcomes: [], units: [], gradingNote: null }),
    live: 404,
  },
  // NF-KOL-TJEDNI-SRV: a live session that is no teacher or student of such a course gets 404.
  "teacher.course-weekly-plan.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/weekly-plan`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-week.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/weekly-plan/weeks/1`,
    body: () => ({
      title: "Uvod u ekologiju grada",
      startsOn: "2026-10-05",
      note: null,
      assignmentIds: [],
    }),
    live: 404,
  },
  "teacher.course-week-materials.post": {
    method: "POST",
    path: `/api/v1/teacher/courses/${randomUUID()}/weekly-plan/weeks/1/materials`,
    body: () => ({
      kind: "literature",
      title: "Izmišljeni članak o kompostiranju",
      fileName: null,
      fileBase64: null,
      url: "https://izmisljeno.example.invalid/clanak",
    }),
    live: 404,
  },
  "teacher.course-week-materials.delete": {
    method: "DELETE",
    path: `/api/v1/teacher/courses/${randomUUID()}/weekly-plan/materials/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // NF-N-OBJAVA-SRV: a live session that is no teacher or student of such a course gets 404 and
  // posts nothing.
  // PORUKE-SRV: a live session lists its (no) conversations and notices; a conversation it is not a
  // member of, and an account that is none, are 404 and nothing is written.
  "messages.conversations.get": {
    method: "GET",
    path: "/api/v1/conversations",
    body: () => undefined,
    live: 200,
  },
  "messages.conversations.post": {
    method: "POST",
    path: "/api/v1/conversations",
    body: () => ({ participantIds: [randomUUID()], body: "Izmišljena poruka." }),
    live: 404,
  },
  "messages.conversation-messages.get": {
    method: "GET",
    path: `/api/v1/conversations/${randomUUID()}/messages`,
    body: () => undefined,
    live: 404,
  },
  "messages.conversation-messages.post": {
    method: "POST",
    path: `/api/v1/conversations/${randomUUID()}/messages`,
    body: () => ({ body: "Izmišljena poruka." }),
    live: 404,
  },
  "messages.read.post": {
    method: "POST",
    path: `/api/v1/conversations/${randomUUID()}/read`,
    body: () => undefined,
    live: 404,
  },
  // POST-SRV-PORUKE-UTISAJ: a live session muting or archiving a conversation it is not in gets 404.
  "messages.mute.post": {
    method: "POST",
    path: `/api/v1/conversations/${randomUUID()}/mute`,
    body: () => ({ duration: "week" }),
    live: 404,
  },
  "messages.archive.post": {
    method: "POST",
    path: `/api/v1/conversations/${randomUUID()}/archive`,
    body: () => ({ archived: true }),
    live: 404,
  },
  "notifications.conversation-messages.list.get": {
    method: "GET",
    path: "/api/v1/notifications/conversation-messages",
    body: () => undefined,
    live: 200,
  },
  "teacher.course-announcements.post": {
    method: "POST",
    path: `/api/v1/teacher/courses/${randomUUID()}/announcements`,
    body: () => ({ title: "Promjena termina", body: "Izmišljena obavijest o novom terminu." }),
    live: 404,
  },
  "teacher.course-announcements.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/announcements`,
    body: () => undefined,
    live: 404,
  },
  "student.course-announcements.get": {
    method: "GET",
    path: `/api/v1/student/courses/${randomUUID()}/announcements`,
    body: () => undefined,
    live: 404,
  },
  "student.course-weekly-plan.get": {
    method: "GET",
    path: `/api/v1/student/courses/${randomUUID()}/weekly-plan`,
    body: () => undefined,
    live: 404,
  },
  "course.weekly-plan-material.get": {
    method: "GET",
    path: `/api/v1/courses/${randomUUID()}/weekly-plan/materials/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-IZJAVA-PITANJE: a live session that teaches no such assignment gets 404 and changes nothing.
  "teacher.declaration-question.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/declaration-question`,
    body: () => undefined,
    live: 404,
  },
  "teacher.declaration-question.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/declaration-question`,
    body: () => ({ question: "Izmišljeno pitanje?" }),
    live: 404,
  },
  // SRV-NF4-KASNA-POLJE: a live session with no relation to such an assignment gets 404.
  "institution.assignment-late-submission.put": {
    method: "PUT",
    path: `/api/v1/institution/assignments/${randomUUID()}/late-submission`,
    body: () => ({ lateSubmissionAllowed: false }),
    live: 404,
  },
  "student.assignment-late-submission.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/late-submission`,
    body: () => undefined,
    live: 404,
  },
  // F4-NAS-R01-SRV: the same for the teacher's read.
  "teacher.assignment-late-submission.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/late-submission`,
    body: () => undefined,
    live: 404,
  },
  // ED-NOV-16-SRV: the types of sources an assignment allows, the same.
  "teacher.assignment-source-rule.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/source-rule`,
    body: () => ({ allowedTypes: ["book"], note: "Izmišljena napomena." }),
    live: 404,
  },
  "teacher.assignment-source-rule.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/source-rule`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-source-rule.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/source-rule`,
    body: () => undefined,
    live: 404,
  },
  // 5-M21-SRV: the rule about a late submission, the same.
  "teacher.assignment-late-rule.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/late-rule`,
    body: () => ({ lateSubmissionAllowed: true, consequence: "Izmišljena posljedica." }),
    live: 404,
  },
  "teacher.assignment-late-rule.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/late-rule`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-late-rule.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/late-rule`,
    body: () => undefined,
    live: 404,
  },
  // TEH-54: what a submission was made of, the same.
  "teacher.submission-contents.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-contents`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-contents.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission-contents`,
    body: () => undefined,
    live: 404,
  },
  // EF-14: the reflection on a submission, the same.
  "teacher.submission-reflections.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-reflections`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-reflections.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission-reflections`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-reflection.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${randomUUID()}/submission-reflections`,
    body: () => ({ submissionId: randomUUID(), text: "Preradio sam uvod.", threadIds: [] }),
    live: 404,
  },
  "teacher.late-submissions.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/late-submissions`,
    body: () => undefined,
    live: 404,
  },
  "student.late-submissions.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/late-submissions`,
    body: () => undefined,
    live: 404,
  },
  // F4-PM2-R01: a live session without a submission of its own reads 404.
  "student.assignment-submission-reconstruction.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission-reconstruction`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ASIST-PREKIDAC: a live session with no relation to such a course or assignment gets 404.
  "teacher.course-assistant.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/assistant`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-assistant.put": {
    method: "PUT",
    path: `/api/v1/teacher/courses/${randomUUID()}/assistant`,
    body: () => ({ enabled: false }),
    live: 404,
  },
  "student.assignment-assistant.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/assistant`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-assistant-requests.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/assistant/requests`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V18-UPITNIK-ISPUNJAVANJE: a live session with no such questionnaire gets 404.
  "student.questionnaires.get": {
    method: "GET",
    path: "/api/v1/student/questionnaires",
    body: () => undefined,
    live: 200,
  },
  "student.questionnaire.get": {
    method: "GET",
    path: `/api/v1/student/questionnaires/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "student.questionnaire-responses.post": {
    method: "POST",
    path: `/api/v1/student/questionnaires/${randomUUID()}/responses`,
    body: () => ({ answers: [{ questionId: randomUUID(), value: "a" }] }),
    live: 404,
  },
  "teacher.questionnaire-manual-responses.post": {
    method: "POST",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/responses/manual`,
    body: () => ({ answers: [{ questionId: randomUUID(), value: "a" }] }),
    live: 404,
  },
  // SRV-V18-UPITNIK-IZVOZ: a live session with no such questionnaire gets 404.
  "teacher.questionnaire-export.get": {
    method: "GET",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/export`,
    body: () => undefined,
    live: 404,
  },
  // STE-UPI-1-SRV: a live session with no such questionnaire gets 404, and an empty list.
  "teacher.questionnaire-results.post": {
    method: "POST",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/results`,
    body: () => undefined,
    live: 404,
  },
  "teacher.questionnaire-results.delete": {
    method: "DELETE",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/results`,
    body: () => undefined,
    live: 404,
  },
  "teacher.questionnaire-results.get": {
    method: "GET",
    path: `/api/v1/teacher/questionnaires/${randomUUID()}/results`,
    body: () => undefined,
    live: 404,
  },
  "student.questionnaire-results.list.get": {
    method: "GET",
    path: "/api/v1/student/questionnaire-results",
    body: () => undefined,
    live: 200,
  },
  "student.questionnaire-results.get": {
    method: "GET",
    path: `/api/v1/student/questionnaires/${randomUUID()}/results`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V18-KODIRANJE-GRADIVO: the student's own material; an id that is not theirs is 404.
  "student.qual-materials.get": {
    method: "GET",
    path: "/api/v1/student/qual/materials",
    body: () => undefined,
    live: 200,
  },
  "student.qual-materials.post": {
    method: "POST",
    path: "/api/v1/student/qual/materials",
    body: () => ({ title: "Izmišljeni intervju", kind: "interview", text: "Izmišljeni tekst." }),
    live: 201,
  },
  "student.qual-material.get": {
    method: "GET",
    path: `/api/v1/student/qual/materials/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "student.qual-material.delete": {
    method: "DELETE",
    path: `/api/v1/student/qual/materials/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-V18-KODIRANJE-OZNAKE: the passages and the export are the student's own; an id that is not theirs is 404.
  "student.qual-segments.get": {
    method: "GET",
    path: `/api/v1/student/qual/materials/${randomUUID()}/segments`,
    body: () => undefined,
    live: 404,
  },
  "student.qual-segments.post": {
    method: "POST",
    path: `/api/v1/student/qual/materials/${randomUUID()}/segments`,
    body: () => ({
      codeId: randomUUID(),
      anchor: { paragraph: 0, start: 0, end: 10, quote: "Izmišljena" },
    }),
    live: 404,
  },
  "student.qual-segment.delete": {
    method: "DELETE",
    path: `/api/v1/student/qual/segments/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "student.qual-export.get": {
    method: "GET",
    path: "/api/v1/student/qual/export",
    body: () => undefined,
    live: 200,
  },
  // SRV-1107: a live session that teaches no such work gets 404 on each criteria route.
  "course.aggregate.get": {
    method: "GET",
    path: `/api/v1/courses/${COURSE}/aggregate`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1906: every account is an operator in this file (step 8 below), so a
  // live session reads the numbers and the old cookie reaches the database.
  "ops.pilot-metrics.get": {
    method: "GET",
    path: "/api/v1/ops/pilot-metrics",
    body: () => undefined,
    live: 200,
  },
  // NF-O-POTROSNJA-SRV: step 8 lets every account through here, but the
  // database itself checks the session and then the operator, and the actor
  // is not one, so a live session is 403 and the old cookie still 401.
  "ops.institution-usage.get": {
    method: "GET",
    path: "/api/v1/ops/institutions/nema-je/usage",
    body: () => undefined,
    live: 403,
  },
  // SRV-OP-SESIJE-UZIVO: step 8 lets every account through here, but the
  // database itself checks the operator (identity.platform_operator) and the
  // actor is not on it, so a live session is 403 and the old cookie still 401;
  // the institution's door is the database's, and the actor is no administrator.
  // NF-O-VERZIJA-SRV: step 8 lets every account through here; the handler
  // asks only for a live session, so it is 200 and the old cookie 401.
  "ops.status.get": {
    method: "GET",
    path: "/api/v1/ops/status",
    body: () => undefined,
    live: 200,
  },
  // NF-O-KOPIJE-SRV: the same door as ops.status.get, and this server names no
  // backup journal, so a live session is 404 and the old cookie still 401.
  "ops.backups.get": {
    method: "GET",
    path: "/api/v1/ops/backups",
    body: () => undefined,
    live: 404,
  },
  // ARH-S7c: this server names no Aplication_server address, so a live
  // session is 404 and the old cookie still 401.
  "ops.aps-sign-in.get": {
    method: "GET",
    path: `/api/v1/ops/aps-prijava?state=${"s".repeat(43)}`,
    body: () => undefined,
    live: 404,
  },
  // OPR-CER-1-SRV: the same door; the lookups are stubbed to "no answer".
  "ops.certificates.get": {
    method: "GET",
    path: "/api/v1/ops/certificates",
    body: () => undefined,
    live: 200,
  },
  "ops.sessions-live.get": {
    method: "GET",
    path: "/api/v1/ops/sessions/live",
    body: () => undefined,
    live: 403,
  },
  "institution.sessions-live.get": {
    method: "GET",
    path: "/api/v1/institution/sessions/live",
    body: () => undefined,
    live: 403,
  },
  // POST-SRV-MOJE-SESIJE: the own sessions. The live session lists itself; a
  // close of an id that names none of its sessions is 404; "close the others"
  // finds none to close (each test's account signs in anew).
  "profile.sessions.get": {
    method: "GET",
    path: "/api/v1/profile/sessions",
    body: () => undefined,
    live: 200,
  },
  "profile.session-close.post": {
    method: "POST",
    path: "/api/v1/profile/sessions/00000000-0000-4000-8000-00000000dead/close",
    body: () => undefined,
    live: 404,
  },
  "profile.sessions-close-others.post": {
    method: "POST",
    path: "/api/v1/profile/sessions/close-others",
    body: () => undefined,
    live: 200,
  },
  // PIL-KORISTENJE-SRV: the database checks the administrator and the actor is
  // none, so a live session is 403 and the old cookie still 401.
  "institution.usage-metrics.get": {
    method: "GET",
    path: "/api/v1/institution/usage-metrics",
    body: () => undefined,
    live: 403,
  },
  // APP-ADMIN-PRIJAVA: the database checks identity.app_admin and the actor is
  // on no such row, so a live session is 403 and the old cookie still 401.
  "app-admin.me.get": {
    method: "GET",
    path: "/api/v1/app-admin",
    body: () => undefined,
    live: 403,
  },
  // POST-SRV-PREDLOSCI-KOMENTARA: the live actor has no confirmed teacher role,
  // so the list and an add are 403, a change and a removal of an unknown
  // snippet 404; the old cookie is still 401.
  "teacher.feedback-snippets.get": {
    method: "GET",
    path: "/api/v1/teacher/feedback-snippets",
    body: () => undefined,
    live: 403,
  },
  "teacher.feedback-snippets.post": {
    method: "POST",
    path: "/api/v1/teacher/feedback-snippets",
    body: () => ({ text: "Izmišljeni predložak." }),
    live: 403,
  },
  "teacher.feedback-snippets.put": {
    method: "PUT",
    path: `/api/v1/teacher/feedback-snippets/${randomUUID()}`,
    body: () => ({ text: "Izmišljeni predložak." }),
    live: 404,
  },
  "teacher.feedback-snippets.delete": {
    method: "DELETE",
    path: `/api/v1/teacher/feedback-snippets/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-LEKTA-ZAHTJEV-USTANOVE: a live session sends a request (204); the live
  // actor is no application administrator, so the list is 403. The old
  // cookie is still 401.
  "lekta.faculty-requests.post": {
    method: "POST",
    path: "/api/v1/lekta/faculty-requests",
    body: () => ({ facultyName: "Izmišljeni fakultet" }),
    live: 204,
  },
  "app-admin.lekta-faculty-requests.get": {
    method: "GET",
    path: "/api/v1/app-admin/lekta-faculty-requests",
    body: () => undefined,
    live: 403,
  },
  // LM-POPRAVI-SRV: only the application administrator lists and changes; any account reads its own.
  "app-admin.lekta-editor-repair.get": {
    method: "GET",
    path: "/api/v1/app-admin/lekta-editor-repair",
    body: () => undefined,
    live: 403,
  },
  "app-admin.lekta-editor-repair.put": {
    method: "PUT",
    path: "/api/v1/app-admin/lekta-editor-repair/fak-a",
    body: () => ({ enabled: true }),
    live: 403,
  },
  "lekta.editor-repair.get": {
    method: "GET",
    path: "/api/v1/lekta/editor-repair",
    body: () => undefined,
    live: 200,
  },
  // SRV-MENTOR-OPTEREC: the database checks the administrator and the actor is
  // none, so a live session is 403 and the old cookie still 401.
  "institution.mentor-workload.get": {
    method: "GET",
    path: "/api/v1/institution/mentor-workload",
    body: () => undefined,
    live: 403,
  },
  // SRV-IZVJESCA-USTANOVE-CSV: the database checks the administrator and the
  // actor is none, so a live session is 403 and the old cookie still 401.
  "institution.reports-export.get": {
    method: "GET",
    path: "/api/v1/institution/reports/export?report=totals&format=csv",
    body: () => undefined,
    live: 403,
  },
  // SRV-STANJE-APP: step 8 lets every account through here, but the database
  // itself checks the operator (identity.platform_operator) and the actor is
  // not on it, so a live session is 403 and the old cookie still 401.
  "ops.app-state.get": {
    method: "GET",
    path: "/api/v1/ops/app-state",
    body: () => undefined,
    live: 403,
  },
  "ops.app-state.put": {
    method: "PUT",
    path: "/api/v1/ops/app-state",
    body: () => ({ state: "stopped", reason: "Provjera odjave." }),
    live: 403,
  },
  // DAN-843-2: the log is an empty stub (MOUNTED below); the route asks the
  // main database whether the session is live, so the old cookie is its 401.
  "ops.events.get": {
    method: "GET",
    path: "/api/v1/ops/events?from=2026-11-18T00:00:00Z&to=2026-11-18T12:00:00Z",
    body: () => undefined,
    live: 200,
  },
  // KONZ-CITANJE-SRV: the scope is decided by the main database, which also
  // knows the session, so the old cookie is each route's 401. The live
  // actor is no operator and no administrator (403), the course is random
  // (404), and the own view reads the empty logs stub (200).
  "ops.action-log.get": {
    method: "GET",
    path: "/api/v1/ops/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
    body: () => undefined,
    live: 403,
  },
  "institution.action-log.get": {
    method: "GET",
    path: "/api/v1/institution/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
    body: () => undefined,
    live: 403,
  },
  "teacher.course-action-log.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z`,
    body: () => undefined,
    live: 404,
  },
  "student.action-log.get": {
    method: "GET",
    path: "/api/v1/student/action-log?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z",
    body: () => undefined,
    live: 200,
  },
  // PRAVO-ZAPISNIK-IZVADAK: the administrator's extract; the live actor is no
  // administrator (403).
  "institution.action-log-export.get": {
    method: "GET",
    path: "/api/v1/institution/action-log/export?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z&format=csv",
    body: () => undefined,
    live: 403,
  },
  // SRV-V15-HTTP: the stateless analysis, mounted switched on in this file; the
  // session is read and nothing else of the database, so the old cookie is 401.
  "analysis.catalogue.get": {
    method: "GET",
    path: "/api/v1/analysis/catalogue",
    body: () => undefined,
    live: 200,
  },
  "analysis.runs.post": {
    path: "/api/v1/analysis/runs",
    body: () => ({
      analysisId: "descriptive",
      analysisVersion: "1.0.0",
      variables: ["x"],
      columns: [{ name: "x", kind: "numeric" }],
      rows: [[1], [2], [3]],
    }),
    live: 200,
  },
  "teacher.working-criteria.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/working-criteria",
    body: () => undefined,
    live: 404,
  },
  "teacher.working-criterion.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/working-criteria/sources",
    body: () => ({ assessment: 1, note: null }),
    live: 404,
  },
  "teacher.working-criterion-for-submission.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/working-criteria/sources/submission",
    body: () => ({
      expectedSubmissionId: "00000000-0000-4000-8000-00000000c101",
      assessment: 1,
      note: null,
    }),
    live: 404,
  },
  "work.studio-assessments.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/studio-assessments",
    body: () => undefined,
    live: 404,
  },
  "work.studio-assessments.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/studio-assessments",
    body: () => ({ op: "open", kind: "rubric", nodeId: "odlomak-1", topic: "Jasnoća argumenta" }),
    live: 404,
  },
  "work.studio-exchange.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/studio-exchange/portfolio",
    body: () => undefined,
    live: 404,
  },
  "work.studio-exchange.post": {
    method: "POST",
    path: "/api/v1/works/izmisljeni-rad-0001/studio-exchange/portfolio",
    body: () => ({
      lane: "portfolio",
      op: "create",
      period: "Pokus",
      skill: "method",
      text: "Osvrt.",
    }),
    live: 404,
  },
  "teacher.studio.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/studio",
    body: () => undefined,
    live: 404,
  },
  "teacher.studio.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/studio",
    body: () => ({ revision: 0, state: "{}", scope: "a".repeat(64) }),
    live: 404,
  },
  // STUDIO-UGR-S7: the live student has no such work, so both answer 404.
  "student.studio.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/studio",
    body: () => undefined,
    live: 404,
  },
  "student.studio.put": {
    method: "PUT",
    path: "/api/v1/works/izmisljeni-rad-0001/studio",
    body: () => ({ revision: 0, state: "{}", scope: "a".repeat(64) }),
    live: 404,
  },
  "teacher.private-notes.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/private-notes",
    body: () => undefined,
    live: 404,
  },
  "teacher.private-notes.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/private-notes",
    body: () => ({
      paragraphId: "3f2b77f9-75eb-4a08-82e7-9dead1f54043",
      text: "Bilješka uz odlomak.",
    }),
    live: 404,
  },
  "teacher.reading-progress.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/reading-progress",
    body: () => undefined,
    live: 404,
  },
  "teacher.reading-progress.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/reading-progress",
    body: () => ({ chapters: ["3f6b2c1e-8a4d-4e2f-9b7c-0d1e2f3a4b5c"] }),
    live: 404,
  },
  "teacher.work.submission-version.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/submission-versions/2",
    body: () => undefined,
    live: 404,
  },
  "teacher.version-reading-progress.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/submission-versions/2/reading-progress",
    body: () => undefined,
    live: 404,
  },
  "teacher.version-reading-progress.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/submission-versions/2/reading-progress",
    body: () => ({ chapters: ["3f6b2c1e-8a4d-4e2f-9b7c-0d1e2f3a4b5c"] }),
    live: 404,
  },
  "teacher.consultation-record-confirmation.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/consultation-records/6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11/confirmation",
    body: () => undefined,
    live: 404,
  },
  "teacher.consultation-record-confirmations.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/consultation-record-confirmations",
    body: () => undefined,
    live: 404,
  },
  "teacher.consultation-minutes-export.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/consultation-records/6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11/minutes",
    body: () => undefined,
    live: 404,
  },
  "teacher.text-notes.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/revisions/1/text-notes",
    body: () => undefined,
    live: 404,
  },
  "teacher.text-notes.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/revisions/1/text-notes",
    body: () => ({
      kind: "must",
      state: "draft",
      anchor: {
        nodeId: "3f2b77f9-75eb-4a08-82e7-9dead1f54043",
        quote: "Izmišljeni izvor",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 16,
      },
      text: "Izmišljena bilješka.",
    }),
    live: 404,
  },
  "teacher.text-note.patch": {
    method: "PATCH",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/text-notes/7e470000-0000-4000-8000-000000000001",
    body: () => ({ rev: 1, state: "confirmed" }),
    live: 404,
  },
  "teacher.text-note.delete": {
    method: "DELETE",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/text-notes/7e470000-0000-4000-8000-000000000001",
    body: () => undefined,
    live: 404,
  },
  "student.text-notes.get": {
    method: "GET",
    path: "/api/v1/student/works/izmisljeni-rad-0001/revisions/1/text-notes",
    body: () => undefined,
    live: 404,
  },
  "work.imports.studio.get": {
    method: "GET",
    path: `/api/v1/works/izmisljeni-rad-0001/imports/studio/blocks/blk_${"0".repeat(32)}`,
    body: () => undefined,
    live: 404,
  },
  "work.imports.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/imports",
    body: () => undefined,
    live: 404,
  },
  "student.working-criteria.get": {
    method: "GET",
    path: "/api/v1/student/works/izmisljeni-rad-0001/working-criteria",
    body: () => undefined,
    live: 404,
  },
  // SRV-PREDANO-4: the mentor's closing review; the invented work is nobody's, so 404 while live.
  "teacher.work-conclusion.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-conclusion.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion",
    body: () => ({ text: "Izmišljeni osvrt." }),
    live: 404,
  },
  "teacher.work-conclusion-for-submission.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/submission",
    body: () => ({
      expectedSubmissionId: "00000000-0000-4000-8000-00000000c101",
      text: "Izmišljeni osvrt.",
    }),
    live: 404,
  },
  "teacher.work-conclusion-publish.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/publish",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-conclusion-publish-for-submission.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/publish/submission",
    body: () => ({ expectedSubmissionId: "00000000-0000-4000-8000-00000000c101" }),
    live: 404,
  },
  "student.work-conclusion.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/conclusion",
    body: () => undefined,
    live: 404,
  },
  // SRV-PREDANO-6: the locked draft, the package and the exports; nobody's work, so 404 while live.
  "teacher.work-conclusion-draft.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/draft",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-conclusion-draft.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/draft",
    body: () => ({ text: "Izmišljeni osvrt.", rev: null }),
    live: 404,
  },
  "teacher.work-conclusion-packages.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/packages",
    body: () => ({ rev: 1 }),
    live: 404,
  },
  "teacher.work-conclusion-export.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/conclusion/export",
    body: () => undefined,
    live: 404,
  },
  "student.work-conclusion-export.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/conclusion/export",
    body: () => undefined,
    live: 404,
  },
  "work.revision-due.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/revision-due",
    body: () => undefined,
    live: 404,
  },
  "work.retention.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/retention",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-rubric.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-rubric-mark.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources",
    body: () => ({ level: 1, note: null }),
    live: 404,
  },
  "teacher.work-rubric-mark-for-submission.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/submission",
    body: () => ({
      level: 1,
      note: null,
      expectedSubmissionId: "00000000-0000-4000-8000-00000000c101",
    }),
    live: 404,
  },
  "teacher.work-rubric-mark-for-draft.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/draft",
    body: () => ({ level: 1, note: null }),
    live: 404,
  },
  "teacher.change-criteria.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/change-criteria?fromRevision=1&toRevision=2",
    body: () => undefined,
    live: 404,
  },
  "teacher.change-criterion.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/change-criteria",
    body: () => ({ fromRevision: 1, toRevision: 2, blockId: "blok-1", criterionId: "sources" }),
    live: 404,
  },
  "teacher.work-rubric-aids.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric-aids",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-rubric-passages.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/passages",
    body: () => ({ passages: ["blok-1"] }),
    live: 404,
  },
  "teacher.work-rubric-passages-for-submission.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/passages/submission",
    body: () => ({
      expectedSubmissionId: "00000000-0000-4000-8000-00000000c101",
      passages: ["blok-1"],
    }),
    live: 404,
  },
  "teacher.work-rubric-passages-for-version.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/passages/submission/version",
    body: () => ({
      expectedRubricVersion: 0,
      expectedSubmissionId: "00000000-0000-4000-8000-00000000c101",
      passages: ["blok-1"],
    }),
    live: 404,
  },
  "teacher.work-rubric-examples.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/examples",
    body: () => ({ examples: [] }),
    live: 404,
  },
  "teacher.work-rubric-examples-for-submission.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric/sources/examples/submission",
    body: () => ({ expectedSubmissionId: "00000000-0000-4000-8000-00000000c101", examples: [] }),
    live: 404,
  },
  "teacher.exercise-rubric-publication.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric-publication",
    body: () => ({
      rubricVersion: 0,
      selectedLevels: [],
      feedback: "Izmišljena povratna informacija.",
    }),
    live: 404,
  },
  "teacher.exercise-rubric-definition.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/rubric-publication/definition",
    body: () => undefined,
    live: 404,
  },
  "student.exercise-rubric-publication.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/rubric-publication",
    body: () => undefined,
    live: 404,
  },
  // NF-N-OBRAZ-SRV: a live session without a relation to the work is refused the same 403.
  "teacher.assessment-publication.post": {
    method: "POST",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/assessment-publication",
    body: () => ({ rubricVersion: 0, selectedLevels: [], feedback: "Izmišljeno obrazloženje." }),
    live: 403,
  },
  "teacher.assessment-publications.post": {
    method: "POST",
    path: "/api/v1/teacher/assignments/00000000-0000-4000-8000-0000000a5501/assessment-publications",
    body: () => ({
      rubricVersion: 0,
      works: [{ documentId: "izmisljeni-rad-0001", feedback: "Izmišljeno obrazloženje." }],
    }),
    live: 403,
  },
  "student.assessment-publication.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/assessment-publication",
    body: () => undefined,
    live: 404,
  },
  // NF-N-OCJENA-SRV: without a relation to the work, the reads are 404 and the write 403.
  "teacher.work-grade.get": {
    method: "GET",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/grade",
    body: () => undefined,
    live: 404,
  },
  "teacher.work-grade.put": {
    method: "PUT",
    path: "/api/v1/teacher/works/izmisljeni-rad-0001/grade",
    body: () => ({ grade: "4", reason: null, publish: false }),
    live: 403,
  },
  "student.work-grade.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/grade",
    body: () => undefined,
    live: 404,
  },
  // SRV-OCJENE-KOLEGIJ-POPIS: a course the live session does not teach reads as unknown.
  "teacher.course-work-grades.get": {
    method: "GET",
    path: "/api/v1/teacher/courses/00000000-0000-4000-8000-0000000c5501/work-grades",
    body: () => undefined,
    live: 404,
  },
  // SRV-7C: a live session that is no student of the work gets 404 on each source route.
  "student.work-sources.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources`,
    body: () => undefined,
    live: 404,
  },
  "student.work-sources.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}`,
    body: () => ({ record: WORK_SOURCE }),
    live: 404,
  },
  "student.work-source-records.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/source-records`,
    body: () => undefined,
    live: 404,
  },
  "student.work-source-entries.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/source-entries`,
    body: () => undefined,
    live: 404,
  },
  "student.work-source-records.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/source-records/${WORK_SOURCE.id}`,
    body: () => ({ record: WORK_SOURCE }),
    live: 404,
  },
  "student.work-source-entries.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/source-entries/${WORK_SOURCE.id}`,
    body: () => ({ record: WORK_SOURCE }),
    live: 404,
  },
  "student.work-sources.delete": {
    method: "DELETE",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}`,
    body: () => undefined,
    live: 404,
  },
  "student.work-sources.check.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/check`,
    body: () => undefined,
    live: 404,
  },
  "student.work-sources.existence.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/sources/${WORK_SOURCE.id}/existence`,
    body: () => undefined,
    live: 404,
  },
  "student.work-sources.import.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/bibliography`,
    body: () => ({ format: "ris", text: "TY  - BOOK\nER  - " }),
    live: 404,
  },
  "student.work-source-records.import.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/bibliography-records`,
    body: () => ({ format: "ris", text: "TY  - BOOK\nER  - " }),
    live: 404,
  },
  "student.work-source-entries.import.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/bibliography-entries`,
    body: () => ({ format: "ris", text: "TY  - BOOK\nER  - " }),
    live: 404,
  },
  "student.work-sources.export.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${ASSIGNMENT}/bibliography?format=ris`,
    body: () => undefined,
    live: 404,
  },
  "work.source-notes.get": { method: "GET", path: SOURCE_NOTES, body: () => undefined, live: 404 },
  "work.source-notes.post": {
    method: "POST",
    path: SOURCE_NOTES,
    body: () => ({ note: "Izmišljena bilješka." }),
    live: 404,
  },
  "work.source-notes.patch": {
    method: "PATCH",
    path: SOURCE_NOTES,
    body: () => ({ noteId: SOURCE_NOTE_ID, page: "12–14" }),
    live: 404,
  },
  "work.source-notes.delete": {
    method: "DELETE",
    path: `${SOURCE_NOTES}?noteId=${SOURCE_NOTE_ID}`,
    body: () => undefined,
    live: 404,
  },
  // R-8: a work that is not the caller's is 404 before any catalogue is asked.
  "work.source-checks.post": {
    method: "POST",
    path: `/api/v1/works/doc-izmisljeni-rad/sources/${WORK_SOURCE.id}/checks`,
    body: () => undefined,
    live: 404,
  },
  "work.source-checks.get": {
    method: "GET",
    path: "/api/v1/works/doc-izmisljeni-rad/source-checks",
    body: () => undefined,
    live: 404,
  },
  // SRV-PDF-CITAC: only the student of the work; a live session without the
  // work gets 404, the old cookie 401.
  "work.source-annotations.get": {
    method: "GET",
    path: SOURCE_ANNOTATIONS,
    body: () => undefined,
    live: 404,
  },
  "work.source-annotations.post": {
    method: "POST",
    path: SOURCE_ANNOTATIONS,
    body: () => ({ page: 3, quote: "Izmišljeni označeni odlomak." }),
    live: 404,
  },
  "work.source-annotations.patch": {
    method: "PATCH",
    path: SOURCE_ANNOTATIONS,
    body: () => ({ annotationId: SOURCE_NOTE_ID, note: "Izmišljena bilješka." }),
    live: 404,
  },
  "work.source-annotations.delete": {
    method: "DELETE",
    path: `${SOURCE_ANNOTATIONS}?annotationId=${SOURCE_NOTE_ID}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-22: a live session naming an assignment it is no student of gets 404.
  "student.submission.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission`,
    body: () => undefined,
    live: 404,
  },
  // SRV-30: a live session that reads no work of that student gets 404 (ZD403).
  "teacher.submission-receipt.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-receipt-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-v2`,
    body: () => undefined,
    live: 404,
  },
  // The receipt PDF reads through the same readers: no submission of the caller is 404.
  "student.receipt-pdf.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission/pdf`,
    body: () => undefined,
    live: 404,
  },
  "teacher.receipt-pdf.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/submissions/${randomUUID()}/pdf`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1213: a live session that may not read that declaration gets 404 (ZD403).
  "teacher.declaration.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/declaration`,
    body: () => undefined,
    live: 404,
  },
  // F4-PRE-R06-SRV: the same for its declaration-v2 read.
  "teacher.declaration-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/declaration-v2`,
    body: () => undefined,
    live: 404,
  },
  // AI-RECORDED-5000: the same for its declaration-v3 read.
  "teacher.declaration-third.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/declaration-v3`,
    body: () => undefined,
    live: 404,
  },
  "teacher.declaration-fourth.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/declaration-v4`,
    body: () => undefined,
    live: 404,
  },
  // F4-NAS-R04-SRV: the same for a conversation of that declaration.
  "teacher.declaration-conversation.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/declaration/conversations/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-F4-NAS-R11: a live session that may not read that student's notes gets 404 (ZD403).
  "teacher.submission-notes.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-notes`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ASIST-CITANJE: a live session naming an assignment it is no student of gets 404.
  "student.assistant-conversations.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/assistant-conversations`,
    body: () => undefined,
    live: 404,
  },
  // SRV-NG: a live session naming an assignment it is no student of gets 404.
  "student.notice.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/notice`,
    body: () => undefined,
    live: 404,
  },
  "student.assignment-requirements.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/requirements`,
    body: () => undefined,
    live: 404,
  },
  // SRV-NF1-PREDANO: the own list answers a live session, empty or not.
  "student.assignment-submissions.get": {
    method: "GET",
    path: "/api/v1/student/assignment-submissions",
    body: () => undefined,
    live: 200,
  },
  // SRV-KOD-POTVRDE: the own code of an assignment the account has no relation to is 404.
  "student.submission-confirmation-code.get": {
    method: "GET",
    path: "/api/v1/student/assignments/00000000-0000-4000-8000-0000000000a1/submission/confirmation-code",
    body: () => undefined,
    live: 404,
  },
  // R-203: the own receipt of an assignment the account has no relation to is 404.
  "student.submission-unconfirmed-receipt.get": {
    method: "GET",
    path: "/api/v1/student/assignments/00000000-0000-4000-8000-0000000000a1/submission/unconfirmed-receipt",
    body: () => undefined,
    live: 404,
  },
  // Dizajn 27. 11., 1.1: the code of a student the account may not read is 404.
  "teacher.submission-confirmation-code.get": {
    method: "GET",
    path: "/api/v1/teacher/assignments/00000000-0000-4000-8000-0000000000a1/students/00000000-0000-4000-8000-0000000000b1/submission/confirmation-code",
    body: () => undefined,
    live: 404,
  },
  // DAN-826-2b: a live session that is not a network engineer gets 404 and
  // writes nothing, so the accounts of this file keep no settings row.
  "settings.values.put": {
    method: "PUT",
    path: "/api/v1/settings/values",
    body: () => ({
      level: "network_security",
      course: null,
      key: "network.session_idle_minutes",
      value: 60,
      locked: false,
      min: null,
      max: null,
    }),
    live: 404,
  },
  "settings.catalogue.get": {
    method: "GET",
    path: "/api/v1/settings/catalogue",
    body: () => undefined,
    live: 200,
  },
  "settings.values.get": {
    method: "GET",
    path: "/api/v1/settings/values?level=personal",
    body: () => undefined,
    live: 200,
  },
  // POST-SRV-OSOBNO-TEMELJ: the live PATCH removes a row the account does not
  // hold, so it writes nothing and the accounts of this file keep no settings row.
  "settings.personal.get": {
    method: "GET",
    path: "/api/v1/settings/personal",
    body: () => undefined,
    live: 200,
  },
  "settings.personal.patch": {
    method: "PATCH",
    path: "/api/v1/settings/personal",
    body: () => ({ values: [{ key: "display.reduced_motion", value: null }] }),
    live: 200,
  },
  // DAN-851-1d2: the interface language. A live POST saves `en` for the
  // account; the old cookie's POST sends `hr`, which must never land.
  "profile.interface-locale.get": {
    method: "GET",
    path: "/api/v1/profile/interface-locale",
    body: () => undefined,
    live: 200,
  },
  "profile.interface-locale.post": {
    path: "/api/v1/profile/interface-locale",
    body: () => ({ locale: "en" }),
    live: 200,
  },
  // PROC-DODATAK-SRV: the add-in link of a work; a live session that is no student of
  // the (unknown) assignment gets 404.
  "student.addin-link.post": {
    method: "POST",
    path: `/api/v1/student/assignments/${randomUUID()}/addin-link`,
    body: () => undefined,
    live: 404,
  },
  "student.addin-link.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/addin-link`,
    body: () => undefined,
    live: 404,
  },
  "student.addin-link.delete": {
    method: "DELETE",
    path: `/api/v1/student/assignments/${randomUUID()}/addin-link`,
    body: () => undefined,
    live: 404,
  },
  "student.addin-record.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/addin-records/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ME-PINS: the signed-in person's pinned places, the account's own.
  "me.pins.get": {
    method: "GET",
    path: "/api/v1/me/pins",
    body: () => undefined,
    live: 200,
  },
  "me.pins.put": {
    method: "PUT",
    path: "/api/v1/me/pins",
    body: () => ({ pins: [{ href: "/kolegiji", label: "Kolegiji" }] }),
    live: 200,
  },
  // SRV-SLIKA: the signed-in person's own profile photo.
  "me.profile-photo.get": {
    method: "GET",
    path: "/api/v1/me/profile-photo",
    body: () => undefined,
    live: 200,
  },
  "me.profile-photo-image.get": {
    method: "GET",
    path: `/api/v1/me/profile-photo/${"0".repeat(64)}`,
    body: () => undefined,
    live: 404,
  },
  "me.profile-photo.put": {
    method: "PUT",
    path: "/api/v1/me/profile-photo",
    body: () => ({
      imageBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ1zT+DwACYQF7Sm4kEQAAAABJRU5ErkJggg==",
    }),
    live: 200,
  },
  "me.profile-photo.delete": {
    method: "DELETE",
    path: "/api/v1/me/profile-photo",
    body: () => undefined,
    live: 204,
  },
  // SRV-STANJE: the presence of the signed-in person, the account's own.
  "profile.presence.get": {
    method: "GET",
    path: "/api/v1/profile/presence",
    body: () => undefined,
    live: 200,
  },
  "profile.presence.put": {
    method: "PUT",
    path: "/api/v1/profile/presence",
    body: () => ({ status: "busy" }),
    live: 200,
  },
  "profile.appearance.get": {
    method: "GET",
    path: "/api/v1/profile/appearance",
    body: () => undefined,
    live: 200,
  },
  "profile.appearance.put": {
    method: "PUT",
    path: "/api/v1/profile/appearance",
    body: () => ({ revision: 0, data: '{"version":1}' }),
    live: 200,
  },
  // POST-SRV-ODSUTNOST: the away period of the signed-in person, the account's own.
  "profile.away.get": {
    method: "GET",
    path: "/api/v1/profile/away",
    body: () => undefined,
    live: 200,
  },
  "profile.away.put": {
    method: "PUT",
    path: "/api/v1/profile/away",
    body: () => ({ away: null }),
    live: 200,
  },
  // Ductus#2028 c.6993786629 §3.3: the signed-in account; it only reads.
  "profile.me.get": {
    method: "GET",
    path: "/api/v1/me",
    body: () => undefined,
    live: 200,
  },
  // SRV-1403: the caller's own staff affiliation; it only reads.
  "profile.staff-affiliation.get": {
    method: "GET",
    path: "/api/v1/me/staff-affiliation",
    body: () => undefined,
    live: 200,
  },
  // SRV-DS-ISVU-SINK: the caller's own last ISVU sync; it only reads.
  "profile.isvu-sync.get": {
    method: "GET",
    path: "/api/v1/me/isvu-sync",
    body: () => undefined,
    live: 200,
  },
  // DAN-851-2d2a: the problem report. The body is its JCS form (keys in
  // order), which the service asks for; a live report is 201 and stored.
  "support.problem-report.post": {
    path: "/api/v1/support/problem-report",
    body: () => ({
      appVersion: "1.4.0",
      browser: { family: "firefox", major: 140 },
      category: "technical",
      description: "Izmišljeni opis: gumb za spremanje ne reagira.",
      route: "/zadaci",
      syncState: "SYNCED",
    }),
    live: 201,
  },
  "support.problem-reports.post": {
    path: "/api/v1/problem-reports",
    body: () => ({
      appVersion: "1.4.0",
      category: "technical",
      description: "Izmišljeni problem s unosom.",
    }),
    live: 201,
  },
  // DAN-852-5a: the course routes. The accounts here hold no teacher role and
  // no course, so a live session is 403 forbidden from each RPC and writes nothing.
  "institution.courses.post": {
    path: "/api/v1/institution/courses",
    body: () => ({ name: "Izmišljeni kolegij", academicYear: "2026/2027", aiPolicy: "encouraged" }),
    live: 403,
  },
  "institution.enrollment-code.post": {
    path: `/api/v1/institution/courses/${COURSE}/enrollment-code`,
    body: () => ({ validUntil: "2099-12-31T23:59:59Z" }),
    live: 403,
  },
  "institution.enrollment-code-revocation.post": {
    path: `/api/v1/institution/courses/${COURSE}/enrollment-code/revocation`,
    body: () => ({}),
    live: 403,
  },
  // INT-32: the course's code state; the account teaches no course, so it is 404.
  "institution.enrollment-code-state.get": {
    method: "GET",
    path: `/api/v1/institution/courses/${COURSE}/enrollment-code/state`,
    body: () => undefined,
    live: 404,
  },
  // SRV-ULOGA-POTVRDA-OPOZIV: the account is no administrator, so both are 403.
  "institution.role-confirmation.post": {
    path: `/api/v1/institution/teachers/${STUDENT}/role-confirmation`,
    body: () => ({}),
    live: 403,
  },
  "institution.role-revocation.post": {
    path: `/api/v1/institution/teachers/${STUDENT}/role-revocation`,
    body: () => ({}),
    live: 403,
  },
  // NF-A-MENTOR-PRIJENOS-SRV: the account is no administrator, so both transfer routes are 403;
  // its own notices of a changed mentor are an empty page.
  "mentorship.transfer-preview.get": {
    method: "GET",
    path: `/api/v1/institution/teachers/${STUDENT}/mentorship-transfer`,
    body: () => undefined,
    live: 403,
  },
  "mentorship.transfer.post": {
    path: `/api/v1/institution/teachers/${STUDENT}/mentorship-transfer`,
    body: () => ({ toTeacherId: randomUUID() }),
    live: 403,
  },
  // PRISTUP-ODLAZAK-SRV: the account is no administrator, so the offboarding is 403.
  "institution.person-offboarding.post": {
    path: `/api/v1/institution/admin/people/${STUDENT}/offboarding`,
    body: () => ({ reason: "Izmisljeni odlazak." }),
    live: 403,
  },
  // PRISTUP-ROK-SRV: the account is no administrator, so the end date is 403.
  "institution.role-expiry.post": {
    path: `/api/v1/institution/admin/people/${STUDENT}/roles/teacher/expiry`,
    body: () => ({ expiresAt: null, reason: null }),
    live: 403,
  },
  // NAS-ROK-1-SRV: nor does it read the end of a role or either list.
  "institution.role-expiry.get": {
    method: "GET",
    path: `/api/v1/institution/admin/people/${STUDENT}/roles/teacher/expiry`,
    body: () => undefined,
    live: 403,
  },
  "institution.role-expiries.get": {
    method: "GET",
    path: "/api/v1/institution/admin/role-expiries",
    body: () => undefined,
    live: 403,
  },
  "institution.work-without-role.get": {
    method: "GET",
    path: "/api/v1/institution/admin/work-without-role",
    body: () => undefined,
    live: 403,
  },
  // IDN-1-SRV: the account is no administrator, so both are 403.
  "institution.study-status.get": {
    method: "GET",
    body: () => undefined,
    path: `/api/v1/institution/admin/people/${STUDENT}/study-status`,
    live: 403,
  },
  "institution.study-status.post": {
    path: `/api/v1/institution/admin/people/${STUDENT}/study-status`,
    body: () => ({ studyLevel: "undergraduate", yearOfStudy: 3, programYears: 3 }),
    live: 403,
  },
  "mentorship.mentor-changes.list.get": {
    method: "GET",
    path: "/api/v1/notifications/mentor-changes",
    body: () => undefined,
    live: 200,
  },
  // NF-A-MENTOR-ZAMJENA-SRV: the account mentors nothing and is no administrator, so the proposal
  // and the end read 404 and the decision 403; its own lists are empty.
  "mentorship.substitution.post": {
    path: `/api/v1/mentorships/${randomUUID()}/substitutions`,
    body: () => ({
      substituteId: randomUUID(),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    }),
    live: 404,
  },
  "mentorship.substitutions.get": {
    method: "GET",
    path: "/api/v1/mentor-substitutions",
    body: () => undefined,
    live: 200,
  },
  "mentorship.substitution-decision.post": {
    path: `/api/v1/institution/mentor-substitutions/${randomUUID()}/decision`,
    body: () => ({ decision: "confirm" }),
    live: 403,
  },
  "mentorship.substitution-end.post": {
    path: `/api/v1/mentor-substitutions/${randomUUID()}/end`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.substitute-notices.list.get": {
    method: "GET",
    path: "/api/v1/notifications/mentor-substitutes",
    body: () => undefined,
    live: 200,
  },
  // Ductus#2028 (w1119o): the student and version routes on the same front.
  // The account teaches no course or assignment: each RPC refuses with 403.
  "institution.student-removal.post": {
    path: `/api/v1/institution/courses/${COURSE}/students/${STUDENT}/removal`,
    body: () => ({}),
    live: 403,
  },
  "institution.student-return.post": {
    path: `/api/v1/institution/courses/${COURSE}/students/${STUDENT}/return-permission`,
    body: () => ({}),
    live: 403,
  },
  // The work language routes: the account teaches no assignment, so 403.
  "institution.work-language.post": {
    path: `/api/v1/institution/assignments/${ASSIGNMENT}/work-language`,
    body: () => ({ expectedVersion: 1, language: "en" }),
    live: 403,
  },
  "institution.student-work-language.post": {
    path: `/api/v1/institution/assignments/${ASSIGNMENT}/students/${STUDENT}/work-language`,
    body: () => ({ language: "en" }),
    live: 403,
  },
  "institution.work-work-language.get": {
    method: "GET",
    path: `/api/v1/institution/assignments/${ASSIGNMENT}/works/izmisljeni-rad/work-language`,
    body: () => undefined,
    live: 403,
  },
  "institution.work-work-language.post": {
    path: `/api/v1/institution/assignments/${ASSIGNMENT}/works/izmisljeni-rad/work-language`,
    body: () => ({ language: null }),
    live: 403,
  },
  // The account mentors no work and has no visible submissions.
  "teacher.mentorships.get": {
    method: "GET",
    path: "/api/v1/teacher/mentorships",
    body: () => undefined,
    live: 200,
  },
  "teacher.mentorship.get": {
    method: "GET",
    path: `/api/v1/teacher/mentorships/${ASSIGNMENT}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submissions.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/submissions`,
    body: () => undefined,
    live: 200,
  },
  "teacher.submissions-third.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/submissions-v3`,
    body: () => undefined,
    live: 200,
  },
  "teacher.submission-detail.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/submissions/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-detail-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/submissions/${randomUUID()}/detail-v2`,
    body: () => undefined,
    live: 404,
  },
  // NF-N-IZVOZ-SRV: an unknown assignment and course of the caller's institution are 404.
  "teacher.assignment-status-export.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/status-export?format=csv`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-status-export.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${randomUUID()}/status-export?format=xlsx`,
    body: () => undefined,
    live: 404,
  },
  "teacher.course-students.get": {
    method: "GET",
    path: `/api/v1/teacher/courses/${ASSIGNMENT}/students`,
    body: () => undefined,
    live: 200,
  },
  "teacher.assignment-overview.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/overview`,
    body: () => undefined,
    live: 200,
  },
  "teacher.assignment-overview-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/overview-v2`,
    body: () => undefined,
    live: 200,
  },
  "teacher.assignment-follow-up.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/follow-up`,
    body: () => undefined,
    live: 200,
  },
  "teacher.assignment-follow-up-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/follow-up-v2`,
    body: () => undefined,
    live: 200,
  },
  // SRV-1306: a live session that is no administrator of the institution gets 403 (ZD403).
  "institution.admin-courses.get": {
    method: "GET",
    path: "/api/v1/institution/admin/courses?academicYear=2026%2F2027",
    body: () => undefined,
    live: 403,
  },
  "institution.academic-years.get": {
    method: "GET",
    path: "/api/v1/institution/admin/academic-years",
    body: () => undefined,
    live: 403,
  },
  "institution.teacher-roles.get": {
    method: "GET",
    path: "/api/v1/institution/teachers",
    body: () => undefined,
    live: 403,
  },
  // SRV-ADMIN-1: a live session with no reader position (no administrator,
  // network engineer or teacher role) reads no reports, changes no state and
  // reads no action log.
  "support.problem-reports.get": {
    method: "GET",
    path: "/api/v1/problem-reports",
    body: () => undefined,
    live: 403,
  },
  "support.problem-report-status.post": {
    path: "/api/v1/problem-reports/PR-0A1B2C3D4E/status",
    body: () => ({ status: "resolved" }),
    live: 403,
  },
  // NF-O-PRIJAVE-SRV: a live session that is no operator reads and changes
  // nothing in the operator's inbox, one that is no confirmed administrator
  // passes nothing on; its own reports it reads.
  "ops.problem-reports.get": {
    method: "GET",
    path: "/api/v1/ops/problem-reports",
    body: () => undefined,
    live: 403,
  },
  "ops.problem-report-updates.post": {
    path: "/api/v1/ops/problem-reports/updates",
    body: () => ({ reference: "PR-0A1B2C3D4E", state: "resolved", assigneeId: null }),
    live: 403,
  },
  "support.problem-report-escalations.post": {
    path: "/api/v1/problem-reports/escalations",
    body: () => ({ reference: "PR-0A1B2C3D4E" }),
    live: 403,
  },
  "support.my-problem-reports.get": {
    method: "GET",
    path: "/api/v1/me/problem-reports",
    body: () => undefined,
    live: 200,
  },
  // SRV-DOPUSTENJE-INFRA: a live session that is no operator lists, grants and
  // revokes nothing, and without a grant in force the holder's check is 403.
  "ops.infrastructure-permissions.get": {
    method: "GET",
    path: "/api/v1/ops/infrastructure-permissions",
    body: () => undefined,
    live: 403,
  },
  "ops.infrastructure-permissions.post": {
    path: "/api/v1/ops/infrastructure-permissions",
    body: () => ({ userId: "00000000-0000-4000-8000-00000000c0e1" }),
    live: 403,
  },
  "ops.infrastructure-revocations.post": {
    path: "/api/v1/ops/infrastructure-permissions/revocations",
    body: () => ({ userId: "00000000-0000-4000-8000-00000000c0e1" }),
    live: 403,
  },
  // PRAVO-IZVOZ-USTANOVA: a live session that is no operator lists, records
  // and starts no exit.
  "ops.institution-exits.get": {
    method: "GET",
    path: "/api/v1/ops/institution-exits",
    body: () => undefined,
    live: 403,
  },
  "ops.institution-exits.post": {
    path: "/api/v1/ops/institution-exits",
    body: () => ({
      institutionId: "00000000-0000-4000-8000-00000000c0e1",
      writtenRequestRef: "KLASA 7",
      recipientLabel: "Primatelj (test)",
    }),
    live: 403,
  },
  "ops.institution-exit-runs.post": {
    path: "/api/v1/ops/institution-exits/runs",
    body: () => ({ exitId: "00000000-0000-4000-8000-00000000c0e1" }),
    live: 403,
  },
  "infrastructure.permission.get": {
    method: "GET",
    path: "/api/v1/infrastructure/permission",
    body: () => undefined,
    live: 403,
  },
  // NF-O-USTANOVE-SRV: a live session that is no operator lists, creates,
  // appoints and sets nothing; without a confirmed administrator role it
  // reads no institution log.
  "ops.institutions.get": {
    method: "GET",
    path: "/api/v1/ops/institutions",
    body: () => undefined,
    live: 403,
  },
  "ops.institutions.post": {
    path: "/api/v1/ops/institutions",
    body: () => ({
      slug: "demo-ustanova",
      displayName: "Izmišljena ustanova",
      aaiHomeOrg: "demo-ustanova.example.invalid",
      studentSeats: 10,
      teacherSeats: 2,
      networkEngineerSeats: 1,
      institutionAdminSeats: 1,
      requestRef: "URBROJ-2026-0001",
    }),
    live: 403,
  },
  "ops.institution-administrators.post": {
    path: "/api/v1/ops/institutions/demo-ustanova/administrators",
    body: () => ({
      hrEduPersonUniqueId: "demo-admin@demo-ustanova.example.invalid",
      requestRef: "URBROJ-2026-0001",
    }),
    live: 403,
  },
  "ops.institution-branding.put": {
    method: "PUT",
    path: "/api/v1/ops/institutions/demo-ustanova/branding",
    body: () => ({
      shortLabel: "DEMO",
      universityNameHr: null,
      universityNameEn: null,
      sourceUrl: null,
      permissionNote: null,
      logoMediaType: null,
      logoBase64: null,
      requestRef: "URBROJ-2026-0001",
    }),
    live: 403,
  },
  "institution.onboarding.get": {
    method: "GET",
    path: "/api/v1/institution/onboarding",
    body: () => undefined,
    live: 403,
  },
  // NF-O-ALARMI-SRV: a live session that is no operator lists, acknowledges,
  // opens and updates nothing; its institution's notices it reads.
  "ops.alarms.get": { method: "GET", path: "/api/v1/ops/alarms", body: () => undefined, live: 403 },
  "ops.alarm-acknowledgments.post": {
    path: "/api/v1/ops/alarms/acknowledgments",
    body: () => ({ alarmId: "00000000-0000-4000-8000-00000000a1a1" }),
    live: 403,
  },
  "ops.incidents.get": {
    method: "GET",
    path: "/api/v1/ops/incidents",
    body: () => undefined,
    live: 403,
  },
  "ops.incidents.post": {
    path: "/api/v1/ops/incidents",
    body: () => ({
      institutionId: null,
      alarmId: null,
      state: "investigating",
      note: "Izmišljena bilješka.",
      publicMessage: null,
    }),
    live: 403,
  },
  "ops.incident-updates.post": {
    path: "/api/v1/ops/incidents/updates",
    body: () => ({
      incidentId: "00000000-0000-4000-8000-00000000c1c1",
      state: "monitoring",
      note: "Izmišljena bilješka.",
      publicMessage: null,
    }),
    live: 403,
  },
  "platform.service-notices.get": {
    method: "GET",
    path: "/api/v1/service-notices",
    body: () => undefined,
    live: 200,
  },
  // NF-O-DNEVNIK-SRV: a live session that is no operator reads no log of the
  // operator's actions, and one that is no confirmed administrator not its
  // institution's rows either.
  "ops.operator-actions.get": {
    method: "GET",
    path: "/api/v1/ops/operator-actions",
    body: () => undefined,
    live: 403,
  },
  "ops.operator-actions-second.get": {
    method: "GET",
    path: "/api/v1/ops/operator-actions-v2",
    body: () => undefined,
    live: 403,
  },
  "institution.operator-actions.get": {
    method: "GET",
    path: "/api/v1/institution/operator-actions",
    body: () => undefined,
    live: 403,
  },
  "institution.operator-actions-second.get": {
    method: "GET",
    path: "/api/v1/institution/operator-actions-v2",
    body: () => undefined,
    live: 403,
  },
  // SRV-INFRA-METRIKE: without a grant in force the view is 403, like the holder's check.
  "infrastructure.metrics.get": {
    method: "GET",
    path: "/api/v1/infrastructure/metrics",
    body: () => undefined,
    live: 403,
  },
  // MI-ALATI-SRV: a live session without a network engineer appointment
  // lists no tools and runs none.
  "support.network-tools.get": {
    method: "GET",
    path: "/api/v1/network-tools",
    body: () => undefined,
    live: 403,
  },
  "support.network-tool-runs.post": {
    path: "/api/v1/network-tools/connection_check/runs",
    body: () => ({ confirm: true }),
    live: 403,
  },
  "institution.admin-actions.get": {
    method: "GET",
    path: "/api/v1/institution/admin-actions",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-actions.page.get": {
    method: "GET",
    path: "/api/v1/institution/admin-actions/page",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-actions-second.page.get": {
    method: "GET",
    path: "/api/v1/institution/admin-actions-v2/page",
    body: () => undefined,
    live: 403,
  },
  // NF-A-TRAG-PRISTUPA-SRV: the administrator's trail of openings; the live
  // actor is no administrator (403).
  "institution.work-access.get": {
    method: "GET",
    path: "/api/v1/institution/work-access",
    body: () => undefined,
    live: 403,
  },
  // PRISTUP-POPIS-SRV: the monthly access list and its extract; the live actor
  // is no administrator (403).
  "institution.access-list.get": {
    method: "GET",
    path: "/api/v1/institution/access-list",
    body: () => undefined,
    live: 403,
  },
  "institution.access-list-export.get": {
    method: "GET",
    path: "/api/v1/institution/access-list/export?format=csv",
    body: () => undefined,
    live: 403,
  },
  // ADM-KOR-1-SRV: the users of the own institution; the live actor is no administrator (403).
  "institution.users.get": {
    method: "GET",
    path: "/api/v1/institution/users",
    body: () => undefined,
    live: 403,
  },
  // D1: the search of those users by name, refused in the same way.
  "institution.users-search.get": {
    method: "GET",
    path: "/api/v1/institution/users/search?name=an",
    body: () => undefined,
    live: 403,
  },
  // ARH-D1: the appointments of the own institution; the live actor is no administrator (403).
  "institution.appointments.get": {
    method: "GET",
    path: "/api/v1/institution/admin/appointments",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-appointment.post": {
    path: `/api/v1/institution/admin/people/${randomUUID()}/admin-appointment`,
    body: () => ({}),
    live: 403,
  },
  "institution.network-engineer-appointment.post": {
    path: `/api/v1/institution/admin/people/${randomUUID()}/network-engineer-appointment`,
    body: () => ({}),
    live: 403,
  },
  "institution.network-engineer-revocation.post": {
    path: `/api/v1/institution/admin/people/${randomUUID()}/network-engineer-revocation`,
    body: () => ({}),
    live: 403,
  },
  "institution.legal-holds.get": {
    method: "GET",
    path: "/api/v1/institution/legal-holds",
    body: () => undefined,
    live: 403,
  },
  "institution.legal-holds.post": {
    path: "/api/v1/institution/legal-holds",
    body: () => ({
      subjectType: "work",
      subjectId: randomUUID(),
      caseReference: "IZMISLJENI-SLUCAJ-2026-01",
    }),
    live: 403,
  },
  "institution.legal-hold-release.post": {
    path: `/api/v1/institution/legal-holds/${randomUUID()}/release`,
    body: () => ({ reason: "Izmišljeni razlog." }),
    live: 403,
  },
  "institution.withheld-items.get": {
    method: "GET",
    path: `/api/v1/institution/legal-holds/${randomUUID()}/withheld-items`,
    body: () => undefined,
    live: 403,
  },
  "institution.withheld-items.post": {
    path: `/api/v1/institution/legal-holds/${randomUUID()}/withheld-items`,
    body: () => ({ itemType: "private_note", basis: "student_privacy", itemDate: "2026-12-01" }),
    live: 403,
  },
  // ARH-D2: a live session has no such work (404) and reads its own empty lists (200); it is no
  // administrator of the institution, so the decisions are 403 (ZD403 before the lookup).
  "student.work-trash.post": {
    path: `/api/v1/student/works/${randomUUID()}/trash`,
    body: () => ({}),
    live: 404,
  },
  "student.work-restore.post": {
    path: `/api/v1/student/works/${randomUUID()}/restore`,
    body: () => ({}),
    live: 404,
  },
  "student.trash.get": {
    method: "GET",
    path: "/api/v1/student/trash",
    body: () => undefined,
    live: 200,
  },
  "student.work-deletion-request.post": {
    path: `/api/v1/student/works/${randomUUID()}/deletion-requests`,
    body: () => ({ reason: "Izmišljeni razlog." }),
    live: 404,
  },
  "student.deletion-requests.get": {
    method: "GET",
    path: "/api/v1/student/deletion-requests",
    body: () => undefined,
    live: 200,
  },
  "institution.deletion-requests.get": {
    method: "GET",
    path: "/api/v1/institution/deletion-requests",
    body: () => undefined,
    live: 403,
  },
  "institution.deletion-request-approve.post": {
    path: `/api/v1/institution/deletion-requests/${randomUUID()}/approve`,
    body: () => ({}),
    live: 403,
  },
  "institution.deletion-request-reject.post": {
    path: `/api/v1/institution/deletion-requests/${randomUUID()}/reject`,
    body: () => ({}),
    live: 403,
  },
  // ARH-D3: a live session that is no admin of its institution may not read or propose the
  // addendum (403), and one that is neither application admin nor operator may not
  // read the open proposals or decide (403).
  "institution.legal-addendum.get": {
    method: "GET",
    path: "/api/v1/institution/legal-addendum",
    body: () => undefined,
    live: 403,
  },
  "institution.legal-addendum.post": {
    path: "/api/v1/institution/legal-addendum",
    body: () => ({
      language: "hr",
      content: "Izmišljeni dodatak uvjetima.",
      effectiveAt: "2027-01-01T00:00:00.000Z",
    }),
    live: 403,
  },
  "institution.legal-addendum-proposals.get": {
    method: "GET",
    path: "/api/v1/institution/legal-addendum/proposals",
    body: () => undefined,
    live: 403,
  },
  "institution.legal-addendum-decision.post": {
    path: "/api/v1/institution/legal-addendum/1/decision",
    body: () => ({ approve: true }),
    live: 403,
  },
  // SRV-1308: a live session that is no clerk of the registry office lists only its own
  // exports (200, none) and may neither request (403) nor approve (403, ZD403 before the lookup).
  "institution.student-data-exports.get": {
    method: "GET",
    path: "/api/v1/institution/student-data-exports",
    body: () => undefined,
    live: 200,
  },
  // SRV-NF7-IZVOZ-STUDENT: the same reach as the list, so the same 200 with none.
  "institution.student-data-export-students.get": {
    method: "GET",
    path: "/api/v1/institution/student-data-export-students",
    body: () => undefined,
    live: 200,
  },
  "institution.student-data-exports.post": {
    path: "/api/v1/institution/student-data-exports",
    body: () => ({
      studentId: randomUUID(),
      identityCheckedBy: "identity_card",
      note: "Provjera 1/2026",
    }),
    live: 403,
  },
  // NF-S-IZVOZ-SVE-SRV: the live session records its own export (removed in afterAll).
  "student.data-exports.post": {
    path: "/api/v1/student/data-exports",
    body: () => ({}),
    live: 201,
  },
  // POST-SRV-MOJI-PODACI: the live session records a download of its own data (removed in afterAll).
  "profile.my-data-exports.post": {
    path: "/api/v1/profile/my-data-exports",
    body: () => ({}),
    live: 201,
  },
  "institution.student-data-exports-approve.post": {
    path: `/api/v1/institution/student-data-exports/${randomUUID()}/approve`,
    body: () => ({ reference: "Posao 1/2026" }),
    live: 403,
  },
  // SRV-1108: a live session that teaches no such assignment gets 404.
  "teacher.deadline-extensions.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/deadline-extensions`,
    body: () => undefined,
    live: 404,
  },
  "teacher.deadline-extension.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/deadline-extensions`,
    body: () => ({ scope: "all", dueAt: "2030-01-01T12:00:00.000Z", reasonId: "all" }),
    live: 404,
  },
  // SRV-NF4-IZNIMKA-ZAPIS: a live session that teaches or studies no such assignment gets 404.
  "teacher.late-exceptions.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/late-submission-exceptions`,
    body: () => undefined,
    live: 404,
  },
  "teacher.late-exception.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/late-submission-exceptions`,
    body: () => ({
      studentId: randomUUID(),
      untilAt: "2030-01-01T12:00:00.000Z",
      reasonId: "agreement",
    }),
    live: 404,
  },
  "student.late-exceptions.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/late-submission-exceptions`,
    body: () => undefined,
    live: 404,
  },
  // TIM-ROK-IZNIMKA-SRV: a live session that teaches no such assignment gets 404.
  "teacher.team-deadline-grants.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/team-deadline-grants`,
    body: () => undefined,
    live: 404,
  },
  "teacher.team-deadline-grant.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/team-deadline-grants`,
    body: () => ({
      teamId: randomUUID(),
      kind: "late_exception",
      at: "2030-01-01T12:00:00.000Z",
      reasonId: "agreement",
    }),
    live: 404,
  },
  "student.deadline-history.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/deadline-extensions`,
    body: () => undefined,
    live: 404,
  },
  // NF-S-PRODULJ-SRV: a live session that studies or teaches no such assignment gets 404.
  "student.deadline-requests.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/deadline-requests`,
    body: () => undefined,
    live: 404,
  },
  "student.deadline-request.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/deadline-requests`,
    body: () => ({ kind: "extension", proposedAt: "2030-01-01T12:00:00.000Z", reason: "Razlog." }),
    live: 404,
  },
  "student.deadline-request.delete": {
    method: "DELETE",
    path: `/api/v1/student/assignments/${randomUUID()}/deadline-requests/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.deadline-requests.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/deadline-requests`,
    body: () => undefined,
    live: 404,
  },
  "teacher.deadline-request-decision.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/deadline-requests/${randomUUID()}/decision`,
    body: () => ({ decision: "decline" }),
    live: 404,
  },
  // STU-PRODUZENJE-ZAHTJEV: a live session that studies or teaches no such assignment gets 404.
  "student.extension-requests.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/extension-requests`,
    body: () => undefined,
    live: 404,
  },
  "student.extension-requests-second.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/extension-requests-v2`,
    body: () => undefined,
    live: 404,
  },
  "student.extension-request.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/extension-requests`,
    body: () => ({
      reasonId: "technical",
      note: "Napomena.",
      proposedAt: "2030-01-01T12:00:00.000Z",
    }),
    live: 404,
  },
  "student.extension-request.delete": {
    method: "DELETE",
    path: `/api/v1/student/assignments/${randomUUID()}/extension-requests/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.extension-requests.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/extension-requests`,
    body: () => undefined,
    live: 404,
  },
  "teacher.extension-requests-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/extension-requests-v2`,
    body: () => undefined,
    live: 404,
  },
  "teacher.extension-request-decision.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/extension-requests/${randomUUID()}/decision`,
    body: () => ({ decision: "decline" }),
    live: 404,
  },
  // NF-N-PRIGOVOR-SRV: a live session that owns or teaches no such work gets 404; it is no
  // administrator, so the trail is 403; its own objection notifications are read.
  "student.assessment-objections.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/assessment-objections",
    body: () => undefined,
    live: 404,
  },
  "student.assessment-objection.post": {
    path: "/api/v1/works/izmisljeni-rad-0001/assessment-objections",
    body: () => ({ publicationId: randomUUID(), text: "Izmišljeni prigovor." }),
    live: 404,
  },
  "teacher.assessment-objections.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/assessment-objections`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assessment-objection-answer.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/assessment-objections/${randomUUID()}/answer`,
    body: () => ({ outcome: "answered", text: "Izmišljeni odgovor." }),
    live: 404,
  },
  "notifications.assessment-objections.list.get": {
    method: "GET",
    path: "/api/v1/notifications/assessment-objections",
    body: () => undefined,
    live: 200,
  },
  "notifications.retention-warnings.list.get": {
    method: "GET",
    path: "/api/v1/notifications/retention-warnings",
    body: () => undefined,
    live: 200,
  },
  "notifications.deadline-requests.list.get": {
    method: "GET",
    path: "/api/v1/notifications/deadline-requests",
    body: () => undefined,
    live: 200,
  },
  "notifications.rubric-changes.list.get": {
    method: "GET",
    path: "/api/v1/notifications/rubric-changes",
    body: () => undefined,
    live: 200,
  },
  "notifications.grades.list.get": {
    method: "GET",
    path: "/api/v1/notifications/grades",
    body: () => undefined,
    live: 200,
  },
  // NF-A-OBAVIJEST-SRV: the account is no administrator, so the post is 403; its own notices of
  // an announcement are an empty page.
  "notifications.institution-announcements.list.get": {
    method: "GET",
    path: "/api/v1/notifications/institution-announcements",
    body: () => undefined,
    live: 200,
  },
  // POST-SRV-SAZETAK: the account chose no digest, so its digests are an empty page.
  "notifications.digest.list.get": {
    method: "GET",
    path: "/api/v1/notifications/digest",
    body: () => undefined,
    live: 200,
  },
  "notifications.institution-announcements.post": {
    path: "/api/v1/institution/admin/announcements",
    body: () => ({ audience: "students", title: "Obavijest", body: "Tekst obavijesti." }),
    live: 403,
  },
  "institution.assessment-objection-trail.get": {
    method: "GET",
    path: "/api/v1/institution/assessment-objection-trail",
    body: () => undefined,
    live: 403,
  },
  // NF-N-SKUPNO-SRV: a live session that teaches no such assignment gets 404.
  "teacher.deadline-extension-some.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/deadline-extensions/some`,
    body: () => ({
      scope: "some",
      requestKey: randomUUID(),
      studentIds: [randomUUID()],
      dueAt: "2030-01-01T12:00:00.000Z",
      reasonId: "justified",
    }),
    live: 404,
  },
  "teacher.assignment-submission-ids.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/submission-ids`,
    body: () => ({ documentIds: [randomUUID()] }),
    live: 404,
  },
  "teacher.returns-for-revision.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/returns-for-revision`,
    body: () => ({ requestKey: randomUUID(), documentIds: [randomUUID()], comment: "Doradi." }),
    live: 404,
  },
  "teacher.comments-publish.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/comments-publish`,
    body: () => ({ requestKey: randomUUID(), documentIds: [randomUUID()] }),
    live: 404,
  },
  // SRV-1903: a live session that is not a student or teacher of such an assignment gets 404.
  "student.submission-withdrawal.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/submission/withdrawal`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-withdrawal.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission/withdrawal`,
    body: () => undefined,
    live: 404,
  },
  "student.submission-history.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/submission/history`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-history.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-history`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-history-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-history-v2`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-history-third.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/students/${randomUUID()}/submission-history-v3`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-withdrawal.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/submission-withdrawal`,
    body: () => undefined,
    live: 404,
  },
  "teacher.submission-withdrawal.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/submission-withdrawal`,
    body: () => ({ allowed: false }),
    live: 404,
  },
  // SRV-1904: a live session that teaches no such assignment gets 404.
  "teacher.assignment-copy.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/copy`,
    body: () => ({ requestKey: randomUUID(), courseId: randomUUID() }),
    live: 404,
  },
  // FUN-KOPIJA-SRV: a live session that teaches no such course gets 404.
  "teacher.course-assignments-copy.post": {
    path: `/api/v1/teacher/courses/${randomUUID()}/assignments-copy`,
    body: () => ({ requestKey: randomUUID(), targetCourseId: randomUUID(), shiftDays: 0 }),
    live: 404,
  },
  // NAS-KOLEGIJ-SRV: a live session without a confirmed teacher or administrator role gets 403.
  "teacher.course-openings.post": {
    path: "/api/v1/teacher/course-openings",
    body: () => ({ name: "Izmišljeni kolegij", academicYear: "2026/2027", aiPolicy: "encouraged" }),
    live: 403,
  },
  "institution.admin-course-openings.get": {
    method: "GET",
    path: "/api/v1/institution/admin/course-openings",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-course-opening-resolution.post": {
    path: `/api/v1/institution/admin/course-openings/${randomUUID()}/resolution`,
    body: () => ({ resolution: "kept", targetCourseId: null }),
    live: 403,
  },
  // ARH-D4: a live session without a confirmed administrator role gets 403.
  "institution.admin-course-handover.post": {
    path: `/api/v1/institution/admin/courses/${randomUUID()}/handover`,
    body: () => ({ holderId: randomUUID(), expectedHolderId: null }),
    live: 403,
  },
  // FAK-10-SRV: a live session without a confirmed administrator role gets 403.
  "institution.admin-ai-records.get": {
    method: "GET",
    path: "/api/v1/institution/admin/ai-records",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-ai-record.put": {
    method: "PUT",
    path: "/api/v1/institution/admin/ai-records",
    body: () => ({ unitId: "alfa-test", expectedVersion: 0, ...AI_RECORD }),
    live: 403,
  },
  "institution.admin-ai-record-check.post": {
    path: "/api/v1/institution/admin/ai-records/check",
    body: () => ({ unitId: "alfa-test", version: 1 }),
    live: 403,
  },
  // RITAM-ROK-SRV: a live session without a confirmed administrator role gets 403.
  "institution.admin-rhythm-units.get": {
    method: "GET",
    path: "/api/v1/institution/admin/input-rhythm",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-rhythm-unit.put": {
    method: "PUT",
    path: "/api/v1/institution/admin/input-rhythm",
    body: () => ({ unitId: null, enabled: false }),
    live: 403,
  },
  // FAK-15-SRV: a live session without a confirmed administrator role gets 403.
  "institution.admin-course-units.get": {
    method: "GET",
    path: "/api/v1/institution/admin/course-units?academicYear=2026%2F2027",
    body: () => undefined,
    live: 403,
  },
  "institution.admin-course-unit.put": {
    method: "PUT",
    path: `/api/v1/institution/admin/courses/${randomUUID()}/unit`,
    body: () => ({ unitId: null, runByUniversity: true }),
    live: 403,
  },
  // NF-A-NOVA-GODINA-SRV: a live session without a confirmed administrator role gets 403.
  "institution.admin-year-opening-preview.post": {
    path: "/api/v1/institution/admin/year-openings/preview",
    body: () => ({ academicYear: "2027/2028" }),
    live: 403,
  },
  "institution.admin-year-openings.post": {
    path: "/api/v1/institution/admin/year-openings",
    body: () => ({ academicYear: "2027/2028", sourceCourseIds: [randomUUID()] }),
    live: 403,
  },
  // A1-AUTOTIPKAC-ZASTAVICA: a live session that owns or reads no such work gets 404.
  "work.autotyper-flag.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/autotyper-flag",
    body: () => undefined,
    live: 404,
  },
  // IDE-F3-SRV-ZASTAVICE-PRAGOVI: a live session that reads no such work gets 404.
  "work.review-flags.get": {
    method: "GET",
    path: "/api/v1/works/izmisljeni-rad-0001/review-flags",
    body: () => undefined,
    live: 404,
  },
  // SRV-1109: a live session that teaches no such assignment gets 404.
  "teacher.merlin-roster.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/roster`,
    body: () => undefined,
    live: 404,
  },
  "teacher.merlin-roster-second.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/roster-v2`,
    body: () => undefined,
    live: 404,
  },
  "teacher.merlin-roster-csv.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/csv`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1110: a live session that teaches no such assignment gets 404.
  "teacher.merlin-packages.post": {
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/packages`,
    body: () => ({ requestKey: randomUUID() }),
    live: 404,
  },
  "teacher.merlin-package.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/packages/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.merlin-package-download.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/merlin/packages/${randomUUID()}/download`,
    body: () => undefined,
    live: 404,
  },
  // SRV-1204: no provider in production, so a live session reads ai_disabled
  // (200) and a conversation nobody owns 404.
  "student.assistant-request.post": {
    path: "/api/v1/student/assistant/requests",
    headers: { "idempotency-key": randomUUID() },
    body: () => ({
      assignmentId: randomUUID(),
      conversationId: null,
      purposeCatalogVersion: 1,
      purposeKey: "proofreading",
      paragraph: "Izmišljeni odlomak.",
    }),
    live: 200,
  },
  "student.assistant-conversation.get": {
    method: "GET",
    path: `/api/v1/student/assistant/conversations/${randomUUID()}`,
    body: () => undefined,
    live: 404,
  },
  // FUN-ASISTENT-POVRATNA-SRV: an assignment nobody is a student of is 404.
  // PROC-RAZGOVOR-SRV: a work nobody can reach is 404 before the provider.
  "work.interview-question-suggestions.post": {
    path: `/api/v1/works/${randomUUID()}/interview/question-suggestions`,
    body: () => undefined,
    live: 404,
  },
  "student.practice-feedback.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/practice-feedback`,
    headers: { "idempotency-key": randomUUID() },
    body: () => ({ paragraph: "Izmišljeni odlomak." }),
    live: 404,
  },
  // FUN-ASISTENT-POVRATNA-SRV2: an assignment nobody teaches is 404.
  "teacher.practice-feedback.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${randomUUID()}/practice-feedback`,
    body: () => undefined,
    live: 404,
  },
  "teacher.practice-feedback.put": {
    method: "PUT",
    path: `/api/v1/teacher/assignments/${randomUUID()}/practice-feedback`,
    body: () => ({ enabled: true }),
    live: 404,
  },
  "student.declaration.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration`,
    body: () => undefined,
    live: 404,
  },
  "student.declaration-conversations.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-conversations`,
    body: () => undefined,
    live: 404,
  },
  "student.declaration.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration`,
    body: () => ({}),
    live: 422,
  },
  "student.declaration-second.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-v2`,
    body: () => undefined,
    live: 404,
  },
  "student.declaration-second.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-v2`,
    body: () => ({}),
    live: 422,
  },
  "student.declaration-third.get": {
    method: "GET",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-v3`,
    body: () => undefined,
    live: 404,
  },
  "student.declaration-third.put": {
    method: "PUT",
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-v3`,
    body: () => ({}),
    live: 422,
  },
  "student.declaration-attachments.post": {
    path: `/api/v1/student/assignments/${randomUUID()}/declaration-attachments`,
    body: () => ({}),
    // A JSON body is not PDF or plain text (declaration-v1 §7.3, SRV-1213).
    live: 415,
  },
  "teacher.assignment-submissions.post": {
    path: "/api/v1/teacher/assignment-submissions",
    body: () => ({ assignmentIds: [ASSIGNMENT] }),
    live: 200,
  },
  "teacher.assignment-submissions-second.post": {
    path: "/api/v1/teacher/assignment-submissions-v2",
    body: () => ({ assignmentIds: [ASSIGNMENT] }),
    live: 200,
  },
  "teacher.mentorship-requests.get": {
    method: "GET",
    path: "/api/v1/teacher/mentorship-requests",
    body: () => undefined,
    live: 200,
  },
  "teacher.mentorship-request-decision.post": {
    path: "/api/v1/teacher/mentorship-requests/decision",
    body: () => ({ requestId: ASSIGNMENT, decision: "approve" }),
    live: 403,
  },
  // Ductus#2028 (w1119o): the live view of a work the account does not own
  // or teach is the same 404 as a missing one. GET carries the protocol, PUT
  // the precondition of a first write and the exact JCS bytes of a document.
  "live.document.get": {
    method: "GET",
    path: "/api/v1/live/izmisljeni-rad-uzivo",
    body: () => undefined,
    headers: { "ductus-protocol": "1" },
    live: 404,
  },
  "live.document.put": {
    method: "PUT",
    path: "/api/v1/live/izmisljeni-rad-uzivo",
    body: () => LIVE_DOCUMENT,
    headers: { "if-none-match": "*" },
    live: 404,
  },
  // Ductus#2028 (w1119o): the notice of an assignment the account is not
  // enrolled in is refused by acknowledge_notice (403) and nothing is recorded.
  "institution.acknowledgment.post": {
    path: `/api/v1/institution/assignments/${ASSIGNMENT}/acknowledgment`,
    body: () => ({ versionNo: 1, fingerprint: "0".repeat(64) }),
    live: 403,
  },
  // IDE-2FA-SRV: TOTP. The status of a live session is 200; an account that is no
  // confirmed teacher or administrator and holds no TOTP gets 403 everywhere else.
  "auth.second-factor.get": {
    method: "GET",
    path: "/api/v1/auth/second-factor",
    body: () => undefined,
    live: 200,
  },
  "auth.totp-enrolment.post": { path: "/api/v1/auth/totp/enrolment", body: () => ({}), live: 403 },
  "auth.totp-enrolment-confirm.post": {
    path: "/api/v1/auth/totp/enrolment/confirm",
    body: () => ({ code: "123456" }),
    live: 403,
  },
  "auth.totp-verify.post": {
    path: "/api/v1/auth/totp/verify",
    body: () => ({ code: "123456" }),
    live: 403,
  },
  "auth.totp-recovery.post": {
    path: "/api/v1/auth/totp/recovery",
    body: () => ({ code: "ABCD-EFGH-IJKL-MNOP" }),
    live: 403,
  },
  "auth.totp-recovery-codes.post": {
    path: "/api/v1/auth/totp/recovery-codes",
    body: () => ({}),
    live: 403,
  },
  // DAN-840-3f1: WebAuthn. A live challenge is 200; a registration without a
  // challenge is 400 (the ceremony refuses it); an assertion of a key the
  // account does not hold is 403. The old cookie's registration carries a
  // valid ceremony (T1), so its 401 comes from the database, not the check.
  "auth.webauthn-challenge.post": {
    path: "/api/v1/auth/webauthn/challenge",
    body: () => ({ purpose: "assertion" }),
    live: 200,
  },
  "auth.webauthn-registration.post": {
    path: "/api/v1/auth/webauthn/registration",
    body: () => ({ clientDataJSON: "AA", authenticatorData: "AA", credentialId: "AA" }),
    live: 400,
  },
  "auth.webauthn-assertion.post": {
    path: "/api/v1/auth/webauthn/assertion",
    body: () => ({
      clientDataJSON: "AA",
      authenticatorData: "AA",
      credentialId: "AA",
      signature: "AA",
    }),
    live: 403,
  },
  // SRV-13: the teacher's reads. An account without the teacher role reads
  // 404 from list_teacher_courses and "denied" from the access check.
  "teacher.courses.get": {
    method: "GET",
    path: "/api/v1/teacher/courses",
    body: () => undefined,
    live: 404,
  },
  "teacher.access.get": {
    method: "GET",
    path: "/api/v1/teacher/access",
    body: () => undefined,
    live: 200,
  },
  // SRV-14: a new assignment and a next version; no role and no course, so
  // a live session is 403 from each RPC and writes nothing.
  "institution.course-assignments.post": {
    path: `/api/v1/institution/courses/${COURSE}/assignments`,
    body: () => ({
      requestKey: randomUUID(),
      ...{
        title: "Izmišljeni zadatak",
        instructions: "Izmišljene upute.",
        workType: "essay",
        opensAt: "2026-11-01T08:00:00+01:00",
        dueAt: "2027-02-28T23:59:00+01:00",
        aiPolicy: "encouraged",
        aiPurposes: [],
        evidenceProfile: "basic",
        importAllowed: false,
        wordMin: null,
        wordMax: null,
      },
    }),
    live: 403,
  },
  "sources.lookup.post": {
    path: "/api/v1/sources/lookup",
    body: () => ({ kind: "doi", identifier: "10.99999/izmisljeni" }),
    live: 503,
  },
  "sources.lookup-url.post": {
    path: "/api/v1/sources/lookup-url",
    body: () => ({ url: "https://doi.org/10.99999/izmisljeni" }),
    live: 503,
  },
  "sources.search.post": {
    path: "/api/v1/sources/search",
    body: () => ({ query: "izmisljeni rad" }),
    live: 503,
  },
  "citations.verify-existence.get": {
    method: "GET",
    path: "/api/v1/citations/verify-existence?doi=10.99999%2Fizmisljeni",
    body: () => undefined,
    live: 503,
  },
  "citations.enrich.get": {
    method: "GET",
    path: "/api/v1/citations/enrich?doi=10.99999%2Fizmisljeni",
    body: () => undefined,
    live: 503,
  },
  "institution.assignment.get": {
    method: "GET",
    path: `/api/v1/institution/assignments/${ASSIGNMENT}`,
    body: () => undefined,
    live: 404,
  },
  "mentorship.assignment.get": {
    method: "GET",
    path: `/api/v1/mentorship-assignments/${ASSIGNMENT}`,
    body: () => undefined,
    live: 404,
  },
  "teacher.assignment-grade.get": {
    method: "GET",
    path: `/api/v1/teacher/assignments/${ASSIGNMENT}/grade`,
    body: () => undefined,
    live: 404,
  },
  "institution.assignment-versions.post": {
    path: `/api/v1/institution/assignments/${COURSE}/versions`,
    body: () => ({
      expectedVersion: 1,
      ...{
        title: "Izmišljeni zadatak",
        instructions: "Izmišljene upute.",
        workType: "essay",
        opensAt: "2026-11-01T08:00:00+01:00",
        dueAt: "2027-02-28T23:59:00+01:00",
        aiPolicy: "encouraged",
        aiPurposes: [],
        evidenceProfile: "basic",
        importAllowed: false,
        wordMin: null,
        wordMax: null,
      },
    }),
    live: 403,
  },
  // SRV-15: the seminar groups; not a teacher of any course, so 403.
  "institution.course-groups.post": {
    path: `/api/v1/institution/courses/${COURSE}/groups`,
    body: () => ({ name: "Izmišljena grupa" }),
    live: 403,
  },
  "institution.course-group-teachers.post": {
    path: `/api/v1/institution/groups/${COURSE}/teachers`,
    body: () => ({ teacherId: randomUUID() }),
    live: 403,
  },
  // Not of the course team nor an administrator: 403 from course_groups.
  "institution.course-groups.get": {
    method: "GET",
    path: `/api/v1/institution/courses/${COURSE}/groups`,
    body: () => undefined,
    live: 403,
  },
  // SRV-2001: the faculty rules; not an administrator, so 403.
  "institution.faculty-rules.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-rules",
    body: () => undefined,
    live: 403,
  },
  // SRV-ED-PRAVA-STUDENT: the faculty rules for a student; no student of an institution, so 404.
  "institution.faculty-rules.student.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-rules/student",
    body: () => undefined,
    live: 404,
  },
  // SRV-ED-ROK-FAKULTETA: the faculty's exam terms; not an administrator, so 403.
  "institution.faculty-exam-terms.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-exam-terms",
    body: () => undefined,
    live: 403,
  },
  "institution.faculty-exam-terms.post": {
    path: "/api/v1/institution/faculty-exam-terms",
    body: () => ({
      name: "Zimski ispitni rok",
      startsOn: "2027-01-25",
      sourceUrl: "https://fakultet.example.invalid/rokovi",
    }),
    live: 403,
  },
  "institution.faculty-exam-terms.delete": {
    method: "DELETE",
    path: "/api/v1/institution/faculty-exam-terms/00000000-0000-4000-8000-0000000e7001",
    body: () => undefined,
    live: 403,
  },
  // SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: the per-course Ductura rollout; not an administrator, so 403.
  "institution.course-rollouts.get": {
    method: "GET",
    path: "/api/v1/institution/course-rollouts",
    body: () => undefined,
    live: 403,
  },
  "institution.course-rollout.put": {
    method: "PUT",
    path: "/api/v1/institution/course-rollouts/00000000-0000-4000-8000-0000000c0101",
    body: () => ({ startsOn: "2027-02-01", endsOn: null, examTermId: null }),
    live: 403,
  },
  "institution.course-rollout.delete": {
    method: "DELETE",
    path: "/api/v1/institution/course-rollouts/00000000-0000-4000-8000-0000000c0101",
    body: () => undefined,
    live: 403,
  },
  // SRV-ROK-V2: exam terms v2; not an administrator (403) and no student of the institution (404).
  "institution.faculty-exam-terms.second.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-exam-terms-v2",
    body: () => undefined,
    live: 403,
  },
  "institution.faculty-exam-terms.second.post": {
    path: "/api/v1/institution/faculty-exam-terms-v2",
    body: () => ({
      name: "Zimski ispitni rok",
      startsOn: "2027-01-25",
      endsOn: "2027-02-19",
      kind: "regular",
      sourceUrl: "https://fakultet.example.invalid/rokovi",
    }),
    live: 403,
  },
  "institution.faculty-exam-terms.second.student.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-exam-terms-v2/student",
    body: () => undefined,
    live: 404,
  },
  // SRV-ROK-PRIJEDLOZI: exam term proposals; not an administrator, so 403.
  "institution.faculty-exam-term-proposals.get": {
    method: "GET",
    path: "/api/v1/institution/faculty-exam-term-proposals",
    body: () => undefined,
    live: 403,
  },
  "institution.faculty-exam-term-proposals.post": {
    path: "/api/v1/institution/faculty-exam-term-proposals",
    body: () => ({
      schema: "ductura-local-calendar-proposal/1",
      timezone: "Europe/Zagreb",
      faculties: [
        {
          key: "fak",
          name: "Izmišljeni fakultet",
          sourceUrl: "https://fakultet.example.invalid/rokovi",
        },
      ],
      terms: [
        {
          faculty: "fak",
          id: "fak-winter",
          name: "Zimski ispitni rok",
          startsOn: "2027-01-25",
          endsOn: "2027-02-19",
          kind: "regular",
          granularity: "period",
          sourceUrl: "https://fakultet.example.invalid/rokovi",
        },
      ],
      facultyKey: "fak",
      tool: "alat-rok-skupljac/1",
      sources: [
        {
          url: "https://fakultet.example.invalid/rokovi",
          sha256: "a1".repeat(32),
          fetchedAt: "2026-12-01T08:00:00.000Z",
        },
      ],
    }),
    live: 403,
  },
  "institution.faculty-exam-term-proposals.confirm.post": {
    path: "/api/v1/institution/faculty-exam-term-proposals/00000000-0000-4000-8000-0000000e7501/confirm",
    body: () => undefined,
    live: 403,
  },
  "institution.faculty-exam-term-proposals.reject.post": {
    path: "/api/v1/institution/faculty-exam-term-proposals/00000000-0000-4000-8000-0000000e7501/reject",
    body: () => undefined,
    live: 403,
  },
  // SRV-ADMIN-3: the faculty's assistant setting; not an administrator, so 403.
  "institution.assistant-setting.get": {
    method: "GET",
    path: "/api/v1/institution/assistant-setting",
    body: () => undefined,
    live: 403,
  },
  // IDE-2FA-SRV-NASTAVNIK: the teacher two-step setting; not an administrator, so 403.
  "institution.teacher-second-factor.get": {
    method: "GET",
    path: "/api/v1/institution/teacher-two-step",
    body: () => undefined,
    live: 403,
  },
  "institution.teacher-second-factor.put": {
    method: "PUT",
    path: "/api/v1/institution/teacher-two-step",
    body: () => ({ required: true }),
    live: 403,
  },
  // AI-RAZINE-FAKULTET-RUTE-SRV: the faculty's AI levels; the live account is no teacher
  // and no administrator, so 403.
  "institution.ai-levels.get": {
    method: "GET",
    path: "/api/v1/institution/ai-levels",
    body: () => undefined,
    live: 403,
  },
  "institution.ai-levels.post": {
    path: "/api/v1/institution/ai-levels",
    body: () => requestVector("institution.ai-levels.post", "created"),
    live: 403,
  },
  "institution.ai-level.put": {
    method: "PUT",
    path: "/api/v1/institution/ai-levels/encouraged",
    body: () => requestVector("institution.ai-level.put", "renamed"),
    live: 403,
  },
  "institution.ai-level-retire.post": {
    path: "/api/v1/institution/ai-levels/encouraged/retire",
    body: () => undefined,
    live: 403,
  },
  "institution.faculty-rules.post": {
    path: "/api/v1/institution/faculty-rules",
    body: () => ({
      workType: "essay",
      basedOnVersionNo: null,
      aiPolicy: "prohibited",
      aiPurposes: [],
      evidenceProfile: "basic",
      importAllowed: false,
    }),
    live: 403,
  },
  // SRV-USTANOVA-ZNAK: the display mark; a live session reads it (200 with every field
  // null), an unknown hash is 404 and a non-administrator's PUT is 403.
  "institution.branding.get": {
    method: "GET",
    path: "/api/v1/institution/branding",
    body: () => undefined,
    live: 200,
  },
  "institution.branding-logo.get": {
    method: "GET",
    path: `/api/v1/institution/branding/logo/${"0".repeat(64)}`,
    body: () => undefined,
    live: 404,
  },
  "institution.branding.put": {
    method: "PUT",
    path: "/api/v1/institution/branding",
    body: () => ({
      shortLabel: "DEMO",
      universityNameHr: null,
      universityNameEn: null,
      sourceUrl: null,
      permissionNote: null,
      logoMediaType: null,
      logoBase64: null,
    }),
    live: 403,
  },
  // SRV-1406: the rules of the institution; not an administrator, so 403.
  "institution.config.get": {
    method: "GET",
    path: "/api/v1/institution/config",
    body: () => undefined,
    live: 403,
  },
  "institution.config-versions.post": {
    path: "/api/v1/institution/config/versions",
    body: () => ({
      expectedVersion: 0,
      citationStyle: "fpzg",
      workLanguages: ["hr"],
      defaultWorkLanguage: "hr",
    }),
    live: 403,
  },
  // SRV-ASIST-LIMIT-ADMIN: the administrator's request limit; not an administrator, so 403.
  "institution.assistant-request-limit.get": {
    method: "GET",
    path: "/api/v1/institution/assistant/request-limit",
    body: () => undefined,
    live: 403,
  },
  "institution.assistant-request-limit.put": {
    method: "PUT",
    path: "/api/v1/institution/assistant/request-limit",
    body: () => ({ expectedVersion: 0, limit: 5 }),
    live: 403,
  },
  // SRV-12: the administrator's course; not an administrator, so 403.
  "institution.admin-courses.post": {
    path: "/api/v1/institution/admin/courses",
    body: () => ({
      name: "Izmišljeni kolegij",
      academicYear: "2026/2027",
      aiPolicy: "encouraged",
      holderId: randomUUID(),
      groups: [],
    }),
    live: 403,
  },
  // SRV-ADMIN-2: the administrator's roster import; not an administrator, so 403.
  "institution.roster-imports.post": {
    path: `/api/v1/institution/admin/courses/${COURSE}/roster-imports`,
    body: () => ({ source: "merlin", csv: "identifikator;ime;prezime\r\n" }),
    live: 403,
  },
  "institution.roster-import-confirm.post": {
    path: `/api/v1/institution/admin/roster-imports/${randomUUID()}/confirm`,
    body: () => ({}),
    live: 403,
  },
  // NF-A-UVOZ-NASTAVNIKA-SRV: the administrator's teacher import; not an administrator, so 403.
  "institution.teacher-imports.post": {
    path: "/api/v1/institution/admin/teacher-imports",
    body: () => ({ csv: "identifikator;ime;prezime\r\n" }),
    live: 403,
  },
  "institution.teacher-import-confirm.post": {
    path: `/api/v1/institution/admin/teacher-imports/${randomUUID()}/confirm`,
    body: () => ({}),
    live: 403,
  },
  "institution.teacher-import.get": {
    method: "GET",
    path: `/api/v1/institution/admin/teacher-imports/${randomUUID()}`,
    body: () => undefined,
    live: 403,
  },
  // SRV-V22-ISVU-POPIS: the trial ISVU source; not an administrator, so 403 (before the setting is read).
  "institution.isvu-courses.get": {
    method: "GET",
    path: "/api/v1/institution/admin/isvu/courses?academicYear=2026%2F2027",
    body: () => undefined,
    live: 403,
  },
  "institution.isvu-roster-imports.post": {
    path: `/api/v1/institution/admin/courses/${COURSE}/isvu-roster-imports`,
    body: () => ({ sourceCourseKey: "SYN-101" }),
    live: 403,
  },
  // NF-N-ISVU-OCJ-SRV: the teacher's export of grades to the trial source; a course the session does not know, so 404.
  "teacher.isvu-grades-preview.post": {
    path: `/api/v1/teacher/courses/${COURSE}/isvu-grades/preview`,
    body: () => ({
      sourceCourseKey: "SYN-101",
      grades: [{ studentId: randomUUID(), grade: 4 }],
    }),
    live: 404,
  },
  "teacher.isvu-grades-confirm.post": {
    path: `/api/v1/teacher/courses/${COURSE}/isvu-grades/${randomUUID()}/confirm`,
    body: () => ({ requestKey: randomUUID() }),
    live: 404,
  },
  // SRV-1304: the administrator's retention dry run; not an administrator, so 403.
  "institution.retention.get": {
    method: "GET",
    path: "/api/v1/institution/retention",
    body: () => undefined,
    live: 403,
  },
} as const;
type SessionRouteId = keyof typeof SESSION_ROUTES;
const SESSION_IDS = Object.keys(SESSION_ROUTES) as SessionRouteId[];

/** The route factories server/server.ts calls in its `routes` list, in order. */
const FACTORIES = [
  "createHealthRoute",
  "createReadyRoute",
  "createStatusRouteFor",
  "createClientContextRoute",
  "createClientErrorRoute",
  "createCspReportRoutes",
  "createEvidenceOpenRoute",
  "createStudentAssignmentWorkRouteFor",
  "createStudentMyAssignmentsRouteFor",
  "createStudentCoursePageRouteFor",
  "createTeacherCoursePassingRulesRoutesFor",
  "createCourseSyllabusRoutesFor",
  "createCourseWeeklyPlanRoutesFor",
  "createCourseAnnouncementsRoutesFor",
  "createMessagesRoutesFor",
  "createStudentAssignmentsProgressRouteFor",
  "createStudentArchiveRouteFor",
  "createWritingPaceRouteFor",
  "createStudentTaskPlanRoutesFor",
  "createStudentEnrollmentsRouteFor",
  "createStudentMaterialsRouteFor",
  "createStudentNotesRoutesFor",
  "createWorkSourceRoutesFor",
  "createWorkSourceBibliographyRoutesFor",
  "createWorkSourceCheckRouteFor",
  "createWorkSourceExistenceRouteFor",
  "createSourceNotebookRoutesFor",
  "createSourceCheckRoutesFor",
  "createSourceAnnotationRoutesFor",
  "createSourceProofRoutesFor",
  "createTextCheckConfigRoute",
  "createTeacherWorkRoutesFor",
  "createTeacherSubmittedVersionRoutesFor",
  "createWorkFileRoutesFor",
  "createOriginCompositionRoutesFor",
  "createAssistantMatchRoutesFor",
  "createReportExclusionRoutesFor",
  "createWorkSimilarityRoutesFor",
  "createLti13RoutesFor",
  "createAiTransferRoutesFor",
  "createInputRhythmRoutesFor",
  "createCourseAnalyticsRoutesFor",
  "createAutotyperFlagRouteFor",
  "createReviewFlagsRouteFor",
  "createRevisionRestoreRouteFor",
  "createParagraphRestoreRoutesFor",
  "createRevisionPointRouteFor",
  "createVersionNotesRoutesFor",
  "createEditingPlaceRoutesFor",
  "createReplayMomentsRoutesFor",
  "createWorkRecordStateRoutesFor",
  "createWorkRulesAtStartRoutesFor",
  "createFacultyThresholdRoutesFor",
  "createTeacherSecondFactorRoutesFor",
  "createAiLevelRoutesFor",
  "createTeacherSourceRoutesFor",
  "createTeacherWorkingCriteriaRoutesFor",
  "createTeacherPrivateNotesRoutesFor",
  "createTeacherStudioRoutesFor",
  "createStudentStudioRoutesFor",
  "createStudioExchangeRoutesFor",
  "createStudioAssessmentRoutesFor",
  "createTeacherReadingProgressRoutesFor",
  "createTeacherSubmissionVersionRoutesFor",
  "createTeacherConsultationMinutesRoutesFor",
  "createWorkRevisionDueRoutesFor",
  "createWorkRetentionRoutesFor",
  "createWorkConclusionRoutesFor",
  "createSourceLookupRoutesFor",
  "createSourceSearchRouteFor",
  "createCitationCheckRoutesFor",
  "createPublicVerificationRoutesFor",
  "createDownloadsManifestRoute",
  "createSettingsValuesPutRouteFor",
  "createSettingsReadRoutes",
  "createPersonalSettingsRoutesFor",
  "createInterfaceLocaleRoutesFor",
  "createProblemReportRouteFor",
  "createProblemReportsRouteFor",
  "createInstitutionCourseRoutesFor",
  "createEnrollmentCodeStateRouteFor",
  "createTeacherRoleRoutesFor",
  "createMentorshipTransferRoutesFor",
  "createPersonOffboardingRoutesFor",
  "createRoleExpiryRoutesFor",
  "createRoleEndsRoutesFor",
  "createStudyConfirmationRoutesFor",
  "createMentorSubstitutionRoutesFor",
  "createInstitutionAssignmentRoutesFor",
  "createAssignmentCurrentVersionRouteFor",
  "createMentorshipAssignmentRouteFor",
  "createAssignmentGradeRouteFor",
  "createInstitutionGroupRoutesFor",
  "createAdminCourseRouteFor",
  "createRosterImportRoutesFor",
  "createTeacherImportRoutesFor",
  "createIsvuSourceRoutesFor",
  "createLiveRoutesFor",
  "createCollaborationCommentsRouteFor",
  "createCommentConfirmationRouteFor",
  "createCommentCriterionRouteFor",
  "createCommentPlaceRouteFor",
  "createPlacedCommentRouteFor",
  "createRevisionRequestsRouteFor",
  "createRevisionSendRouteFor",
  "createWorkMessagesRoutesFor",
  "createDictationRouteFor",
  "createVoiceCommentsRoutesFor",
  "createMentorshipFollowRoutesFor",
  "createWorkPlanRoutesFor",
  "createSelfNoteSealedRoutesFor",
  "createNotificationsRoutesFor",
  "createInstitutionAnnouncementRoutesFor",
  "createNotificationsArchiveRoutesFor",
  "createCommentRoutesFor",
  "createTeacherNotesRoutesFor",
  "createTeacherDefenceQuestionsRoutesFor",
  "createWorkDefenceRoutesFor",
  "createStudioMentoringRoutesFor",
  "createDirectEditRoutesFor",
  "createSuggestionRoutesFor",
  "createImportRoutesFor",
  "createMilestoneVersionRoutesFor",
  "createCloudImportRoutesFor",
  "createGdocsRoutesFor",
  "createConsultationRecordRoutesFor",
  "createEventDisputeRoutesFor",
  "createEventExplanationRoutesFor",
  "createWorkMilestonesRoutesFor",
  "createMilestoneTemplateRoutesFor",
  "createAssignmentRubricRoutesFor",
  "createRubricVariantRoutesFor",
  "createAssignmentMilestonesRoutesFor",
  "createAssignmentCodeTestsRoutesFor",
  "createQuestionnaireRoutesFor",
  "createWorkRubricRoutesFor",
  "createChangeCriteriaRoutesFor",
  "createWorkTemplateRoutesFor",
  "createAssignmentTemplateRoutesFor",
  "createAssignmentTitlePageRoutesFor",
  "createAnonymousGradingRoutesFor",
  "createFormatRulesRoutesFor",
  "createWorkRulesRoutesFor",
  "createReturnForRevisionRoutesFor",
  "createAcknowledgmentRouteFor",
  "createWebAuthnRoutesFor",
  "createTotpRoutesFor",
  "createEvidenceCommitRouteFor",
  // ED-D-AITRANSFER-SRV: the same factory again, for evidence.commit-four.post.
  "createEvidenceCommitRouteFor",
  // PASTE-IZVOR-SRV: and once more, for evidence.commit-paste.post.
  "createEvidenceCommitRouteFor",
  "createEvidenceReplayRouteFor",
  "createEvidenceReplayAuthorsRouteFor",
  "createTeamChangesRouteFor",
  "createWorkVersionsRouteFor",
  "createWorkVersionsSecondRouteFor",
  "createWorkExportRouteFor",
  "createWorkExportWithUncitedRouteFor",
  "createWorkExportChoiceRouteFor",
  "createWorkExportCommentsRouteFor",
  "createWorkExportWithListsRouteFor",
  "createWorkExportWithAbbreviationsRouteFor",
  "createWorkExportWithAllListsRouteFor",
  "createWorkExportChapterRouteFor",
  "createWorkExportOdtRouteFor",
  "createWorkExportTextRouteFor",
  "createWorkExportRulesRouteFor",
  "createWorkPageShapeRouteFor",
  "createWorkCitationStyleRoutesFor",
  "createSheetCsvRouteFor",
  "createSheetXlsxRouteFor",
  "createVerifiedSheetXlsxRouteFor",
  "createWorkExportSlidesRouteFor",
  "createPortableRecordRouteFor",
  "createSignedPortableRecordRouteFor",
  "createEvidenceExportRouteFor",
  "createGradeRecordRouteFor",
  "createOwnReuseRouteFor",
  "createProcessPortfolioRouteFor",
  "createSubmissionPackageRoutesFor",
  "createWorkPdfRouteFor",
  "createWorkPdfWithUncitedRouteFor",
  "createWorkPdfChoiceRouteFor",
  "createRepositoryPackageRouteFor",
  "createRepositoryPackageSecondRouteFor",
  "createWorkVersionRouteFor",
  "createWorkCompareRouteFor",
  "createConsultationSlotRoutesFor",
  "createWorkInterviewRoutesFor",
  "createWorkInterviewPdfRouteFor",
  "createMentorshipRequestRoutesFor",
  "createMentorshipStudentRoutesFor",
  "createMentorshipConsultationRoutesFor",
  "createStudentWorkRoutesFor",
  "createKeyDatesRoutesFor",
  "createTeachingTeamRoutesFor",
  "createMentorNotesRoutesFor",
  "createMentorWorkingStyleRoutesFor",
  "createPracticeJournalRoutesFor",
  "createWorkTeamRoutesFor",
  "createPeerReviewRoutesFor",
  "createQualitativeCodesRoutesFor",
  "createThesisRoutesFor",
  "createThesisTopicRoutesFor",
  "createRepositoryDetailsRoutesFor",
  "createThesisCommitteeRoutesFor",
  "createThesisOverviewRoutesFor",
  "createAttachmentRoutesFor",
  "createResearchAttachmentRoutesFor",
  // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
  "createWorkDrawingRoutesFor",
  "createPushRoutesFor",
  "createSubmissionRouteFor",
  "createSubmissionRouteFor",
  "createSubmissionRouteFor",
  "createSubmissionRouteFor",
  "createDeclarationRequiredRoutesFor",
  "createProfileToolsRoutesFor",
  "createDeclarationQuestionRoutesFor",
  "createLateSubmissionRoutesFor",
  "createLateRuleRoutesFor",
  "createSourceRuleRoutesFor",
  "createSubmissionContentsRoutesFor",
  "createSubmissionReflectionRoutesFor",
  "createSubmissionReconstructionRoutesFor",
  "createCourseAssistantRoutesFor",
  "createQuestionnaireResponsesRoutesFor",
  "createQuestionnaireExportRoutesFor",
  "createQuestionnaireResultsRoutesFor",
  "createQualitativeMaterialsRoutesFor",
  "createQualitativeSegmentsRoutesFor",
  "createProcessSummaryRouteFor",
  "createProcessSummaryDetailsRouteFor",
  "createTeacherFastPathRouteFor",
  "createStudentSubmissionRoutesFor",
  "createReceiptPdfRoutesFor",
  "createStudentNoticeRouteFor",
  "createStudentAssignmentsRouteFor",
  "createStudentMentoredAssignmentsRouteFor",
  "createUpcomingDeadlinesRouteFor",
  "createTeacherDeadlineCalendarRouteFor",
  "createTeacherPendingSummaryRoutesFor",
  "createCalendarFeedRoutesFor",
  "createEvidenceLogRoutesFor",
  "createStudentAccessLogRouteFor",
  "createStudentWriteRoutesFor",
  "createMeRouteFor",
  "createStaffAffiliationRouteFor",
  "createIsvuSyncRouteFor",
  "createTeacherReadRoutesFor",
  "createTeacherSubmissionDetailRoutesFor",
  "createStatusExportRoutesFor",
  "createTeacherDeclarationRouteFor",
  "createTeacherDeclarationV2RouteFor",
  "createTeacherDeclarationV3RouteFor",
  "createTeacherDeclarationV4RouteFor",
  "createTeacherDeclarationConversationRouteFor",
  "createTeacherSubmissionNotesRouteFor",
  "createCourseAggregateRouteFor",
  "createPilotMetricsRouteFor",
  "createInstitutionUsageMetricsRouteFor",
  "createMentorWorkloadRouteFor",
  "createInstitutionReportsRouteFor",
  "createInstitutionUsageRouteFor",
  "createSessionsLiveRoutesFor",
  "createProfileSessionsRoutesFor",
  "createOpsEventsRouteFor",
  "createActionLogRoutesFor",
  "createOpsStatusRouteFor",
  "createOpsBackupsRouteFor",
  "createOpsApsSignInRoute",
  "createOpsCertificatesRouteFor",
  "createAnalysisRoutesFor",
  "createProblemReportInboxRoutesFor",
  "createOperatorProblemReportRoutesFor",
  "createAdminActionLogRouteFor",
  "createAdminActionLogPageRouteFor",
  "createAdminActionLogSecondPageRouteFor",
  "createWorkAccessTrailRouteFor",
  "createAccessListRoutesFor",
  "createInstitutionUsersRoutesFor",
  "createInstitutionAppointmentRoutesFor",
  "createNetworkToolsRoutesFor",
  "createInfrastructurePermissionRoutesFor",
  "createAppAdminRouteFor",
  "createFeedbackSnippetRoutesFor",
  "createTeacherEditorRoutesFor",
  "createRevisionPlanMarksRoutesFor",
  "createLektaFacultyRequestRoutesFor",
  "createLektaEditorRepairRoutesFor",
  "createInstitutionExitRoutesFor",
  "createOpsAlarmBoardRoutesFor",
  "createInstitutionOnboardingRoutesFor",
  "createOperatorActionRoutesFor",
  "createInfrastructureMetricsRouteFor",
  "createAppStateRoutesFor",
  "createRetentionRouteFor",
  "createFacultyRuleRoutesFor",
  "createFacultyExamTermRoutesFor",
  "createCourseRolloutRoutesFor",
  "createFacultyExamTermV2RoutesFor",
  "createFacultyExamTermProposalRoutesFor",
  "createMePinsRoutesFor",
  "createProfilePhotoRoutesFor",
  "createProfilePresenceRoutesFor",
  "createProfileAppearanceRoutesFor",
  "createProfileAwayRoutesFor",
  "createAddinLinkRoutesFor",
  "createAssistantSettingRouteFor",
  "createInstitutionConfigRoutesFor",
  "createInstitutionBrandingRoutesFor",
  "createWorkAccessRouteFor",
  "createTeacherRosterRoutesFor",
  "createInstitutionReadRoutesFor",
  "createDeadlineExtensionRoutesFor",
  "createAssessmentObjectionRoutesFor",
  "createLegalHoldRoutesFor",
  "createWithheldItemRoutesFor",
  "createWorkDeletionRoutesFor",
  "createInstitutionLegalAddendumRoutesFor",
  "createStudentDataExportRoutesFor",
  "createMyDataExportRoutesFor",
  "createStudentDeadlineHistoryRouteFor",
  "createSubmissionWithdrawalRoutesFor",
  "createAssignmentCopyRouteFor",
  "createCourseCopyRouteFor",
  "createCourseOpeningRoutesFor",
  "createCourseUnitRoutesFor",
  "createRhythmUnitRoutesFor",
  "createAiRecordRoutesFor",
  "createYearOpeningRoutesFor",
  "createMerlinRosterRoutesFor",
  "createMerlinPackageRoutesFor",
  "createTeacherSubmissionsBulkRoutesFor",
  "createAssistantRoutesFor",
  "createPracticeFeedbackRoutesFor",
  "createInterviewQuestionSuggestionRoutesFor",
  "createStudentConversationsRouteFor",
  "createStatementRoutesFor",
  "createTeacherMentorshipRequestRoutesFor",
  "createWorkAccommodationRoutesFor",
  "createInternalInstitutionRoutes",
  "createInternalOperatorSignInRoute",
  "createAuthRoutes",
  "routesOf",
];
const evidenceDeps = evidenceIngestDependencies(ENV, ROOT);
// LTI13-SRV: an invented registration and a key made here, so the routes reach the database.
const LTI13_CONFIG = lti13ConfigFrom(
  {
    DUCTURA_LTI13_PLATFORMS: JSON.stringify([
      {
        institution: "fak-a",
        issuer: "https://lms.example.invalid",
        clientId: "klijent-1",
        authorizationEndpoint: "https://lms.example.invalid/auth",
        jwksUri: "https://lms.example.invalid/jwks",
        tokenEndpoint: "https://lms.example.invalid/token",
        deploymentIds: ["postava-1"],
        aaiIdentityClaim: "ext_user_username",
      },
    ]),
    DUCTURA_LTI13_TOOL_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
    DUCTURA_LTI13_TOOL_KEY_ID: "alat-1",
  },
  "https://ductura.example.invalid",
);
const MOUNTED = [
  createHealthRoute({ health: databases.health, serverVersion: "0.1.0" }),
  // Public readiness; no session, so no 401 in its contract.
  createReadyRoute({
    check: async () => ({ ready: true, capabilities: {}, codes: {} }),
    draining: () => false,
  }),
  createStatusRouteFor(
    databases.main,
    async () => ({ ready: true, capabilities: {}, codes: {} }),
    () => false,
  ),
  createClientContextRoute(),
  createClientErrorRoute(),
  ...createCspReportRoutes(),
  createEvidenceOpenRoute(databases.main),
  createStudentAssignmentWorkRouteFor(databases.main),
  createStudentMyAssignmentsRouteFor(databases.main),
  createStudentCoursePageRouteFor(databases.main),
  ...createTeacherCoursePassingRulesRoutesFor(databases.main),
  ...createCourseSyllabusRoutesFor(databases.main),
  ...createCourseWeeklyPlanRoutesFor(databases.main, ENV, ROOT),
  ...createCourseAnnouncementsRoutesFor(databases.main),
  ...createMessagesRoutesFor(databases.main),
  createStudentAssignmentsProgressRouteFor(databases.main),
  createStudentArchiveRouteFor(databases.main),
  createWritingPaceRouteFor(databases.main),
  ...createStudentTaskPlanRoutesFor(databases.main),
  createStudentEnrollmentsRouteFor(databases.main),
  createStudentMaterialsRouteFor(databases.main),
  ...createStudentNotesRoutesFor(databases.main),
  ...createWorkSourceRoutesFor(databases.main),
  ...createWorkSourceBibliographyRoutesFor(databases.main),
  createWorkSourceCheckRouteFor(databases.main, process.env),
  createWorkSourceExistenceRouteFor(databases.main, process.env),
  ...createSourceNotebookRoutesFor(databases.main),
  ...createSourceCheckRoutesFor(databases.main, ENV),
  ...createSourceAnnotationRoutesFor(databases.main),
  ...createSourceProofRoutesFor(databases.main),
  createTextCheckConfigRoute(databases.main),
  ...createTeacherWorkRoutesFor(databases.main),
  ...createTeacherSubmittedVersionRoutesFor(databases.main),
  ...createWorkFileRoutesFor(databases.main),
  ...createOriginCompositionRoutesFor(databases.main),
  ...createAssistantMatchRoutesFor(databases.main),
  ...createReportExclusionRoutesFor(databases.main),
  ...createWorkSimilarityRoutesFor(databases.main, {}),
  ...createLti13RoutesFor(databases.main, { config: LTI13_CONFIG }),
  ...createAiTransferRoutesFor(databases.main),
  ...createInputRhythmRoutesFor(databases.main),
  ...createCourseAnalyticsRoutesFor(databases.main),
  createAutotyperFlagRouteFor(databases.main),
  createReviewFlagsRouteFor(databases.main),
  ...createFacultyThresholdRoutesFor(databases.main),
  ...createTeacherSecondFactorRoutesFor(databases.main),
  ...createAiLevelRoutesFor(databases.main),
  ...createTeacherSourceRoutesFor(databases.main),
  ...createTeacherWorkingCriteriaRoutesFor(databases.main),
  ...createTeacherPrivateNotesRoutesFor(databases.main),
  ...createTeacherStudioRoutesFor(databases.main),
  ...createStudentStudioRoutesFor(databases.main),
  ...createStudioExchangeRoutesFor(databases.main),
  ...createStudioAssessmentRoutesFor(databases.main),
  ...createTeacherReadingProgressRoutesFor(databases.main),
  ...createTeacherSubmissionVersionRoutesFor(databases.main),
  ...createTeacherConsultationMinutesRoutesFor(databases.main),
  ...createWorkRevisionDueRoutesFor(databases.main),
  ...createWorkRetentionRoutesFor(databases.main),
  ...createWorkConclusionRoutesFor(databases.main),
  ...createSourceLookupRoutesFor(databases.main, ENV),
  createSourceSearchRouteFor(databases.main, ENV),
  ...createCitationCheckRoutesFor(databases.main, ENV),
  ...createPublicVerificationRoutesFor(databases.main),
  createDownloadsManifestRoute(),
  createSettingsValuesPutRouteFor(databases.main, operatorTrail),
  ...createSettingsReadRoutes(databases.main),
  ...createPersonalSettingsRoutesFor(databases.main),
  ...createInterfaceLocaleRoutesFor(databases.main),
  createProblemReportRouteFor(databases.main),
  createProblemReportsRouteFor(databases.main),
  ...createInstitutionCourseRoutesFor(databases.main),
  createEnrollmentCodeStateRouteFor(databases.main),
  ...createTeacherRoleRoutesFor(databases.main),
  ...createMentorshipTransferRoutesFor(databases.main),
  ...createPersonOffboardingRoutesFor(databases.main),
  ...createRoleExpiryRoutesFor(databases.main),
  ...createRoleEndsRoutesFor(databases.main),
  ...createStudyConfirmationRoutesFor(databases.main),
  ...createMentorSubstitutionRoutesFor(databases.main),
  ...createInstitutionAssignmentRoutesFor(databases.main),
  createAssignmentCurrentVersionRouteFor(databases.main),
  createMentorshipAssignmentRouteFor(databases.main),
  createAssignmentGradeRouteFor(databases.main),
  ...createInstitutionGroupRoutesFor(databases.main),
  createAdminCourseRouteFor(databases.main),
  ...createRosterImportRoutesFor(databases.main),
  ...createTeacherImportRoutesFor(databases.main),
  ...createIsvuSourceRoutesFor(databases.main),
  ...createLiveRoutesFor(databases.main),
  createCollaborationCommentsRouteFor(databases.main),
  createCommentConfirmationRouteFor(databases.main),
  createCommentCriterionRouteFor(databases.main),
  createCommentPlaceRouteFor(databases.main),
  createPlacedCommentRouteFor(databases.main),
  createRevisionRequestsRouteFor(databases.main),
  createRevisionSendRouteFor(databases.main),
  ...createWorkMessagesRoutesFor(databases.main),
  // DIKTAT-GOVOR-SRV: turned on, so the session and the work are asked of the real
  // database; no request here reaches the recognition.
  createDictationRouteFor(
    databases.main,
    { DUCTURA_DICTATION_ENABLED: "1", DUCTURA_DICTATION_ORIGIN: "http://127.0.0.1:9" },
    () => Promise.reject(new Error("no recognition in this test")),
  ),
  ...createVoiceCommentsRoutesFor(databases.main),
  ...createMentorshipFollowRoutesFor(databases.main),
  ...createWorkPlanRoutesFor(databases.main),
  ...createSelfNoteSealedRoutesFor(databases.main),
  ...createNotificationsRoutesFor(databases.main),
  ...createInstitutionAnnouncementRoutesFor(databases.main),
  ...createNotificationsArchiveRoutesFor(databases.main),
  ...createCommentRoutesFor(databases.main, evidenceDeps),
  ...createTeacherNotesRoutesFor(databases.main),
  ...createTeacherDefenceQuestionsRoutesFor(databases.main),
  ...createWorkDefenceRoutesFor(databases.main),
  ...createStudioMentoringRoutesFor(databases.main),
  ...createDirectEditRoutesFor(databases.main),
  ...createSuggestionRoutesFor(databases.main),
  ...createImportRoutesFor(databases.main),
  ...createMilestoneVersionRoutesFor(databases.main),
  ...createCloudImportRoutesFor(databases.main, ENV, {
    fetch: () => Promise.reject(new Error("no provider in this test")),
    appOrigin: ORIGIN,
  }),
  ...createGdocsRoutesFor(databases.main, ENV, {
    fetch: () => Promise.reject(new Error("no provider in this test")),
    appOrigin: ORIGIN,
    store: createCloudSessionStore(),
  }),
  ...createConsultationRecordRoutesFor(databases.main),
  ...createEventDisputeRoutesFor(databases.main),
  ...createEventExplanationRoutesFor(databases.main),
  ...createWorkMilestonesRoutesFor(databases.main),
  ...createMilestoneTemplateRoutesFor(databases.main),
  ...createAssignmentRubricRoutesFor(databases.main),
  ...createRubricVariantRoutesFor(databases.main),
  ...createAssignmentMilestonesRoutesFor(databases.main),
  ...createAssignmentCodeTestsRoutesFor(databases.main),
  ...createQuestionnaireRoutesFor(databases.main),
  ...createWorkRubricRoutesFor(databases.main),
  ...createChangeCriteriaRoutesFor(databases.main),
  ...createWorkTemplateRoutesFor(databases.main),
  ...createAssignmentTemplateRoutesFor(databases.main),
  ...createAssignmentTitlePageRoutesFor(databases.main),
  ...createAnonymousGradingRoutesFor(databases.main),
  ...createFormatRulesRoutesFor(databases.main),
  ...createWorkRulesRoutesFor(databases.main),
  ...createReturnForRevisionRoutesFor(databases.main),
  createAcknowledgmentRouteFor(databases.main),
  ...createWebAuthnRoutesFor(databases.main, ORIGIN),
  // The TOTP writes go over this test's auth login (CI has no AUTH_DATABASE_URL), read
  // when called: the pool opens in beforeAll. An invented key; each refusal here comes
  // from the database before any secret is read.
  ...createTotpRoutesFor(
    {
      withActor: databases.main.withActor,
      totp: {
        ...createTotpAuth({
          query: ((...args: Parameters<pg.Pool["query"]>) =>
            auth.query(...args)) as pg.Pool["query"],
        }),
        status: databases.main.totp.status,
      },
    },
    { key: Buffer.alloc(32, 7) },
  ),
  createEvidenceCommitRouteFor(databases.main, evidenceDeps),
  createEvidenceCommitRouteFor(databases.main, evidenceDeps, true),
  createEvidenceCommitRouteFor(databases.main, evidenceDeps, true, true),
  createEvidenceReplayRouteFor(databases.main, evidenceDeps),
  createEvidenceReplayAuthorsRouteFor(databases.main, evidenceDeps),
  createTeamChangesRouteFor(databases.main, evidenceDeps),
  createWorkVersionsRouteFor(databases.main),
  createWorkVersionsSecondRouteFor(databases.main),
  createRevisionRestoreRouteFor(databases.main),
  ...createParagraphRestoreRoutesFor(databases.main),
  createRevisionPointRouteFor(databases.main),
  ...createVersionNotesRoutesFor(databases.main),
  ...createEditingPlaceRoutesFor(databases.main),
  ...createReplayMomentsRoutesFor(databases.main),
  ...createWorkRecordStateRoutesFor(databases.main),
  ...createWorkRulesAtStartRoutesFor(databases.main),
  createWorkExportRouteFor(databases.main),
  createWorkExportWithUncitedRouteFor(databases.main),
  createWorkExportChoiceRouteFor(databases.main),
  createWorkExportCommentsRouteFor(databases.main),
  createWorkExportWithListsRouteFor(databases.main),
  createWorkExportWithAbbreviationsRouteFor(databases.main),
  createWorkExportWithAllListsRouteFor(databases.main),
  createWorkExportChapterRouteFor(databases.main),
  createWorkExportOdtRouteFor(databases.main),
  createWorkExportTextRouteFor(databases.main),
  createWorkExportRulesRouteFor(databases.main),
  createWorkPageShapeRouteFor(databases.main),
  ...createWorkCitationStyleRoutesFor(databases.main),
  createSheetCsvRouteFor(databases.main),
  createSheetXlsxRouteFor(databases.main),
  createVerifiedSheetXlsxRouteFor(databases.main),
  createWorkExportSlidesRouteFor(databases.main, process.env, process.cwd()),
  createPortableRecordRouteFor(databases.main, ORIGIN),
  createSignedPortableRecordRouteFor(databases.main, ORIGIN, evidenceDeps.signer),
  createEvidenceExportRouteFor(databases.main, evidenceDeps, SERVER_VERSION),
  createGradeRecordRouteFor(databases.main),
  createOwnReuseRouteFor(databases.main, evidenceDeps),
  createProcessPortfolioRouteFor(databases.main, ORIGIN),
  ...createSubmissionPackageRoutesFor(databases.main, ORIGIN),
  createWorkPdfRouteFor(databases.main, undefined),
  createWorkPdfWithUncitedRouteFor(databases.main, undefined),
  createWorkPdfChoiceRouteFor(databases.main, undefined),
  createRepositoryPackageRouteFor(databases.main, undefined),
  createRepositoryPackageSecondRouteFor(databases.main, undefined),
  createWorkVersionRouteFor(databases.main, evidenceDeps),
  createWorkCompareRouteFor(databases.main, evidenceDeps),
  ...createConsultationSlotRoutesFor(databases.main),
  ...createWorkInterviewRoutesFor(databases.main),
  createWorkInterviewPdfRouteFor(databases.main),
  ...createMentorshipRequestRoutesFor(databases.main),
  ...createMentorshipStudentRoutesFor(databases.main),
  ...createMentorshipConsultationRoutesFor(databases.main),
  ...createStudentWorkRoutesFor(databases.main),
  ...createKeyDatesRoutesFor(databases.main),
  ...createTeachingTeamRoutesFor(databases.main),
  ...createMentorNotesRoutesFor(databases.main),
  ...createMentorWorkingStyleRoutesFor(databases.main),
  ...createPracticeJournalRoutesFor(databases.main),
  ...createWorkTeamRoutesFor(databases.main),
  ...createPeerReviewRoutesFor(databases.main),
  ...createQualitativeCodesRoutesFor(databases.main),
  ...createThesisRoutesFor(databases.main),
  ...createThesisTopicRoutesFor(databases.main),
  ...createRepositoryDetailsRoutesFor(databases.main),
  ...createThesisCommitteeRoutesFor(databases.main),
  ...createThesisOverviewRoutesFor(databases.main),
  ...createAttachmentRoutesFor(databases.main, ENV, ROOT),
  ...createResearchAttachmentRoutesFor(databases.main, ENV, ROOT),
  // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
  ...createWorkDrawingRoutesFor(databases.main, ENV, ROOT),
  ...createPushRoutesFor(databases.main, ENV),
  createSubmissionRouteFor(databases.main, evidenceDeps),
  createSubmissionRouteFor(databases.main, evidenceDeps, 2),
  createSubmissionRouteFor(databases.main, evidenceDeps, 3),
  createSubmissionRouteFor(databases.main, evidenceDeps, 4),
  ...createDeclarationRequiredRoutesFor(databases.main),
  ...createProfileToolsRoutesFor(databases.main),
  ...createDeclarationQuestionRoutesFor(databases.main),
  ...createLateSubmissionRoutesFor(databases.main),
  ...createLateRuleRoutesFor(databases.main),
  ...createSourceRuleRoutesFor(databases.main),
  ...createSubmissionContentsRoutesFor(databases.main),
  ...createSubmissionReflectionRoutesFor(databases.main),
  ...createSubmissionReconstructionRoutesFor(databases.main),
  ...createCourseAssistantRoutesFor(databases.main),
  ...createQuestionnaireResponsesRoutesFor(databases.main),
  ...createQuestionnaireExportRoutesFor(databases.main),
  ...createQuestionnaireResultsRoutesFor(databases.main),
  ...createQualitativeMaterialsRoutesFor(databases.main),
  ...createQualitativeSegmentsRoutesFor(databases.main),
  createProcessSummaryRouteFor(databases.main, evidenceDeps, ENV),
  createProcessSummaryDetailsRouteFor(databases.main, evidenceDeps, ENV),
  createTeacherFastPathRouteFor(databases.main, evidenceDeps, ENV),
  ...createStudentSubmissionRoutesFor(databases.main),
  ...createReceiptPdfRoutesFor(databases.main, ORIGIN),
  createStudentNoticeRouteFor(databases.main),
  createStudentAssignmentsRouteFor(databases.main),
  createStudentMentoredAssignmentsRouteFor(databases.main),
  createUpcomingDeadlinesRouteFor(databases.main),
  createTeacherDeadlineCalendarRouteFor(databases.main),
  ...createTeacherPendingSummaryRoutesFor(databases.main),
  ...createCalendarFeedRoutesFor(databases.main),
  ...createEvidenceLogRoutesFor(databases.main, evidenceDeps),
  createStudentAccessLogRouteFor(databases.main),
  ...createStudentWriteRoutesFor(databases.main),
  createMeRouteFor(databases.main),
  createStaffAffiliationRouteFor(databases.main),
  createIsvuSyncRouteFor(databases.main),
  ...createTeacherReadRoutesFor(databases.main),
  ...createTeacherSubmissionDetailRoutesFor(databases.main),
  ...createStatusExportRoutesFor(databases.main),
  createTeacherDeclarationRouteFor(databases.main),
  createTeacherDeclarationV2RouteFor(databases.main),
  createTeacherDeclarationV3RouteFor(databases.main),
  createTeacherDeclarationV4RouteFor(databases.main),
  createTeacherDeclarationConversationRouteFor(databases.main),
  createTeacherSubmissionNotesRouteFor(databases.main),
  createCourseAggregateRouteFor(databases.main),
  createPilotMetricsRouteFor(databases.main),
  createInstitutionUsageMetricsRouteFor(databases.main),
  createMentorWorkloadRouteFor(databases.main),
  createInstitutionReportsRouteFor(databases.main),
  createInstitutionUsageRouteFor(databases.main),
  ...createSessionsLiveRoutesFor(databases.main),
  ...createProfileSessionsRoutesFor(databases.main),
  // DAN-843-2: an empty log instead of the reader login, which this file has
  // not; the session is still asked of the real main database.
  createOpsEventsRouteFor({ operatorLog: async () => [] }, databases.main),
  // KONZ-CITANJE-SRV: no logs reader login here either; an empty logs stub.
  ...createActionLogRoutesFor(databases.main, { actionLog: async () => ({ rows: [] }) }),
  createOpsStatusRouteFor(databases.main, {
    serverVersion: "0.0.0",
    release: { tag: null, commit: null, builtAt: null },
  }),
  // NF-O-KOPIJE-SRV: no journal file is named here, so a live session is 404.
  createOpsBackupsRouteFor(databases.main, {}),
  createOpsApsSignInRoute({ env: ENV }),
  createOpsCertificatesRouteFor(databases.main, null, { network: NO_NETWORK }),
  ...createAnalysisRoutesFor(databases.main, { enabled: true }),
  ...createProblemReportInboxRoutesFor(databases.main),
  // NF-O-PRIJAVE-SRV: the session is asked of the real database.
  ...createOperatorProblemReportRoutesFor(databases.main),
  createAdminActionLogRouteFor(databases.main),
  createAdminActionLogPageRouteFor(databases.main),
  createAdminActionLogSecondPageRouteFor(databases.main),
  createWorkAccessTrailRouteFor(databases.main),
  ...createAccessListRoutesFor(databases.main),
  ...createInstitutionUsersRoutesFor(databases.main),
  ...createInstitutionAppointmentRoutesFor(databases.main),
  // MI-ALATI-SRV: no cache to clear here; the session is asked of the real database.
  ...createNetworkToolsRoutesFor(databases.main, { health: databases.health, caches: [] }),
  // SRV-DOPUSTENJE-INFRA: no log here; the session is asked of the real database.
  ...createInfrastructurePermissionRoutesFor(databases.main),
  // PRAVO-IZVOZ-USTANOVA: the session is asked of the real database; the exit
  // directory of the test lets the run reach it (no run starts: no operator).
  ...createInstitutionExitRoutesFor(databases.main, { NODE_ENV: "test" }, process.cwd()),
  createAppAdminRouteFor(databases.main),
  ...createFeedbackSnippetRoutesFor(databases.main),
  ...createTeacherEditorRoutesFor(databases.main),
  ...createRevisionPlanMarksRoutesFor(databases.main),
  ...createLektaFacultyRequestRoutesFor(databases.main),
  ...createLektaEditorRepairRoutesFor(databases.main),
  // NF-O-ALARMI-SRV: the session is asked of the real database.
  ...createOpsAlarmBoardRoutesFor(databases.main, { trail: operatorTrail }),
  // NF-O-USTANOVE-SRV: step 8 refuses the operator routes; the session is asked of the real database.
  ...createInstitutionOnboardingRoutesFor(databases.main, {
    trail: operatorTrail,
    issuer: onboardingIssuer(ENV),
  }),
  // NF-O-DNEVNIK-SRV: the session is asked of the real database.
  ...createOperatorActionRoutesFor(databases.main),
  // SRV-INFRA-METRIKE: no sampler here; the session is asked of the real database.
  createInfrastructureMetricsRouteFor(databases.main, { health: databases.health }),
  // SRV-STANJE-APP: the public read has no 401; the two operator routes do.
  ...createAppStateRoutesFor(databases.main, { trail: operatorTrail }),
  createRetentionRouteFor(databases.main),
  ...createFacultyRuleRoutesFor(databases.main),
  ...createFacultyExamTermRoutesFor(databases.main),
  ...createFacultyExamTermV2RoutesFor(databases.main),
  ...createFacultyExamTermProposalRoutesFor(databases.main),
  ...createCourseRolloutRoutesFor(databases.main),
  ...createMePinsRoutesFor(databases.main),
  ...createProfilePhotoRoutesFor(databases.main),
  ...createProfilePresenceRoutesFor(databases.main),
  ...createProfileAppearanceRoutesFor(databases.main),
  ...createProfileAwayRoutesFor(databases.main),
  // PROC-DODATAK-SRV: on, as in local, CI and staging builds.
  ...createAddinLinkRoutesFor(databases.main, { enabled: true }),
  createAssistantSettingRouteFor(databases.main),
  ...createInstitutionConfigRoutesFor(databases.main),
  ...createInstitutionBrandingRoutesFor(databases.main),
  createWorkAccessRouteFor(databases.main),
  ...createTeacherRosterRoutesFor(databases.main),
  ...createInstitutionReadRoutesFor(databases.main),
  ...createDeadlineExtensionRoutesFor(databases.main),
  ...createAssessmentObjectionRoutesFor(databases.main),
  ...createLegalHoldRoutesFor(databases.main),
  ...createWithheldItemRoutesFor(databases.main),
  ...createWorkDeletionRoutesFor(databases.main),
  ...createInstitutionLegalAddendumRoutesFor(databases, operatorTrail),
  ...createStudentDataExportRoutesFor(databases.main, ENV, ROOT),
  ...createMyDataExportRoutesFor(databases.main),
  ...createSubmissionWithdrawalRoutesFor(databases.main, evidenceDeps),
  createStudentDeadlineHistoryRouteFor(databases.main),
  createAssignmentCopyRouteFor(databases.main),
  createCourseCopyRouteFor(databases.main),
  ...createCourseOpeningRoutesFor(databases.main),
  ...createCourseUnitRoutesFor(databases.main),
  ...createRhythmUnitRoutesFor(databases.main),
  ...createAiRecordRoutesFor(databases.main),
  ...createYearOpeningRoutesFor(databases.main),
  ...createMerlinRosterRoutesFor(databases.main),
  ...createMerlinPackageRoutesFor(databases.main),
  ...createTeacherSubmissionsBulkRoutesFor(databases.main, ORIGIN),
  ...createAssistantRoutesFor(databases.main),
  ...createPracticeFeedbackRoutesFor(databases.main),
  ...createInterviewQuestionSuggestionRoutesFor(databases.main),
  createStudentConversationsRouteFor(databases.main),
  ...createStatementRoutesFor(databases.main),
  ...createTeacherMentorshipRequestRoutesFor(databases.main),
  ...createWorkAccommodationRoutesFor(databases.main),
  ...createInternalInstitutionRoutes({ env: ENV }),
  createInternalOperatorSignInRoute({ env: ENV }),
  ...createAuthRoutes(ENV),
  ...routesOf(AREA_NAMES),
];

let accounts = 0;
/** A fresh account (at most five live sessions each) and `count` of its sessions. */
async function signIn(count: number): Promise<string[]> {
  accounts += 1;
  const tokens: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const { token, tokenHash } = newSessionToken();
    const opened = await createOpenSession(auth)({
      issuer,
      subject: `sub-loc-${accounts}`,
      uniqueId: `osoba${accounts}@${homeOrg}`,
      homeOrg,
      teacherEligible: false,
      tokenHash,
    });
    if (!opened.ok) throw new Error(`openSession refused: ${opened.reason}`);
    tokens.push(token);
  }
  return tokens;
}

function post(
  path: string,
  token: string,
  body?: unknown,
  method = "POST",
  extra: Readonly<Record<string, string>> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    cookie: `__Host-ductus_session=${token}`,
    ...extra,
  };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    headers["ductus-protocol"] = "1";
  }
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers,
    redirect: "manual",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const call = (id: SessionRouteId, token: string, body?: unknown) => {
  const route: {
    path: string;
    body: () => unknown;
    method?: string;
    headers?: Readonly<Record<string, string>>;
    form?: () => FormData;
    pathFor?: (token: string) => string;
  } = SESSION_ROUTES[id];
  // A multipart route (SRV-1102): fetch writes the form and its content type.
  if (route.form !== undefined)
    return fetch(`http://127.0.0.1:${server.port}${route.path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        cookie: `__Host-ductus_session=${token}`,
      },
      body: route.form(),
    });
  const path = route.pathFor?.(token) ?? route.path;
  return post(path, token, body ?? route.body(), route.method, route.headers);
};

const LOCALE = "/api/v1/profile/interface-locale";
/** The saved interface language of a session's account, read as the admin. */
const savedLocale = async (token: string) =>
  (
    await admin.query<{ locale: string }>(
      `SELECT p.interface_locale AS locale FROM identity.user_preference p
         JOIN identity.session s ON s.user_id = p.user_id
        WHERE s.token_hash = sha256(convert_to($1, 'UTF8'))`,
      [token],
    )
  ).rows.map((row) => row.locale);

/** How many problem reports a session's account has stored, read as the admin. */
const storedReports = async (token: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM identity.problem_report r
           JOIN identity.session s ON s.user_id = r.user_id
          WHERE s.token_hash = sha256(convert_to($1, 'UTF8'))`,
        [token],
      )
    ).rows[0]?.n,
  );

const sessionEnd = async (token: string) =>
  (
    await admin.query<{ reason: string | null; closedAt: Date | null }>(
      `SELECT close_reason AS reason, closed_at AS "closedAt" FROM identity.session
        WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [token],
    )
  ).rows[0];

/** The routes in order, in four parts, so no test comes near its time limit as routes are added. */
const PART_SIZE = Math.ceil(SESSION_IDS.length / 4);
const SESSION_PARTS = [0, 1, 2, 3].map((n) => ({
  part: n + 1,
  ids: SESSION_IDS.slice(n * PART_SIZE, (n + 1) * PART_SIZE),
}));

/** The routes that store a problem report of the session's account. */
const REPORTING: ReadonlySet<SessionRouteId> = new Set([
  "support.problem-report.post",
  "support.problem-reports.post",
]);

async function expectLive(
  token: string,
  ids: readonly SessionRouteId[] = SESSION_IDS,
): Promise<void> {
  for (const id of ids)
    expect([id, (await call(id, token)).status]).toEqual([id, SESSION_ROUTES[id].live]);
}

async function expectSignedOut(answer: Response): Promise<void> {
  expect(answer.status).toBe(303);
  expect(answer.headers.getSetCookie()).toEqual([
    expect.stringMatching(/^__Host-ductus_session=;/u),
    // INT-20b: the sign-out mark (F4S-19: 12 h) that makes the next login ask again.
    "__Secure-ductus_signed_out=1; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=43200",
    // INT-20e: a login attempt started before the sign-out is dropped with it.
    "__Host-ductus_login=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
  ]);
}

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await admin.query(`DROP ROLE IF EXISTS ${AUTH_LOGIN}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_auth', $1::text, $2::text) AS ddl",
    [AUTH_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await admin.query(
    "INSERT INTO identity.institution (id, slug, aai_home_org) VALUES ($1, $2, $3)",
    [institution, `it-loc-${suffix}`, homeOrg],
  );
  await admin.query(
    "INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES ($1, $2)",
    [institution, issuer],
  );
  const url = new URL(ADMIN_URL);
  url.username = AUTH_LOGIN;
  url.password = password;
  auth = new pg.Pool({ connectionString: url.href, max: 2 });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    // Step 8 lists every account with a confirmed second factor: the operator
    // list itself is tested in server/http (operator-policy-layer, SRV-1906).
    layers: createLayers({
      expectedOrigin: ORIGIN,
      operators: async () => "listed",
      secondFactor: async () => "confirmed",
      // The test sends one session token to every route twice (live, then old),
      // which is near the per-account limit of 300 a minute and grows with each
      // route; the limit is tested in server/http/rate-limit.integration.test.ts.
      rateLimiter: { check: () => ({ allowed: true, limitClass: "default" }) },
    }),
    databases,
    routes: MOUNTED,
  });
});

afterAll(async () => {
  await server?.close();
  await databases.close();
  await auth?.end();
  // The material kept through student.qual-materials.post refers to its owner.
  await admin.query("DELETE FROM institution.qual_material WHERE institution_id = $1", [
    institution,
  ]);
  // The live session of student.qual-codes.post made a code of its own: it refers to user_account too.
  await admin.query("DELETE FROM institution.qual_code WHERE institution_id = $1", [institution]);
  // The live session of student.data-exports.post recorded an own export, which refers to
  // user_account; the table refuses every removal by trigger, so it goes with triggers off.
  await admin.query(
    `BEGIN; SET LOCAL session_replication_role = replica;
     DELETE FROM app.student_data_export WHERE institution_id = '${institution}'::uuid; COMMIT;`,
  );
  // The live session of profile.my-data-exports.post recorded a download of its own data; the
  // table refuses every removal by trigger too.
  await admin.query(
    `BEGIN; SET LOCAL session_replication_role = replica;
     DELETE FROM app.my_data_export WHERE institution_id = '${institution}'::uuid; COMMIT;`,
  );
  // The live session of push.preferences.put saved its switches (SRV-PUSH): they refer to
  // user_account, as do a subscription and a queued push, so they go first.
  for (const table of ["push_delivery", "push_subscription", "push_preference"]) {
    await admin.query(`DELETE FROM institution.${table} WHERE institution_id = $1`, [institution]);
  }
  // user_preference, problem_report and user_pins refer to user_account, so they go first.
  for (const table of [
    "user_preference",
    "user_pins",
    "user_presence",
    "user_appearance",
    "user_away",
    "problem_report",
    "person_name",
    "teacher_eligibility",
    "session",
    "user_account",
  ]) {
    await admin.query(`DELETE FROM identity.${table} WHERE institution_id = $1`, [institution]);
  }
  await admin.query("DELETE FROM identity.institution_issuer WHERE institution_id = $1", [
    institution,
  ]);
  await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  await admin.query(`DROP ROLE IF EXISTS ${AUTH_LOGIN}`);
  await admin.end();
  vi.restoreAllMocks();
});

describe("the old session cookie after logout, over real PostgreSQL", () => {
  it("T5: the tested routes are every mounted route whose contract has a 401", () => {
    const entry = readFileSync(join(ROOT, "server/server.ts"), "utf8");
    const list = /\broutes:\s*\[([\s\S]*?)\n\s*\],/u.exec(entry)?.[1] ?? "";
    const code = list.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "");
    expect([...code.matchAll(/\b(create\w+|routesOf)\(/gu)].map((m) => m[1])).toEqual(FACTORIES);
    // The server-to-server routes of Aplication_server read no cookie: their
    // 401 is a missing or wrong bearer token, so an old cookie cannot reach them.
    const internal = (r: (typeof MOUNTED)[number]) =>
      r.contract.path.startsWith(INTERNAL_PATH_PREFIX);
    expect(MOUNTED.filter(internal).map((r) => r.contract.id)).toEqual([
      "internal.institutions.post",
      "internal.institution.get",
      "internal.operator-sign-in.post",
    ]);
    // The add-in's records route (PROC-DODATAK-SRV) reads no cookie either: its 401 is a
    // missing, wrong or revoked link token.
    const addin = (r: (typeof MOUNTED)[number]) =>
      ADDIN_ROUTES.has(`${r.contract.method} ${r.contract.path}`);
    expect(MOUNTED.filter(addin).map((r) => r.contract.id)).toEqual([
      "addin.pair.post",
      "addin.records.post",
    ]);
    const with401 = MOUNTED.filter(
      (r) => !internal(r) && !addin(r) && r.contract.errors.some((e) => e.status === 401),
    );
    expect(with401.map((r) => r.contract.id).sort()).toEqual([...SESSION_IDS].sort());
    // T0, T1 run the routes in parts: together they are every route, each once.
    expect(SESSION_PARTS.flatMap(({ ids }) => ids)).toEqual(SESSION_IDS);
  });

  it.each(SESSION_PARTS)(
    "T0, T1: live before logout, then 401 of each route's contract with the old cookie, part $part",
    async ({ ids }) => {
      const [token = ""] = await signIn(1);
      await expectLive(token, ids);
      // What the live session wrote: the language and one report by each route that submits one.
      const locale = ids.includes("profile.interface-locale.post") ? ["en"] : [];
      const reports = ids.filter((id) => REPORTING.has(id)).length;
      // A registration ceremony of this session, signed before logout and sent after it.
      const issued = await post("/api/v1/auth/webauthn/challenge", token, {
        purpose: "registration",
      });
      const { challenge } = (await issued.json()) as { challenge: string };
      const made = createSoftwareAuthenticator({
        rpId: new URL(ORIGIN).hostname,
        origin: ORIGIN,
      }).register(Buffer.from(challenge, "base64url"));
      const registration = {
        clientDataJSON: made.clientDataJSON.toString("base64url"),
        authenticatorData: made.authenticatorData.toString("base64url"),
        credentialId: made.credentialId.toString("base64url"),
      };
      await expectSignedOut(await post("/api/v1/auth/logout", token));
      expect(await sessionEnd(token)).toMatchObject({ reason: "logout" });
      expect(await savedLocale(token)).toEqual(locale);
      expect(await storedReports(token)).toBe(reports);
      for (const id of ids) {
        const answer = await call(
          id,
          token,
          id === "profile.interface-locale.post"
            ? { locale: "hr" }
            : id === "auth.webauthn-registration.post"
              ? registration
              : undefined,
        );
        const body: unknown = await answer.json();
        const old =
          id.startsWith("settings.") ||
          id.startsWith("profile.") ||
          id === "support.problem-report.post" ||
          id === "support.problem-reports.post" ||
          id === "support.problem-reports.get" ||
          id === "support.problem-report-status.post" ||
          id === "support.problem-report-escalations.post" ||
          id === "support.my-problem-reports.get" ||
          id === "support.network-tools.get" ||
          id === "support.network-tool-runs.post" ||
          id === "infrastructure.permission.get" ||
          // APP-ADMIN-PRIJAVA: the problem body, like the holder's check above.
          id === "app-admin.me.get" ||
          // SRV-LEKTA-ZAHTJEV-USTANOVE: both waiting-list routes answer the problem body.
          id === "app-admin.lekta-faculty-requests.get" ||
          // LM-POPRAVI-SRV: the list and the change answer the problem body too.
          id.startsWith("app-admin.lekta-editor-repair.") ||
          id.startsWith("lekta.") ||
          id === "platform.service-notices.get" ||
          id === "infrastructure.metrics.get" ||
          id === "sources.lookup.post" ||
          id === "sources.lookup-url.post" ||
          id === "sources.search.post" ||
          id.startsWith("citations.") ||
          id === "course.aggregate.get" ||
          id.startsWith("analysis.") ||
          id.startsWith("institution.") ||
          id.startsWith("teacher.") ||
          id.startsWith("notifications.") ||
          id.startsWith("live.") ||
          id.startsWith("collaboration.") ||
          id.startsWith("projection.") ||
          id.startsWith("student.") ||
          id.startsWith("student-work.") ||
          id.startsWith("work.") ||
          id.startsWith("cloud-imports.") ||
          id.startsWith("gdocs.") ||
          id.startsWith("push.") ||
          id.startsWith("mentorship.") ||
          id.startsWith("practice.") ||
          id.startsWith("peer-review.") ||
          id.startsWith("auth.webauthn-") ||
          // IDE-2FA-SRV-RUTE: the second factor routes answer the problem body, as WebAuthn does.
          id.startsWith("auth.second-factor.") ||
          id.startsWith("auth.totp-") ||
          id.startsWith("me.pins.") ||
          id.startsWith("me.profile-photo") ||
          id.startsWith("profile.presence.") ||
          id.startsWith("profile.appearance.") ||
          id.startsWith("profile.away.") ||
          // NF-KOL-TJEDNI-SRV: the download of a weekly plan file answers the problem body.
          id.startsWith("course.") ||
          // EVID-KLIJENT-PROVJERA-SRV: the log routes answer the problem body, not the
          // {status} body the two older evidence routes keep.
          id.startsWith("evidence.log-") ||
          // PORUKE-SRV: the conversation routes answer the problem body.
          id.startsWith("messages.") ||
          // LTI13-SRV: the signed-in LTI routes answer the problem body.
          id.startsWith("lti.")
            ? expect.objectContaining({ code: "unauthorized" })
            : id.startsWith("ops.")
              ? expect.objectContaining({ code: "unauthenticated" })
              : EVIDENCE_401;
        expect([id, answer.status, body]).toEqual([id, 401, old]);
        const spec = MOUNTED.find((r) => r.contract.id === id)?.contract.errors.find(
          (e) => e.status === 401,
        );
        expect(Value.Check(spec?.body as never, body)).toBe(true);
      }
      expect(await savedLocale(token)).toEqual(locale);
      // Only the reports submitted with the live session were written.
      expect(await storedReports(token)).toBe(reports);
    },
  );

  it("the owner submitted-round route rejects a logged-out session", async () => {
    const [token = ""] = await signIn(1);
    expect((await call("work.submitted-round.get", token)).status).toBe(404);
    await expectSignedOut(await post("/api/v1/auth/logout", token));
    const answer = await call("work.submitted-round.get", token);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toMatchObject({ code: "unauthorized" });
  });

  it("the interface language: POST en, then GET en for the same session; another gets null", async () => {
    const [token = ""] = await signIn(1);
    const [other = ""] = await signIn(1);
    const saved = await post(LOCALE, token, { locale: "en" });
    expect([saved.status, await saved.json()]).toEqual([200, { locale: "en" }]);
    const read = await post(LOCALE, token, undefined, "GET");
    expect([read.status, await read.json()]).toEqual([200, { locale: "en" }]);
    const elsewhere = await post(LOCALE, other, undefined, "GET");
    expect([elsewhere.status, await elsewhere.json()]).toEqual([200, { locale: null }]);
    expect(await savedLocale(other)).toEqual([]);
  });

  it("T2, T4: logout again with the old cookie changes nothing; the other session lives", async () => {
    const [old = "", other = ""] = await signIn(2);
    await expectSignedOut(await post("/api/v1/auth/logout", old));
    const before = await sessionEnd(old);
    await expectSignedOut(await post("/api/v1/auth/logout", old));
    expect(await sessionEnd(old)).toEqual(before);
    expect(await sessionEnd(other)).toMatchObject({ closedAt: null });
    await expectLive(other);
  });

  it("T3: logout-all with the old cookie signs no other device out", async () => {
    const [old = "", other = ""] = await signIn(2);
    await expectSignedOut(await post("/api/v1/auth/logout", old));
    await expectSignedOut(await post("/api/v1/auth/logout-all", old));
    expect(await sessionEnd(old)).toMatchObject({ reason: "logout" });
    expect(await sessionEnd(other)).toMatchObject({ closedAt: null, reason: null });
    await expectLive(other);
  });
});
