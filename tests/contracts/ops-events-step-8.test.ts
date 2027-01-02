// DAN-843-1b (Ductus#2028 c.6981773723): every ops.events.get vector is a
// request and an answer the real server can give, not only a match of the
// schema. A cross-area test (docs/server-map.md §2): contracts may not import
// http, traffic or log.
// - Every request goes through the real step 8 (server/http
//   operatorPolicyLayer; review on ductura/server#320 at fc6432b): a cookie
//   step 8 cannot read would make 200, 403, 422 and 503 unreachable.
// - Every row of the page vector is a record the writer's catalog lets in,
//   as operator_log masks it; a traffic.request row is what
//   createTrafficRecorder writes (review on #320 at b777a70).
// - The summary names what step 8 refuses on and what operator_log does to a
//   network (review and QA on #320 at 221669b).
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { isIPv4, isIPv6, Socket } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { CONTRACT_ONLY, INVENTORY, ROUTES, SERVER_SOURCES } from "../../server/contracts/index.ts";
import {
  AREA_NAMES,
  createAcknowledgmentRouteFor,
  createAdminActionLogRouteFor,
  createAdminActionLogPageRouteFor,
  createAdminActionLogSecondPageRouteFor,
  createWorkAccessTrailRouteFor,
  createAccessListRoutesFor,
  createInstitutionUsersRoutesFor,
  createInstitutionAppointmentRoutesFor,
  createAdminCourseRouteFor,
  createAiTransferRoutesFor,
  createAssignmentCopyRouteFor,
  createCourseCopyRouteFor,
  createCourseOpeningRoutesFor,
  createCourseUnitRoutesFor,
  createRhythmUnitRoutesFor,
  createAiRecordRoutesFor,
  createYearOpeningRoutesFor,
  createAutotyperFlagRouteFor,
  createReviewFlagsRouteFor,
  createAssignmentCurrentVersionRouteFor,
  createMentorshipAssignmentRouteFor,
  createEnrollmentCodeStateRouteFor,
  createTeacherRoleRoutesFor,
  createMentorshipTransferRoutesFor,
  createPersonOffboardingRoutesFor,
  createRoleExpiryRoutesFor,
  createRoleEndsRoutesFor,
  createStudyConfirmationRoutesFor,
  createMentorSubstitutionRoutesFor,
  createAssignmentGradeRouteFor,
  createAssistantMatchRoutesFor,
  createReportExclusionRoutesFor,
  createWorkSimilarityRoutesFor,
  createLti13RoutesFor,
  createAssistantRoutesFor,
  createPracticeFeedbackRoutesFor,
  createInterviewQuestionSuggestionRoutesFor,
  createAssistantSettingRouteFor,
  createAttachmentRoutesFor,
  createResearchAttachmentRoutesFor,
  createWorkDrawingRoutesFor,
  createPushRoutesFor,
  createAuthRoutes,
  createClientContextRoute,
  createClientErrorRoute,
  createCollaborationCommentsRouteFor,
  createCommentConfirmationRouteFor,
  createCommentCriterionRouteFor,
  createCommentPlaceRouteFor,
  createPlacedCommentRouteFor,
  createCommentRoutesFor,
  createCspReportRoutes,
  createConsultationRecordRoutesFor,
  createConsultationSlotRoutesFor,
  createCourseAggregateRouteFor,
  createDeadlineExtensionRoutesFor,
  createAssessmentObjectionRoutesFor,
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
  createDeclarationRequiredRoutesFor,
  createProfileToolsRoutesFor,
  createDirectEditRoutesFor,
  createSuggestionRoutesFor,
  createDownloadsManifestRoute,
  createEventDisputeRoutesFor,
  createEventExplanationRoutesFor,
  createEvidenceCommitRouteFor,
  createEvidenceOpenRoute,
  createEvidenceReplayAuthorsRouteFor,
  createEvidenceReplayRouteFor,
  createTeamChangesRouteFor,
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
  createFacultyThresholdRoutesFor,
  createHealthRoute,
  createImportRoutesFor,
  createMilestoneVersionRoutesFor,
  createCloudImportRoutesFor,
  createCloudSessionStore,
  createGdocsRoutesFor,
  createInputRhythmRoutesFor,
  createCourseAnalyticsRoutesFor,
  createInstitutionAssignmentRoutesFor,
  createInstitutionBrandingRoutesFor,
  createInstitutionConfigRoutesFor,
  createInstitutionCourseRoutesFor,
  createInstitutionGroupRoutesFor,
  createInstitutionLegalAddendumRoutesFor,
  createInstitutionReadRoutesFor,
  createInterfaceLocaleRoutesFor,
  createInternalInstitutionRoutes,
  createInternalOperatorSignInRoute,
  createKeyDatesRoutesFor,
  createLayers,
  createLegalHoldRoutesFor,
  createWithheldItemRoutesFor,
  createWorkDeletionRoutesFor,
  createLiveRoutesFor,
  createMentorNotesRoutesFor,
  createMentorWorkingStyleRoutesFor,
  createPracticeJournalRoutesFor,
  createWorkTeamRoutesFor,
  createPeerReviewRoutesFor,
  createQualitativeCodesRoutesFor,
  createMentorshipConsultationRoutesFor,
  createMentorshipFollowRoutesFor,
  createWorkPlanRoutesFor,
  createMentorshipRequestRoutesFor,
  createMentorshipStudentRoutesFor,
  createMerlinPackageRoutesFor,
  createMerlinRosterRoutesFor,
  createMeRouteFor,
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
  createNotificationsRoutesFor,
  createInstitutionAnnouncementRoutesFor,
  createNotificationsArchiveRoutesFor,
  createOperatorDenialLog,
  createOriginCompositionRoutesFor,
  createPilotMetricsRouteFor,
  createInstitutionUsageMetricsRouteFor,
  createAppAdminRouteFor,
  createFeedbackSnippetRoutesFor,
  createTeacherEditorRoutesFor,
  createRevisionPlanMarksRoutesFor,
  createLektaFacultyRequestRoutesFor,
  createLektaEditorRepairRoutesFor,
  createMentorWorkloadRouteFor,
  createInstitutionReportsRouteFor,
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
  createPortableRecordRouteFor,
  createSignedPortableRecordRouteFor,
  createEvidenceExportRouteFor,
  createGradeRecordRouteFor,
  createOwnReuseRouteFor,
  createProcessPortfolioRouteFor,
  createProblemReportInboxRoutesFor,
  createOperatorProblemReportRoutesFor,
  createNetworkToolsRoutesFor,
  createInfrastructurePermissionRoutesFor,
  createInstitutionExitRoutesFor,
  createInstitutionOnboardingRoutesFor,
  createOpsAlarmBoardRoutesFor,
  createOperatorActionRoutesFor,
  createInfrastructureMetricsRouteFor,
  createAppStateRoutesFor,
  createProblemReportRouteFor,
  createProblemReportsRouteFor,
  createProcessSummaryDetailsRouteFor,
  createProcessSummaryRouteFor,
  createPublicVerificationRoutesFor,
  createReadyRoute,
  createRetentionRouteFor,
  createReturnForRevisionRoutesFor,
  createRevisionRequestsRouteFor,
  createRevisionSendRouteFor,
  createRevisionRestoreRouteFor,
  createParagraphRestoreRoutesFor,
  createRevisionPointRouteFor,
  createReplayMomentsRoutesFor,
  createWorkRecordStateRoutesFor,
  createWorkRulesAtStartRoutesFor,
  createVersionNotesRoutesFor,
  createEditingPlaceRoutesFor,
  createRosterImportRoutesFor,
  createTeacherImportRoutesFor,
  createIsvuSourceRoutesFor,
  createSelfNoteSealedRoutesFor,
  createSettingsReadRoutes,
  createPersonalSettingsRoutesFor,
  createSettingsValuesPutRouteFor,
  createSourceLookupRoutesFor,
  createSourceSearchRouteFor,
  createCitationCheckRoutesFor,
  createSourceCheckRoutesFor,
  createSourceNotebookRoutesFor,
  createSourceAnnotationRoutesFor,
  createSourceProofRoutesFor,
  createStaffAffiliationRouteFor,
  createIsvuSyncRouteFor,
  createStatementRoutesFor,
  createStatusRouteFor,
  createStudentAccessLogRouteFor,
  createStudentConversationsRouteFor,
  createStudentAssignmentsRouteFor,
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
  createStudentDataExportRoutesFor,
  createMyDataExportRoutesFor,
  createStudentDeadlineHistoryRouteFor,
  createStudentMentoredAssignmentsRouteFor,
  createUpcomingDeadlinesRouteFor,
  createCalendarFeedRoutesFor,
  createTeacherDeadlineCalendarRouteFor,
  createTeacherPendingSummaryRoutesFor,
  createEvidenceLogRoutesFor,
  createStudentNotesRoutesFor,
  createStudentNoticeRouteFor,
  createStudentSubmissionRoutesFor,
  createReceiptPdfRoutesFor,
  createStudentWorkRoutesFor,
  createStudentWriteRoutesFor,
  createSubmissionPackageRoutesFor,
  createSubmissionRouteFor,
  createSubmissionWithdrawalRoutesFor,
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
  createTeacherFastPathRouteFor,
  createTeacherMentorshipRequestRoutesFor,
  createTeacherReadRoutesFor,
  createTeacherRosterRoutesFor,
  createTeacherSecondFactorRoutesFor,
  createAiLevelRoutesFor,
  createTeacherSourceRoutesFor,
  createTeacherSubmissionDetailRoutesFor,
  createStatusExportRoutesFor,
  createTeacherSubmissionsBulkRoutesFor,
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
  createTeacherWorkRoutesFor,
  createTeacherSubmittedVersionRoutesFor,
  createWorkFileRoutesFor,
  createTeachingTeamRoutesFor,
  createTextCheckConfigRoute,
  createThesisRoutesFor,
  createThesisTopicRoutesFor,
  createRepositoryDetailsRoutesFor,
  createThesisCommitteeRoutesFor,
  createThesisOverviewRoutesFor,
  createTotpRoutesFor,
  createWebAuthnRoutesFor,
  createWorkAccessRouteFor,
  createWorkCompareRouteFor,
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
  createWorkInterviewPdfRouteFor,
  createWorkInterviewRoutesFor,
  createWorkMessagesRoutesFor,
  createDictationRouteFor,
  createVoiceCommentsRoutesFor,
  createWorkMilestonesRoutesFor,
  createWorkPdfRouteFor,
  createWorkPdfWithUncitedRouteFor,
  createWorkPdfChoiceRouteFor,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRouteFor,
  createWorkSourceBibliographyRoutesFor,
  createWorkSourceCheckRouteFor,
  createWorkSourceExistenceRouteFor,
  createWorkSourceRoutesFor,
  createWorkVersionRouteFor,
  createWorkVersionsRouteFor,
  createWorkVersionsSecondRouteFor,
  INTERNAL_INSTITUTION_GET,
  INTERNAL_OPERATOR_SIGN_IN_POST,
  INTERNAL_INSTITUTIONS_POST,
  type OperatorList,
  operatorPolicyLayer,
  type Route,
  routesOf,
  type SecondFactor,
  createWorkAccommodationRoutesFor,
  ADDIN_ROUTES,
  CSP_REPORT_ROUTES,
  LTI_PLATFORM_ROUTES,
} from "../../server/http/index.ts";
import { checkEvent } from "../../server/log/index.ts";
import { newSessionToken, sessionTokenFromCookie } from "../../server/session/index.ts";
import {
  clientIpLayer,
  createTrafficRecorder,
  isOpsPath,
  NO_TRUSTED_PROXIES,
  parseAllowedNetworks,
} from "../../server/traffic/index.ts";

// randomBytes passes through, except where issuable() hands newSessionToken
// the bytes of a token (DAN-843-1c, class 1 of the FAILs on #328).
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});
const { randomBytes: passThroughRandomBytes } =
  await vi.importActual<typeof import("node:crypto")>("node:crypto");

/**
 * Could login issue this token? newSessionToken of session-token.ts is given
 * the 32 bytes the token decodes to as its randomness, and must give back the
 * token itself: not a check of length and alphabet, but the generator.
 */
function issuable(token: string): boolean {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32) return false;
  let asked: number | undefined;
  vi.mocked(randomBytes).mockImplementationOnce(((size: number) => {
    asked = size;
    return bytes;
  }) as typeof randomBytes);
  try {
    return newSessionToken().token === token && asked === 32;
  } finally {
    // Nothing queued may reach the next caller of randomBytes.
    vi.mocked(randomBytes).mockReset();
    vi.mocked(randomBytes).mockImplementation(passThroughRandomBytes);
  }
}

type Vector = {
  name: string;
  request: { query?: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; contentType: string; body: Record<string, unknown> };
};
type Row = {
  seq: number;
  at: string;
  kind: string;
  requestId: string | null;
  accountKind: string | null;
  fields: Record<string, unknown>;
};
const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { vectors } = read("../../server/contracts/vectors/ops.events.get.json") as {
  vectors: Vector[];
};
const vector = (name: string): Vector => {
  const found = vectors.find((v) => v.name === name);
  if (found === undefined) throw new Error(`no vector ${name}`);
  return found;
};

/** A port that throws, or answers what no port may. */
type Fault = "throws" | "toString";

/**
 * Step 8 over one vector's request: the operator list answers `listed`, the
 * second factor `outcome`; "throws" makes that port fail, "toString" is an
 * answer no port may give. `seen` records each port's token; `body` is the
 * answer step 8 wrote, if any.
 */
async function step8(
  request: Vector["request"],
  outcome: Awaited<ReturnType<SecondFactor>> | Fault,
  listed: Awaited<ReturnType<OperatorList>> | Fault = "listed",
) {
  const message = new IncomingMessage(new Socket());
  message.method = "GET";
  message.url = `/api/v1/ops/events?${new URLSearchParams(request.query).toString()}`;
  for (const [name, value] of Object.entries(request.headers ?? {}))
    message.headers[name.toLowerCase()] = value;
  const response = new ServerResponse(message);
  const chunks: string[] = [];
  const end = response.end.bind(response) as (chunk?: unknown) => ServerResponse;
  response.end = ((chunk?: unknown) => {
    if (chunk !== undefined) chunks.push(String(chunk));
    return end(chunk);
  }) as typeof response.end;
  const seen: string[] = [];
  const layer = operatorPolicyLayer(
    async (token) => {
      seen.push(`factor:${token}`);
      if (outcome === "throws") throw new Error("invented: the factor port is down");
      return outcome as Awaited<ReturnType<SecondFactor>>;
    },
    () => undefined,
    () => undefined,
    async (token) => {
      seen.push(`listed:${token}`);
      if (listed === "throws") throw new Error("invented: the operator list is down");
      return listed as Awaited<ReturnType<OperatorList>>;
    },
  );
  const result = await layer(message, response);
  const contentType = String(response.getHeader("content-type") ?? "");
  const body = chunks.length === 0 ? undefined : (JSON.parse(chunks.join("")) as unknown);
  return { result, status: response.statusCode, seen, body, contentType };
}

/** The answer step 8 wrote, matched against the vector's answer; the id is the server's own. */
function expectAnswer(got: Awaited<ReturnType<typeof step8>>, want: Vector["response"]) {
  expect(got.status).toBe(want.status);
  expect(got.contentType.split(";")[0]).toBe(want.contentType);
  expect(got.body).toEqual({ ...want.body, requestId: expect.any(String) });
}

// Every vector, not a list of names: a new vector is covered without a new
// case, and a status step 8 and the route cannot give fails.
describe("every request of ops.events.get through step 8", () => {
  const ofStatus = (...statuses: number[]) =>
    vectors.filter((v) => statuses.includes(v.response.status)).map((v) => v.name);

  it("every vector answers a status of the contract, and each kind is there", () => {
    const statuses = vectors.map((v) => v.response.status);
    for (const status of statuses) expect([200, 401, 403, 422, 503]).toContain(status);
    for (const status of [200, 401, 403, 422, 503]) expect(statuses).toContain(status);
  });

  it.each(ofStatus(401))(
    "%s: 401 as its vector shows, no port asked, whatever the ports would say",
    async (name) => {
      const { request, response } = vector(name);
      for (const listed of ["listed", "not_listed"] as const) {
        const got = await step8(request, "confirmed", listed);
        expect([got.result, got.seen]).toEqual(["done", []]);
        expectAnswer(got, response);
      }
    },
  );

  it.each(ofStatus(403))(
    "%s: 403 as its vector shows, for an unconfirmed factor and for an account off the list",
    async (name) => {
      const { request, response } = vector(name);
      const unconfirmed = await step8(request, "unconfirmed");
      expect([unconfirmed.result, unconfirmed.seen.length]).toEqual(["done", 2]);
      expectAnswer(unconfirmed, response);
      // The list is asked first; off it, the factor is never asked.
      const offList = await step8(request, "confirmed", "not_listed");
      expect([offList.result, offList.seen.length]).toEqual(["done", 1]);
      expectAnswer(offList, response);
    },
  );

  // QA self-check on #328: step 8 answers 503 itself when a port cannot
  // answer (it throws, says unavailable, or gives no known answer), so the
  // unavailable vector is also its answer.
  it.each(
    ofStatus(503).flatMap((name) =>
      (["throws", "unavailable", "toString"] as const).map((fault) => [name, fault] as const),
    ),
  )("%s: 503 as its vector shows when a port %s", async (name, fault) => {
    const { request, response } = vector(name);
    const listFails = await step8(request, "confirmed", fault);
    expect([listFails.result, listFails.seen.length]).toEqual(["done", 1]);
    expectAnswer(listFails, response);
    const factorFails = await step8(request, fault);
    expect([factorFails.result, factorFails.seen.length]).toEqual(["done", 2]);
    expectAnswer(factorFails, response);
  });

  // A cookie of a session that ended: either port says unauthenticated, and
  // step 8 answers the 401 of the no-session vector.
  it.each(ofStatus(200, 403, 422, 503))(
    "%s: a session the ports no longer know is the 401 of the vectors",
    async (name) => {
      const want = vector(ofStatus(401)[0]!).response;
      const offList = await step8(vector(name).request, "confirmed", "unauthenticated");
      expect([offList.result, offList.seen.length]).toEqual(["done", 1]);
      expectAnswer(offList, want);
      const offFactor = await step8(vector(name).request, "unauthenticated");
      expect([offFactor.result, offFactor.seen.length]).toEqual(["done", 2]);
      expectAnswer(offFactor, want);
    },
  );

  it.each(ofStatus(200, 403, 422, 503))(
    "%s: both ports get the token the session parser reads from its cookie",
    async (name) => {
      const { request } = vector(name);
      const token = sessionTokenFromCookie(request.headers?.cookie);
      // QA and review on #328: a token newSessionToken can give.
      expect(issuable(token!)).toBe(true);
      const got = await step8(request, "unconfirmed");
      expect(got.seen).toEqual([`listed:${token}`, `factor:${token}`]);
    },
  );

  // The last character of 32 bytes carries 4 bits, so "1" cannot end one.
  const TOKEN = "izmisljeni-token-operatora-0000000000000000";
  const notIssuable: readonly (readonly [string, string])[] = [
    ["the old vector token", "izmisljeni-token-operatora-0000000000000001"],
    ["42 characters", TOKEN.slice(1)],
    ["44 characters", `${TOKEN}A`],
    ["padding", `${TOKEN}=`],
    ["+ for -", TOKEN.replaceAll("-", "+")],
    ["/ inside", `${TOKEN.slice(0, 10)}/${TOKEN.slice(11)}`],
    ...["\r\n", "\t", "\u00a0", "\u007f", "\u0000", " "].map(
      (c) =>
        [`${JSON.stringify(c)} inside`, `${TOKEN.slice(0, 20)}${c}${TOKEN.slice(20)}`] as const,
    ),
    ["empty", ""],
  ];
  it.each(notIssuable)("a token login cannot issue: %s", (_name, token) =>
    expect(issuable(token)).toBe(false),
  );

  it("tokens newSessionToken issues pass, and the vector token", () => {
    vi.mocked(randomBytes).mockClear();
    for (let i = 0; i < 64; i += 1) expect(issuable(newSessionToken().token)).toBe(true);
    expect(issuable(TOKEN)).toBe(true);
  });

  it.each(ofStatus(200, 422, 503))(
    "%s: a confirmed operator on the list passes step 8 to the route",
    async (name) => {
      const got = await step8(vector(name).request, "confirmed");
      expect([got.result, got.seen.length, got.body]).toEqual(["next", 2, undefined]);
    },
  );
});

// A TS copy of the CASE of public.operator_log over one scalar field
// (db/logs/migrations/20261116190000_operator_log.sql), for the values the
// catalog lets in. pgTAP db/logs/tests/040-operator-log.sql tests the function.
const KEY_KEPT = /^[A-Za-z][A-Za-z0-9]*$/u;
const SECRET_KEY = /token|cookie|secret|password|credential|bearer|authorization|session/u;
const ADDRESS_KEY = /^(ip|Ip|IP)(v4|v6)?$|[a-z0-9](Ip|IP)(v4|v6)?$/u;
const ADDRESS_WORD = /addr|forwarded|host|peer|remote|origin/u;
const SUSPECT =
  /[0-9]{1,3}(\.[0-9]{1,3}){3}|[0-9A-Fa-f]{0,4}:[0-9A-Fa-f]{0,4}:|eyJ|[0-9A-Fa-f]{20}/u;
const TOKEN_RUN = /[A-Za-z0-9+/_=-]{20,}/gu;

/** An IPv6 address as a number; a dotted IPv4 tail counts as its two words. */
const v6Number = (text: string): bigint => {
  const dotted = /([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/u.exec(text)?.[1];
  const plain =
    dotted === undefined
      ? text
      : text.replace(
          dotted,
          (v4Number(dotted) >> 16n).toString(16) + ":" + (v4Number(dotted) & 0xffffn).toString(16),
        );
  const [head = "", tail] = plain.split("::");
  const words = (part: string) => (part === "" ? [] : part.split(":"));
  const left = words(head);
  const right = tail === undefined ? [] : words(tail);
  const all = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return all.reduce((acc, word) => (acc << 16n) | BigInt(`0x${word}`), 0n);
};
const v6Text = (n: bigint): string => {
  const words = Array.from({ length: 8 }, (_, i) =>
    ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16),
  );
  // The URL serializer writes RFC 5952, as PostgreSQL writes inet.
  return new URL(`http://[${words.join(":")}]/`).hostname.slice(1, -1);
};
const v4Number = (text: string): bigint =>
  text.split(".").reduce((acc, octet) => (acc << 8n) | BigInt(octet), 0n);
const v4Text = (n: bigint): string =>
  [24n, 16n, 8n, 0n].map((shift) => ((n >> shift) & 0xffn).toString()).join(".");

/**
 * network(set_masklen(v, least(masklen(v), 24 or 48))) of a value inet
 * reads (an address, with or without /n); undefined for any other string.
 */
function networkOf(value: string): string | undefined {
  const [address = "", length, extra] = value.split("/");
  const v4 = isIPv4(address);
  // inet takes no zone (%eth0); isIPv6 would.
  if (extra !== undefined || (!v4 && (!isIPv6(address) || address.includes("%")))) return undefined;
  const bits = v4 ? 32 : 128;
  if (length !== undefined && !/^(?:0|[1-9][0-9]{0,2})$/u.test(length)) return undefined;
  const masklen = length === undefined ? bits : Number(length);
  if (masklen > bits) return undefined;
  const kept = Math.min(masklen, v4 ? 24 : 48);
  const mask = ((1n << BigInt(kept)) - 1n) << BigInt(bits - kept);
  const n = (v4 ? v4Number(address) : v6Number(address)) & mask;
  return `${v4 ? v4Text(n) : v6Text(n)}/${kept}`;
}

function maskValue(key: string, value: unknown): unknown {
  if (typeof value === "object" && value !== null) return "hidden";
  if (value === "none") return value;
  const network = typeof value === "string" ? networkOf(value) : undefined;
  if (network !== undefined) return network;
  if (ADDRESS_KEY.test(key) || ADDRESS_WORD.test(key.toLowerCase())) return "hidden";
  if (
    typeof value === "string" &&
    (SUSPECT.test(value) ||
      [...value.matchAll(TOKEN_RUN)].some(([run]) => /[A-Z]/u.test(run) && /[0-9]/u.test(run)))
  )
    return "hidden";
  return value;
}

/** One checked record as operator_log returns it at `seq` and `at`. */
// operator_log keeps requestId and accountKind only in these shapes, else null.
const REQUEST_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ACCOUNT_KIND_SHAPE = /^[a-z_]{1,32}$/u;
/** payload ->> key: a string as it is, a number or flag as its text, else null. */
const asText = (value: unknown): string | null =>
  typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : null;
const shaped = (value: unknown, shape: RegExp): string | null => {
  const text = asText(value);
  return text !== null && shape.test(text) ? text : null;
};

function asOperatorLogRow(
  record: { event: string; requestId: unknown; accountKind: unknown; fields: object },
  seq: number,
  at: string,
): Row {
  const fields = Object.fromEntries(
    Object.entries(record.fields)
      .filter(([key]) => KEY_KEPT.test(key) && !SECRET_KEY.test(key.toLowerCase()))
      .map(([key, value]) => [key, maskValue(key, value)]),
  );
  return {
    seq,
    at,
    kind: record.event,
    requestId: shaped(record.requestId, REQUEST_ID_SHAPE),
    accountKind: shaped(record.accountKind, ACCOUNT_KIND_SHAPE),
    fields,
  };
}

const CONTRACT_PATHS: ReadonlySet<string> = new Set(ROUTES.map((r) => r.path));
/**
 * The route table of server/server.ts, factory by factory, each called as the
 * entry point calls it, with stand-ins for what it reaches only when it
 * answers. A route with a contract but no factory here (CONTRACT_ONLY, and
 * platform.ready.get and platform.status.get, which the entry point does not
 * mount) is no path of the router (PREDPROVJERA and QA self-check on #337).
 */
const STAND_IN = {} as never;
// An ordered list, not a record: the entry point calls one factory twice
// (createSubmissionRouteFor, protocol 1, 2, 3 and 4). F4-SYNC-SRV: the table of the
// migration base, where many more areas are mounted than on main.
const ENTRY_ROUTES: readonly (readonly [string, () => readonly Route[]])[] = [
  ["createHealthRoute", () => [createHealthRoute({ health: STAND_IN, serverVersion: "0.0.0" })]],
  ["createReadyRoute", () => [createReadyRoute({ check: STAND_IN, draining: STAND_IN })]],
  ["createStatusRouteFor", () => [createStatusRouteFor(STAND_IN, STAND_IN, STAND_IN)]],
  ["createClientContextRoute", () => [createClientContextRoute()]],
  ["createClientErrorRoute", () => [createClientErrorRoute()]],
  ["createCspReportRoutes", () => createCspReportRoutes()],
  ["createEvidenceOpenRoute", () => [createEvidenceOpenRoute(STAND_IN)]],
  ["createStudentAssignmentWorkRouteFor", () => [createStudentAssignmentWorkRouteFor(STAND_IN)]],
  ["createStudentMyAssignmentsRouteFor", () => [createStudentMyAssignmentsRouteFor(STAND_IN)]],
  ["createStudentCoursePageRouteFor", () => [createStudentCoursePageRouteFor(STAND_IN)]],
  [
    "createTeacherCoursePassingRulesRoutesFor",
    () => createTeacherCoursePassingRulesRoutesFor(STAND_IN),
  ],
  ["createCourseSyllabusRoutesFor", () => createCourseSyllabusRoutesFor(STAND_IN)],
  [
    "createCourseWeeklyPlanRoutesFor",
    () => createCourseWeeklyPlanRoutesFor(STAND_IN, {}, process.cwd()),
  ],
  ["createCourseAnnouncementsRoutesFor", () => createCourseAnnouncementsRoutesFor(STAND_IN)],
  ["createMessagesRoutesFor", () => createMessagesRoutesFor(STAND_IN)],
  [
    "createStudentAssignmentsProgressRouteFor",
    () => [createStudentAssignmentsProgressRouteFor(STAND_IN)],
  ],
  ["createStudentArchiveRouteFor", () => [createStudentArchiveRouteFor(STAND_IN)]],
  ["createWritingPaceRouteFor", () => [createWritingPaceRouteFor(STAND_IN)]],
  ["createStudentTaskPlanRoutesFor", () => createStudentTaskPlanRoutesFor(STAND_IN)],
  ["createStudentEnrollmentsRouteFor", () => [createStudentEnrollmentsRouteFor(STAND_IN)]],
  ["createStudentMaterialsRouteFor", () => [createStudentMaterialsRouteFor(STAND_IN)]],
  ["createStudentNotesRoutesFor", () => createStudentNotesRoutesFor(STAND_IN)],
  ["createWorkSourceRoutesFor", () => createWorkSourceRoutesFor(STAND_IN)],
  ["createWorkSourceBibliographyRoutesFor", () => createWorkSourceBibliographyRoutesFor(STAND_IN)],
  ["createWorkSourceCheckRouteFor", () => [createWorkSourceCheckRouteFor(STAND_IN, {})]],
  ["createWorkSourceExistenceRouteFor", () => [createWorkSourceExistenceRouteFor(STAND_IN, {})]],
  ["createSourceNotebookRoutesFor", () => createSourceNotebookRoutesFor(STAND_IN)],
  ["createSourceCheckRoutesFor", () => createSourceCheckRoutesFor(STAND_IN, {})],
  ["createSourceAnnotationRoutesFor", () => createSourceAnnotationRoutesFor(STAND_IN)],
  ["createSourceProofRoutesFor", () => createSourceProofRoutesFor(STAND_IN)],
  ["createTextCheckConfigRoute", () => [createTextCheckConfigRoute(STAND_IN)]],
  ["createTeacherWorkRoutesFor", () => createTeacherWorkRoutesFor(STAND_IN)],
  [
    "createTeacherSubmittedVersionRoutesFor",
    () => createTeacherSubmittedVersionRoutesFor(STAND_IN),
  ],
  ["createWorkFileRoutesFor", () => createWorkFileRoutesFor(STAND_IN)],
  ["createOriginCompositionRoutesFor", () => createOriginCompositionRoutesFor(STAND_IN)],
  ["createAssistantMatchRoutesFor", () => createAssistantMatchRoutesFor(STAND_IN)],
  ["createReportExclusionRoutesFor", () => createReportExclusionRoutesFor(STAND_IN)],
  ["createWorkSimilarityRoutesFor", () => createWorkSimilarityRoutesFor(STAND_IN, {})],
  ["createLti13RoutesFor", () => createLti13RoutesFor(STAND_IN, { config: null })],
  ["createAiTransferRoutesFor", () => createAiTransferRoutesFor(STAND_IN)],
  ["createInputRhythmRoutesFor", () => createInputRhythmRoutesFor(STAND_IN)],
  ["createCourseAnalyticsRoutesFor", () => createCourseAnalyticsRoutesFor(STAND_IN)],
  ["createAutotyperFlagRouteFor", () => [createAutotyperFlagRouteFor(STAND_IN)]],
  ["createReviewFlagsRouteFor", () => [createReviewFlagsRouteFor(STAND_IN)]],
  ["createRevisionRestoreRouteFor", () => [createRevisionRestoreRouteFor(STAND_IN)]],
  ["createParagraphRestoreRoutesFor", () => createParagraphRestoreRoutesFor(STAND_IN)],
  ["createRevisionPointRouteFor", () => [createRevisionPointRouteFor(STAND_IN)]],
  ["createVersionNotesRoutesFor", () => createVersionNotesRoutesFor(STAND_IN)],
  ["createEditingPlaceRoutesFor", () => createEditingPlaceRoutesFor(STAND_IN)],
  ["createReplayMomentsRoutesFor", () => createReplayMomentsRoutesFor(STAND_IN)],
  ["createWorkRecordStateRoutesFor", () => createWorkRecordStateRoutesFor(STAND_IN)],
  ["createWorkRulesAtStartRoutesFor", () => createWorkRulesAtStartRoutesFor(STAND_IN)],
  ["createFacultyThresholdRoutesFor", () => createFacultyThresholdRoutesFor(STAND_IN)],
  ["createTeacherSecondFactorRoutesFor", () => createTeacherSecondFactorRoutesFor(STAND_IN)],
  ["createAiLevelRoutesFor", () => createAiLevelRoutesFor(STAND_IN)],
  ["createTeacherSourceRoutesFor", () => createTeacherSourceRoutesFor(STAND_IN)],
  ["createTeacherWorkingCriteriaRoutesFor", () => createTeacherWorkingCriteriaRoutesFor(STAND_IN)],
  ["createTeacherPrivateNotesRoutesFor", () => createTeacherPrivateNotesRoutesFor(STAND_IN)],
  ["createTeacherStudioRoutesFor", () => createTeacherStudioRoutesFor(STAND_IN)],
  ["createStudentStudioRoutesFor", () => createStudentStudioRoutesFor(STAND_IN)],
  ["createStudioExchangeRoutesFor", () => createStudioExchangeRoutesFor(STAND_IN)],
  ["createStudioAssessmentRoutesFor", () => createStudioAssessmentRoutesFor(STAND_IN)],
  ["createTeacherReadingProgressRoutesFor", () => createTeacherReadingProgressRoutesFor(STAND_IN)],
  [
    "createTeacherSubmissionVersionRoutesFor",
    () => createTeacherSubmissionVersionRoutesFor(STAND_IN),
  ],
  [
    "createTeacherConsultationMinutesRoutesFor",
    () => createTeacherConsultationMinutesRoutesFor(STAND_IN),
  ],
  ["createWorkRevisionDueRoutesFor", () => createWorkRevisionDueRoutesFor(STAND_IN)],
  ["createWorkRetentionRoutesFor", () => createWorkRetentionRoutesFor(STAND_IN)],
  ["createWorkConclusionRoutesFor", () => createWorkConclusionRoutesFor(STAND_IN)],
  ["createSourceLookupRoutesFor", () => createSourceLookupRoutesFor(STAND_IN, {})],
  ["createSourceSearchRouteFor", () => [createSourceSearchRouteFor(STAND_IN, {})]],
  ["createCitationCheckRoutesFor", () => createCitationCheckRoutesFor(STAND_IN, {})],
  ["createPublicVerificationRoutesFor", () => createPublicVerificationRoutesFor(STAND_IN)],
  ["createDownloadsManifestRoute", () => [createDownloadsManifestRoute()]],
  ["createSettingsValuesPutRouteFor", () => [createSettingsValuesPutRouteFor(STAND_IN, STAND_IN)]],
  ["createSettingsReadRoutes", () => createSettingsReadRoutes(STAND_IN)],
  ["createPersonalSettingsRoutesFor", () => createPersonalSettingsRoutesFor(STAND_IN)],
  ["createInterfaceLocaleRoutesFor", () => createInterfaceLocaleRoutesFor(STAND_IN)],
  ["createProblemReportRouteFor", () => [createProblemReportRouteFor(STAND_IN)]],
  ["createProblemReportsRouteFor", () => [createProblemReportsRouteFor(STAND_IN)]],
  ["createInstitutionCourseRoutesFor", () => createInstitutionCourseRoutesFor(STAND_IN)],
  ["createEnrollmentCodeStateRouteFor", () => [createEnrollmentCodeStateRouteFor(STAND_IN)]],
  ["createTeacherRoleRoutesFor", () => createTeacherRoleRoutesFor(STAND_IN)],
  ["createMentorshipTransferRoutesFor", () => createMentorshipTransferRoutesFor(STAND_IN)],
  ["createPersonOffboardingRoutesFor", () => createPersonOffboardingRoutesFor(STAND_IN)],
  ["createRoleExpiryRoutesFor", () => createRoleExpiryRoutesFor(STAND_IN)],
  ["createRoleEndsRoutesFor", () => createRoleEndsRoutesFor(STAND_IN)],
  ["createStudyConfirmationRoutesFor", () => createStudyConfirmationRoutesFor(STAND_IN)],
  ["createMentorSubstitutionRoutesFor", () => createMentorSubstitutionRoutesFor(STAND_IN)],
  ["createInstitutionAssignmentRoutesFor", () => createInstitutionAssignmentRoutesFor(STAND_IN)],
  [
    "createAssignmentCurrentVersionRouteFor",
    () => [createAssignmentCurrentVersionRouteFor(STAND_IN)],
  ],
  ["createMentorshipAssignmentRouteFor", () => [createMentorshipAssignmentRouteFor(STAND_IN)]],
  ["createAssignmentGradeRouteFor", () => [createAssignmentGradeRouteFor(STAND_IN)]],
  ["createInstitutionGroupRoutesFor", () => createInstitutionGroupRoutesFor(STAND_IN)],
  ["createAdminCourseRouteFor", () => [createAdminCourseRouteFor(STAND_IN)]],
  ["createRosterImportRoutesFor", () => createRosterImportRoutesFor(STAND_IN)],
  ["createTeacherImportRoutesFor", () => createTeacherImportRoutesFor(STAND_IN)],
  ["createIsvuSourceRoutesFor", () => createIsvuSourceRoutesFor(STAND_IN)],
  ["createLiveRoutesFor", () => createLiveRoutesFor(STAND_IN)],
  ["createCollaborationCommentsRouteFor", () => [createCollaborationCommentsRouteFor(STAND_IN)]],
  ["createCommentConfirmationRouteFor", () => [createCommentConfirmationRouteFor(STAND_IN)]],
  ["createCommentCriterionRouteFor", () => [createCommentCriterionRouteFor(STAND_IN)]],
  ["createCommentPlaceRouteFor", () => [createCommentPlaceRouteFor(STAND_IN)]],
  ["createPlacedCommentRouteFor", () => [createPlacedCommentRouteFor(STAND_IN)]],
  ["createRevisionRequestsRouteFor", () => [createRevisionRequestsRouteFor(STAND_IN)]],
  ["createRevisionSendRouteFor", () => [createRevisionSendRouteFor(STAND_IN)]],
  ["createWorkMessagesRoutesFor", () => createWorkMessagesRoutesFor(STAND_IN)],
  ["createDictationRouteFor", () => [createDictationRouteFor(STAND_IN, {})]],
  ["createVoiceCommentsRoutesFor", () => createVoiceCommentsRoutesFor(STAND_IN)],
  ["createMentorshipFollowRoutesFor", () => createMentorshipFollowRoutesFor(STAND_IN)],
  ["createWorkPlanRoutesFor", () => createWorkPlanRoutesFor(STAND_IN)],
  ["createSelfNoteSealedRoutesFor", () => createSelfNoteSealedRoutesFor(STAND_IN)],
  ["createNotificationsRoutesFor", () => createNotificationsRoutesFor(STAND_IN, STAND_IN)],
  [
    "createInstitutionAnnouncementRoutesFor",
    () => createInstitutionAnnouncementRoutesFor(STAND_IN),
  ],
  ["createNotificationsArchiveRoutesFor", () => createNotificationsArchiveRoutesFor(STAND_IN)],
  ["createCommentRoutesFor", () => createCommentRoutesFor(STAND_IN, STAND_IN)],
  ["createTeacherNotesRoutesFor", () => createTeacherNotesRoutesFor(STAND_IN)],
  [
    "createTeacherDefenceQuestionsRoutesFor",
    () => createTeacherDefenceQuestionsRoutesFor(STAND_IN),
  ],
  ["createWorkDefenceRoutesFor", () => createWorkDefenceRoutesFor(STAND_IN)],
  ["createStudioMentoringRoutesFor", () => createStudioMentoringRoutesFor(STAND_IN)],
  ["createDirectEditRoutesFor", () => createDirectEditRoutesFor(STAND_IN)],
  ["createSuggestionRoutesFor", () => createSuggestionRoutesFor(STAND_IN)],
  ["createImportRoutesFor", () => createImportRoutesFor(STAND_IN)],
  ["createMilestoneVersionRoutesFor", () => createMilestoneVersionRoutesFor(STAND_IN)],
  // F4-PM2-R21-SRV: the cloud import; no OAuth client here, so both providers are off.
  [
    "createCloudImportRoutesFor",
    () =>
      createCloudImportRoutesFor(
        STAND_IN,
        {},
        { fetch: () => Promise.reject(new Error("no provider")), appOrigin: null },
      ),
  ],
  // SRV-GDOCS: Google Docs status, consent and export; the switch is off.
  [
    "createGdocsRoutesFor",
    () =>
      createGdocsRoutesFor(
        STAND_IN,
        {},
        {
          fetch: () => Promise.reject(new Error("no provider")),
          appOrigin: null,
          store: createCloudSessionStore(),
        },
      ),
  ],
  ["createConsultationRecordRoutesFor", () => createConsultationRecordRoutesFor(STAND_IN)],
  ["createEventDisputeRoutesFor", () => createEventDisputeRoutesFor(STAND_IN)],
  ["createEventExplanationRoutesFor", () => createEventExplanationRoutesFor(STAND_IN)],
  ["createWorkMilestonesRoutesFor", () => createWorkMilestonesRoutesFor(STAND_IN)],
  ["createMilestoneTemplateRoutesFor", () => createMilestoneTemplateRoutesFor(STAND_IN)],
  ["createAssignmentRubricRoutesFor", () => createAssignmentRubricRoutesFor(STAND_IN)],
  ["createRubricVariantRoutesFor", () => createRubricVariantRoutesFor(STAND_IN)],
  ["createAssignmentMilestonesRoutesFor", () => createAssignmentMilestonesRoutesFor(STAND_IN)],
  ["createAssignmentCodeTestsRoutesFor", () => createAssignmentCodeTestsRoutesFor(STAND_IN)],
  ["createQuestionnaireRoutesFor", () => createQuestionnaireRoutesFor(STAND_IN)],
  ["createWorkRubricRoutesFor", () => createWorkRubricRoutesFor(STAND_IN)],
  ["createChangeCriteriaRoutesFor", () => createChangeCriteriaRoutesFor(STAND_IN)],
  ["createWorkTemplateRoutesFor", () => createWorkTemplateRoutesFor(STAND_IN)],
  ["createAssignmentTemplateRoutesFor", () => createAssignmentTemplateRoutesFor(STAND_IN)],
  ["createAssignmentTitlePageRoutesFor", () => createAssignmentTitlePageRoutesFor(STAND_IN)],
  ["createAnonymousGradingRoutesFor", () => createAnonymousGradingRoutesFor(STAND_IN)],
  ["createFormatRulesRoutesFor", () => createFormatRulesRoutesFor(STAND_IN)],
  ["createWorkRulesRoutesFor", () => createWorkRulesRoutesFor(STAND_IN)],
  ["createReturnForRevisionRoutesFor", () => createReturnForRevisionRoutesFor(STAND_IN)],
  ["createAcknowledgmentRouteFor", () => [createAcknowledgmentRouteFor(STAND_IN)]],
  [
    "createWebAuthnRoutesFor",
    () => createWebAuthnRoutesFor({ withActor: STAND_IN, webauthnCredentials: STAND_IN }, null),
  ],
  [
    "createTotpRoutesFor",
    () => createTotpRoutesFor({ withActor: STAND_IN, totp: STAND_IN }, { key: null }),
  ],
  ["createEvidenceCommitRouteFor", () => [createEvidenceCommitRouteFor(STAND_IN, STAND_IN)]],
  // ED-D-AITRANSFER-SRV: the same factory again, for evidence.commit-four.post.
  ["createEvidenceCommitRouteFor", () => [createEvidenceCommitRouteFor(STAND_IN, STAND_IN, true)]],
  // PASTE-IZVOR-SRV: the same factory again, for evidence.commit-paste.post.
  [
    "createEvidenceCommitRouteFor",
    () => [createEvidenceCommitRouteFor(STAND_IN, STAND_IN, true, true)],
  ],
  ["createEvidenceReplayRouteFor", () => [createEvidenceReplayRouteFor(STAND_IN, STAND_IN)]],
  [
    "createEvidenceReplayAuthorsRouteFor",
    () => [createEvidenceReplayAuthorsRouteFor(STAND_IN, STAND_IN)],
  ],
  ["createTeamChangesRouteFor", () => [createTeamChangesRouteFor(STAND_IN, STAND_IN)]],
  ["createWorkVersionsRouteFor", () => [createWorkVersionsRouteFor(STAND_IN)]],
  ["createWorkVersionsSecondRouteFor", () => [createWorkVersionsSecondRouteFor(STAND_IN)]],
  ["createWorkExportRouteFor", () => [createWorkExportRouteFor(STAND_IN)]],
  ["createWorkExportWithUncitedRouteFor", () => [createWorkExportWithUncitedRouteFor(STAND_IN)]],
  ["createWorkExportChoiceRouteFor", () => [createWorkExportChoiceRouteFor(STAND_IN)]],
  ["createWorkExportCommentsRouteFor", () => [createWorkExportCommentsRouteFor(STAND_IN)]],
  ["createWorkExportWithListsRouteFor", () => [createWorkExportWithListsRouteFor(STAND_IN)]],
  [
    "createWorkExportWithAbbreviationsRouteFor",
    () => [createWorkExportWithAbbreviationsRouteFor(STAND_IN)],
  ],
  ["createWorkExportWithAllListsRouteFor", () => [createWorkExportWithAllListsRouteFor(STAND_IN)]],
  ["createWorkExportChapterRouteFor", () => [createWorkExportChapterRouteFor(STAND_IN)]],
  ["createWorkExportOdtRouteFor", () => [createWorkExportOdtRouteFor(STAND_IN)]],
  ["createWorkExportTextRouteFor", () => [createWorkExportTextRouteFor(STAND_IN)]],
  ["createWorkExportRulesRouteFor", () => [createWorkExportRulesRouteFor(STAND_IN)]],
  ["createWorkPageShapeRouteFor", () => [createWorkPageShapeRouteFor(STAND_IN)]],
  ["createWorkCitationStyleRoutesFor", () => createWorkCitationStyleRoutesFor(STAND_IN)],
  ["createSheetCsvRouteFor", () => [createSheetCsvRouteFor(STAND_IN)]],
  ["createSheetXlsxRouteFor", () => [createSheetXlsxRouteFor(STAND_IN)]],
  ["createVerifiedSheetXlsxRouteFor", () => [createVerifiedSheetXlsxRouteFor(STAND_IN)]],
  [
    "createWorkExportSlidesRouteFor",
    () => [createWorkExportSlidesRouteFor(STAND_IN, {}, process.cwd())],
  ],
  ["createPortableRecordRouteFor", () => [createPortableRecordRouteFor(STAND_IN, STAND_IN)]],
  [
    "createSignedPortableRecordRouteFor",
    () => [createSignedPortableRecordRouteFor(STAND_IN, STAND_IN, STAND_IN)],
  ],
  [
    "createEvidenceExportRouteFor",
    () => [createEvidenceExportRouteFor(STAND_IN, STAND_IN, STAND_IN)],
  ],
  ["createGradeRecordRouteFor", () => [createGradeRecordRouteFor(STAND_IN)]],
  ["createOwnReuseRouteFor", () => [createOwnReuseRouteFor(STAND_IN, STAND_IN)]],
  ["createProcessPortfolioRouteFor", () => [createProcessPortfolioRouteFor(STAND_IN, STAND_IN)]],
  ["createSubmissionPackageRoutesFor", () => createSubmissionPackageRoutesFor(STAND_IN, STAND_IN)],
  ["createWorkPdfRouteFor", () => [createWorkPdfRouteFor(STAND_IN, undefined)]],
  [
    "createWorkPdfWithUncitedRouteFor",
    () => [createWorkPdfWithUncitedRouteFor(STAND_IN, undefined)],
  ],
  ["createWorkPdfChoiceRouteFor", () => [createWorkPdfChoiceRouteFor(STAND_IN, undefined)]],
  ["createRepositoryPackageRouteFor", () => [createRepositoryPackageRouteFor(STAND_IN, undefined)]],
  [
    "createRepositoryPackageSecondRouteFor",
    () => [createRepositoryPackageSecondRouteFor(STAND_IN, undefined)],
  ],
  ["createWorkVersionRouteFor", () => [createWorkVersionRouteFor(STAND_IN, STAND_IN)]],
  ["createWorkCompareRouteFor", () => [createWorkCompareRouteFor(STAND_IN, STAND_IN)]],
  ["createConsultationSlotRoutesFor", () => createConsultationSlotRoutesFor(STAND_IN)],
  ["createWorkInterviewRoutesFor", () => createWorkInterviewRoutesFor(STAND_IN)],
  ["createWorkInterviewPdfRouteFor", () => [createWorkInterviewPdfRouteFor(STAND_IN)]],
  ["createMentorshipRequestRoutesFor", () => createMentorshipRequestRoutesFor(STAND_IN)],
  ["createMentorshipStudentRoutesFor", () => createMentorshipStudentRoutesFor(STAND_IN)],
  ["createMentorshipConsultationRoutesFor", () => createMentorshipConsultationRoutesFor(STAND_IN)],
  ["createStudentWorkRoutesFor", () => createStudentWorkRoutesFor(STAND_IN)],
  ["createKeyDatesRoutesFor", () => createKeyDatesRoutesFor(STAND_IN)],
  ["createTeachingTeamRoutesFor", () => createTeachingTeamRoutesFor(STAND_IN)],
  ["createMentorNotesRoutesFor", () => createMentorNotesRoutesFor(STAND_IN)],
  ["createMentorWorkingStyleRoutesFor", () => createMentorWorkingStyleRoutesFor(STAND_IN)],
  ["createPracticeJournalRoutesFor", () => createPracticeJournalRoutesFor(STAND_IN)],
  ["createWorkTeamRoutesFor", () => createWorkTeamRoutesFor(STAND_IN)],
  ["createPeerReviewRoutesFor", () => createPeerReviewRoutesFor(STAND_IN)],
  ["createQualitativeCodesRoutesFor", () => createQualitativeCodesRoutesFor(STAND_IN)],
  ["createThesisRoutesFor", () => createThesisRoutesFor(STAND_IN)],
  ["createThesisTopicRoutesFor", () => createThesisTopicRoutesFor(STAND_IN)],
  ["createRepositoryDetailsRoutesFor", () => createRepositoryDetailsRoutesFor(STAND_IN)],
  ["createThesisCommitteeRoutesFor", () => createThesisCommitteeRoutesFor(STAND_IN)],
  ["createThesisOverviewRoutesFor", () => createThesisOverviewRoutesFor(STAND_IN)],
  ["createAttachmentRoutesFor", () => createAttachmentRoutesFor(STAND_IN, {}, process.cwd())],
  [
    "createResearchAttachmentRoutesFor",
    () => createResearchAttachmentRoutesFor(STAND_IN, {}, process.cwd()),
  ],
  // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
  ["createWorkDrawingRoutesFor", () => createWorkDrawingRoutesFor(STAND_IN, {}, process.cwd())],
  // SRV-PUSH: Web Push status, subscription and switches; the switch is off.
  ["createPushRoutesFor", () => createPushRoutesFor(STAND_IN, {})],
  ["createSubmissionRouteFor", () => [createSubmissionRouteFor(STAND_IN, STAND_IN)]],
  ["createSubmissionRouteFor", () => [createSubmissionRouteFor(STAND_IN, STAND_IN, 2)]],
  ["createSubmissionRouteFor", () => [createSubmissionRouteFor(STAND_IN, STAND_IN, 3)]],
  ["createSubmissionRouteFor", () => [createSubmissionRouteFor(STAND_IN, STAND_IN, 4)]],
  ["createDeclarationRequiredRoutesFor", () => createDeclarationRequiredRoutesFor(STAND_IN)],
  ["createProfileToolsRoutesFor", () => createProfileToolsRoutesFor(STAND_IN)],
  ["createDeclarationQuestionRoutesFor", () => createDeclarationQuestionRoutesFor(STAND_IN)],
  ["createLateSubmissionRoutesFor", () => createLateSubmissionRoutesFor(STAND_IN)],
  ["createLateRuleRoutesFor", () => createLateRuleRoutesFor(STAND_IN)],
  ["createSourceRuleRoutesFor", () => createSourceRuleRoutesFor(STAND_IN)],
  ["createSubmissionContentsRoutesFor", () => createSubmissionContentsRoutesFor(STAND_IN)],
  ["createSubmissionReflectionRoutesFor", () => createSubmissionReflectionRoutesFor(STAND_IN)],
  [
    "createSubmissionReconstructionRoutesFor",
    () => createSubmissionReconstructionRoutesFor(STAND_IN),
  ],
  ["createCourseAssistantRoutesFor", () => createCourseAssistantRoutesFor(STAND_IN)],
  ["createQuestionnaireResponsesRoutesFor", () => createQuestionnaireResponsesRoutesFor(STAND_IN)],
  ["createQuestionnaireExportRoutesFor", () => createQuestionnaireExportRoutesFor(STAND_IN)],
  ["createQuestionnaireResultsRoutesFor", () => createQuestionnaireResultsRoutesFor(STAND_IN)],
  ["createQualitativeMaterialsRoutesFor", () => createQualitativeMaterialsRoutesFor(STAND_IN)],
  ["createQualitativeSegmentsRoutesFor", () => createQualitativeSegmentsRoutesFor(STAND_IN)],
  ["createProcessSummaryRouteFor", () => [createProcessSummaryRouteFor(STAND_IN, STAND_IN, {})]],
  [
    "createProcessSummaryDetailsRouteFor",
    () => [createProcessSummaryDetailsRouteFor(STAND_IN, STAND_IN, {})],
  ],
  ["createTeacherFastPathRouteFor", () => [createTeacherFastPathRouteFor(STAND_IN, STAND_IN, {})]],
  ["createStudentSubmissionRoutesFor", () => createStudentSubmissionRoutesFor(STAND_IN)],
  ["createReceiptPdfRoutesFor", () => createReceiptPdfRoutesFor(STAND_IN, null)],
  ["createStudentNoticeRouteFor", () => [createStudentNoticeRouteFor(STAND_IN)]],
  ["createStudentAssignmentsRouteFor", () => [createStudentAssignmentsRouteFor(STAND_IN)]],
  [
    "createStudentMentoredAssignmentsRouteFor",
    () => [createStudentMentoredAssignmentsRouteFor(STAND_IN)],
  ],
  ["createUpcomingDeadlinesRouteFor", () => [createUpcomingDeadlinesRouteFor(STAND_IN)]],
  [
    "createTeacherDeadlineCalendarRouteFor",
    () => [createTeacherDeadlineCalendarRouteFor(STAND_IN)],
  ],
  ["createTeacherPendingSummaryRoutesFor", () => createTeacherPendingSummaryRoutesFor(STAND_IN)],
  ["createCalendarFeedRoutesFor", () => createCalendarFeedRoutesFor(STAND_IN)],
  [
    "createEvidenceLogRoutesFor",
    () => createEvidenceLogRoutesFor(STAND_IN, { payloads: {}, signer: STAND_IN }),
  ],
  ["createStudentAccessLogRouteFor", () => [createStudentAccessLogRouteFor(STAND_IN)]],
  ["createStudentWriteRoutesFor", () => createStudentWriteRoutesFor(STAND_IN)],
  ["createMeRouteFor", () => [createMeRouteFor(STAND_IN)]],
  ["createStaffAffiliationRouteFor", () => [createStaffAffiliationRouteFor(STAND_IN)]],
  ["createIsvuSyncRouteFor", () => [createIsvuSyncRouteFor(STAND_IN)]],
  ["createTeacherReadRoutesFor", () => createTeacherReadRoutesFor(STAND_IN)],
  [
    "createTeacherSubmissionDetailRoutesFor",
    () => createTeacherSubmissionDetailRoutesFor(STAND_IN),
  ],
  ["createStatusExportRoutesFor", () => createStatusExportRoutesFor(STAND_IN)],
  ["createTeacherDeclarationRouteFor", () => [createTeacherDeclarationRouteFor(STAND_IN)]],
  ["createTeacherDeclarationV2RouteFor", () => [createTeacherDeclarationV2RouteFor(STAND_IN)]],
  ["createTeacherDeclarationV3RouteFor", () => [createTeacherDeclarationV3RouteFor(STAND_IN)]],
  ["createTeacherDeclarationV4RouteFor", () => [createTeacherDeclarationV4RouteFor(STAND_IN)]],
  [
    "createTeacherDeclarationConversationRouteFor",
    () => [createTeacherDeclarationConversationRouteFor(STAND_IN)],
  ],
  ["createTeacherSubmissionNotesRouteFor", () => [createTeacherSubmissionNotesRouteFor(STAND_IN)]],
  ["createCourseAggregateRouteFor", () => [createCourseAggregateRouteFor(STAND_IN)]],
  ["createPilotMetricsRouteFor", () => [createPilotMetricsRouteFor(STAND_IN)]],
  [
    "createInstitutionUsageMetricsRouteFor",
    () => [createInstitutionUsageMetricsRouteFor(STAND_IN)],
  ],
  ["createMentorWorkloadRouteFor", () => [createMentorWorkloadRouteFor(STAND_IN)]],
  ["createInstitutionReportsRouteFor", () => [createInstitutionReportsRouteFor(STAND_IN)]],
  ["createInstitutionUsageRouteFor", () => [createInstitutionUsageRouteFor(STAND_IN)]],
  ["createSessionsLiveRoutesFor", () => createSessionsLiveRoutesFor(STAND_IN)],
  ["createProfileSessionsRoutesFor", () => createProfileSessionsRoutesFor(STAND_IN)],
  ["createOpsEventsRouteFor", () => [createOpsEventsRouteFor(STAND_IN, STAND_IN)]],
  ["createActionLogRoutesFor", () => createActionLogRoutesFor(STAND_IN, STAND_IN)],
  [
    "createOpsStatusRouteFor",
    () => [
      createOpsStatusRouteFor(STAND_IN, {
        serverVersion: "0.0.0",
        release: { tag: null, commit: null, builtAt: null },
      }),
    ],
  ],
  ["createOpsBackupsRouteFor", () => [createOpsBackupsRouteFor(STAND_IN, {})]],
  ["createOpsApsSignInRoute", () => [createOpsApsSignInRoute({ env: {} })]],
  ["createOpsCertificatesRouteFor", () => [createOpsCertificatesRouteFor(STAND_IN, null)]],
  ["createAnalysisRoutesFor", () => createAnalysisRoutesFor(STAND_IN)],
  ["createProblemReportInboxRoutesFor", () => createProblemReportInboxRoutesFor(STAND_IN)],
  ["createOperatorProblemReportRoutesFor", () => createOperatorProblemReportRoutesFor(STAND_IN)],
  ["createAdminActionLogRouteFor", () => [createAdminActionLogRouteFor(STAND_IN)]],
  ["createAdminActionLogPageRouteFor", () => [createAdminActionLogPageRouteFor(STAND_IN)]],
  [
    "createAdminActionLogSecondPageRouteFor",
    () => [createAdminActionLogSecondPageRouteFor(STAND_IN)],
  ],
  ["createWorkAccessTrailRouteFor", () => [createWorkAccessTrailRouteFor(STAND_IN)]],
  ["createAccessListRoutesFor", () => createAccessListRoutesFor(STAND_IN)],
  ["createInstitutionUsersRoutesFor", () => createInstitutionUsersRoutesFor(STAND_IN)],
  ["createInstitutionAppointmentRoutesFor", () => createInstitutionAppointmentRoutesFor(STAND_IN)],
  [
    "createNetworkToolsRoutesFor",
    () => createNetworkToolsRoutesFor(STAND_IN, { health: STAND_IN, caches: [] }),
  ],
  [
    "createInfrastructurePermissionRoutesFor",
    () => createInfrastructurePermissionRoutesFor(STAND_IN),
  ],
  ["createAppAdminRouteFor", () => [createAppAdminRouteFor(STAND_IN)]],
  ["createFeedbackSnippetRoutesFor", () => createFeedbackSnippetRoutesFor(STAND_IN)],
  ["createTeacherEditorRoutesFor", () => createTeacherEditorRoutesFor(STAND_IN)],
  ["createRevisionPlanMarksRoutesFor", () => createRevisionPlanMarksRoutesFor(STAND_IN)],
  ["createLektaFacultyRequestRoutesFor", () => createLektaFacultyRequestRoutesFor(STAND_IN)],
  ["createLektaEditorRepairRoutesFor", () => createLektaEditorRepairRoutesFor(STAND_IN)],
  [
    "createInstitutionExitRoutesFor",
    () => createInstitutionExitRoutesFor(STAND_IN, process.env, process.cwd()),
  ],
  [
    "createOpsAlarmBoardRoutesFor",
    () => createOpsAlarmBoardRoutesFor(STAND_IN, { trail: STAND_IN }),
  ],
  [
    "createInstitutionOnboardingRoutesFor",
    () => createInstitutionOnboardingRoutesFor(STAND_IN, { trail: STAND_IN, issuer: STAND_IN }),
  ],
  ["createOperatorActionRoutesFor", () => createOperatorActionRoutesFor(STAND_IN)],
  [
    "createInfrastructureMetricsRouteFor",
    () => [createInfrastructureMetricsRouteFor(STAND_IN, { health: () => STAND_IN })],
  ],
  ["createAppStateRoutesFor", () => createAppStateRoutesFor(STAND_IN, { trail: STAND_IN })],
  ["createRetentionRouteFor", () => [createRetentionRouteFor(STAND_IN)]],
  ["createFacultyRuleRoutesFor", () => createFacultyRuleRoutesFor(STAND_IN)],
  ["createFacultyExamTermRoutesFor", () => createFacultyExamTermRoutesFor(STAND_IN)],
  ["createCourseRolloutRoutesFor", () => createCourseRolloutRoutesFor(STAND_IN)],
  ["createFacultyExamTermV2RoutesFor", () => createFacultyExamTermV2RoutesFor(STAND_IN)],
  [
    "createFacultyExamTermProposalRoutesFor",
    () => createFacultyExamTermProposalRoutesFor(STAND_IN),
  ],
  ["createMePinsRoutesFor", () => createMePinsRoutesFor(STAND_IN)],
  ["createProfilePhotoRoutesFor", () => createProfilePhotoRoutesFor(STAND_IN)],
  ["createProfilePresenceRoutesFor", () => createProfilePresenceRoutesFor(STAND_IN)],
  ["createProfileAppearanceRoutesFor", () => createProfileAppearanceRoutesFor(STAND_IN)],
  ["createProfileAwayRoutesFor", () => createProfileAwayRoutesFor(STAND_IN)],
  ["createAddinLinkRoutesFor", () => createAddinLinkRoutesFor(STAND_IN)],
  ["createAssistantSettingRouteFor", () => [createAssistantSettingRouteFor(STAND_IN)]],
  ["createInstitutionConfigRoutesFor", () => createInstitutionConfigRoutesFor(STAND_IN)],
  ["createInstitutionBrandingRoutesFor", () => createInstitutionBrandingRoutesFor(STAND_IN)],
  ["createWorkAccessRouteFor", () => [createWorkAccessRouteFor(STAND_IN)]],
  ["createTeacherRosterRoutesFor", () => createTeacherRosterRoutesFor(STAND_IN)],
  ["createInstitutionReadRoutesFor", () => createInstitutionReadRoutesFor(STAND_IN)],
  ["createDeadlineExtensionRoutesFor", () => createDeadlineExtensionRoutesFor(STAND_IN)],
  ["createAssessmentObjectionRoutesFor", () => createAssessmentObjectionRoutesFor(STAND_IN)],
  ["createLegalHoldRoutesFor", () => createLegalHoldRoutesFor(STAND_IN)],
  ["createWithheldItemRoutesFor", () => createWithheldItemRoutesFor(STAND_IN)],
  ["createWorkDeletionRoutesFor", () => createWorkDeletionRoutesFor(STAND_IN)],
  [
    "createInstitutionLegalAddendumRoutesFor",
    () => createInstitutionLegalAddendumRoutesFor({ main: STAND_IN, legal: STAND_IN }, STAND_IN),
  ],
  [
    "createStudentDataExportRoutesFor",
    () => createStudentDataExportRoutesFor(STAND_IN, {}, process.cwd()),
  ],
  ["createMyDataExportRoutesFor", () => createMyDataExportRoutesFor(STAND_IN)],
  ["createStudentDeadlineHistoryRouteFor", () => [createStudentDeadlineHistoryRouteFor(STAND_IN)]],
  [
    "createSubmissionWithdrawalRoutesFor",
    () => createSubmissionWithdrawalRoutesFor(STAND_IN, STAND_IN),
  ],
  ["createAssignmentCopyRouteFor", () => [createAssignmentCopyRouteFor(STAND_IN)]],
  ["createCourseCopyRouteFor", () => [createCourseCopyRouteFor(STAND_IN)]],
  ["createCourseOpeningRoutesFor", () => createCourseOpeningRoutesFor(STAND_IN)],
  ["createCourseUnitRoutesFor", () => createCourseUnitRoutesFor(STAND_IN)],
  ["createRhythmUnitRoutesFor", () => createRhythmUnitRoutesFor(STAND_IN)],
  ["createAiRecordRoutesFor", () => createAiRecordRoutesFor(STAND_IN)],
  ["createYearOpeningRoutesFor", () => createYearOpeningRoutesFor(STAND_IN)],
  ["createMerlinRosterRoutesFor", () => createMerlinRosterRoutesFor(STAND_IN)],
  ["createMerlinPackageRoutesFor", () => createMerlinPackageRoutesFor(STAND_IN)],
  [
    "createTeacherSubmissionsBulkRoutesFor",
    () => createTeacherSubmissionsBulkRoutesFor(STAND_IN, STAND_IN),
  ],
  ["createAssistantRoutesFor", () => createAssistantRoutesFor(STAND_IN)],
  ["createPracticeFeedbackRoutesFor", () => createPracticeFeedbackRoutesFor(STAND_IN)],
  [
    "createInterviewQuestionSuggestionRoutesFor",
    () => createInterviewQuestionSuggestionRoutesFor(STAND_IN),
  ],
  ["createStudentConversationsRouteFor", () => [createStudentConversationsRouteFor(STAND_IN)]],
  ["createStatementRoutesFor", () => createStatementRoutesFor(STAND_IN)],
  [
    "createTeacherMentorshipRequestRoutesFor",
    () => createTeacherMentorshipRequestRoutesFor(STAND_IN),
  ],
  ["createWorkAccommodationRoutesFor", () => createWorkAccommodationRoutesFor(STAND_IN)],
  ["createInternalInstitutionRoutes", () => createInternalInstitutionRoutes({ env: {} })],
  ["createInternalOperatorSignInRoute", () => [createInternalOperatorSignInRoute({ env: {} })]],
  ["createAuthRoutes", () => createAuthRoutes({})],
  ["routesOf", () => routesOf(AREA_NAMES)],
];
/** The factories the routes: [...] of server.ts calls, without its comments. */
function entryFactories(entry: string): string[] {
  return entryTable(entry).calls.map((call) => /\b(?:create\w+|routesOf)\b/u.exec(call)![0]);
}
/**
 * The one wrapper of the base's table (SRV-PROBNI): a route that does not
 * answer for a practice assignment. It wraps a factory call, or maps over
 * one with exactly this postfix; anything else stays in rest.
 */
const WRAPPER = "excludePracticeAssignment";
const WRAPPED_MAP = ".map((route) => excludePracticeAssignment(route, databases.main))";
/**
 * The calls of that table, each with its balanced arguments, and what is
 * left between them: only commas, spreads and space when every route is a
 * call (QA self-check on #337: a route held in a variable is none).
 */
function entryTable(entry: string): { calls: string[]; rest: string } {
  const text = entry.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "");
  const table = /\n {4}routes: \[([\s\S]*?)\n {4}\],/u.exec(text)?.[1] ?? "";
  const calls: string[] = [];
  let rest = "";
  let at = 0;
  for (const match of table.matchAll(
    /\b(?:create\w+|routesOf|excludePracticeAssignment)\(|\.map\(/gu,
  )) {
    if (match.index < at) continue;
    let end = match.index + match[0].length;
    for (let depth = 1; depth > 0 && end < table.length; end += 1)
      depth += table[end] === "(" ? 1 : table[end] === ")" ? -1 : 0;
    const call = table
      .slice(match.index, end)
      .replace(/\s+/gu, " ")
      .replace(/,\s*\)/gu, ")");
    const between = table.slice(at, match.index);
    // A map counts only right after a call, and only as the wrapper's postfix.
    if (match[0] === ".map(") {
      if (call !== WRAPPED_MAP || calls.length === 0 || between.trim() !== "") continue;
      calls[calls.length - 1] += call;
      at = end;
      continue;
    }
    // The wrapper counts only around one factory call.
    if (call.startsWith(WRAPPER) && !/^excludePracticeAssignment\( ?create\w+\(/u.test(call))
      continue;
    rest += between;
    calls.push(call);
    at = end;
  }
  return { calls, rest: rest + table.slice(at) };
}
const ENTRY_TEXT = readFileSync(new URL("../../server/server.ts", import.meta.url), "utf8");
const ENTRY_IDS: readonly string[] = ENTRY_ROUTES.flatMap(([, routes]) =>
  routes().map((r) => r.contract.id),
);
/** What the server mounts; ops.events.get among it since 843-2. */
const MOUNTED = ROUTES.filter((r) => ENTRY_IDS.includes(r.id));
const NO_ROUTE_PATH = "/api/v1/no-such-route";
/**
 * The router's template for a path without parameters, whatever the method:
 * the router finds the path first and answers 405 for another method on it
 * (router.ts); null for a path it does not know (404, route none).
 */
const routeOf = (request: IncomingMessage): string | null =>
  MOUNTED.find((r) => r.path === request.url)?.path ?? null;

/** A host inside a masked network: the network's address plus 0x17. */
function hostIn(network: unknown): string {
  if (typeof network !== "string") throw new Error("an ip field must be a network");
  const [address = ""] = network.split("/");
  if (isIPv4(address)) return address.replace(/\.0$/u, ".23");
  return v6Text(v6Number(address) + 0x17n);
}

/**
 * The record createTrafficRecorder writes for the request a traffic.request
 * row describes, on a fake clock that closes the answer `lagMs` before the
 * row's `at` (log_entry.at is clock_timestamp() at insert, after the write).
 */
async function recorded(row: Row, lagMs = 3): Promise<Record<string, unknown>> {
  const fields = row.fields;
  const message = new IncomingMessage(new Socket());
  Object.defineProperty(message.socket, "remoteAddress", { value: hostIn(fields.ip) });
  message.method = String(fields.method);
  message.url = fields.route === "none" ? NO_ROUTE_PATH : String(fields.route);
  await clientIpLayer(NO_TRUSTED_PROXIES)(message);
  const response = Object.assign(new EventEmitter(), {
    headersSent: true,
    statusCode: fields.status,
    closed: false,
  });
  const end = Date.parse(row.at) - lagMs;
  const times = [end - Number(fields.durationMs), end];
  const written: Record<string, unknown>[] = [];
  const { arm } = createTrafficRecorder({
    write: async (input) => {
      written.push(input as Record<string, unknown>);
      return { ok: true } as never;
    },
    routeOf,
    // The id step 1 made for this request, as the row keeps it.
    requestIdOf: () => row.requestId as string,
    now: () => times.shift() ?? end,
  });
  arm(message, response as unknown as ServerResponse);
  response.emit("close");
  expect(written).toHaveLength(1);
  return written[0]!;
}

/**
 * The statuses a traffic.request row can carry, from the layers before the
 * route and the route itself (server/http/pipeline.ts, router.ts). The
 * recorder is not armed yet (step 5 is empty); that steps 3 and 4 refusals
 * are recorded too is the plan (docs/server-map.md, step 5). The model is
 * the server once this route is mounted (843-2); a route the entry point
 * does not mount is no route of the router (MOUNTED).
 * - On a path of the contract: what the route of that method declares
 *   (responses and errors), or 405 when no route there has the method.
 * - On another path (route none): 404.
 * - 429 of step 4, 499 (closed early) and 500 (answerInternal), everywhere.
 * - 403 of step 3 and 401, 403 and 503 of step 8 where isOpsPath holds; for
 *   route none the path is not kept, so it may have been one.
 * - 403 of step 7 where the real origin layer refuses a request without an
 *   Origin (a method outside GET, HEAD and OPTIONS, but not a route of the
 *   identity provider).
 * No row is written for the 503 while draining (start.ts answers before the
 * handler) nor for what Node refuses before a request event (400, 408, 431).
 */
const originCheck = createLayers({ expectedOrigin: null }).originCheck;

async function originRefuses(method: string, path: string): Promise<boolean> {
  const message = new IncomingMessage(new Socket());
  message.method = method;
  message.url = path;
  const response = new ServerResponse(message);
  const outcome = await originCheck(message, response);
  return outcome === "done" && response.statusCode === 403;
}

const declaredOf = (route: (typeof ROUTES)[number]) =>
  [...route.responses, ...route.errors].map((r) => r.status);

async function answerable(method: string, route: string): Promise<ReadonlySet<number>> {
  const everywhere = [429, 499, 500];
  if (route === "none") return new Set([404, ...everywhere, 401, 403, 503]);
  const onPath = MOUNTED.filter((r) => r.path === route);
  if (onPath.length === 0) return new Set();
  const own = onPath.find((r) => r.method === method);
  return new Set([
    ...(own === undefined ? [405] : declaredOf(own)),
    ...everywhere,
    ...(isOpsPath(route) ? [401, 403, 503] : []),
    ...((await originRefuses(method, route)) ? [403] : []),
  ]);
}

const trafficRows = (rows: readonly Row[]) => rows.filter((r) => r.kind === "traffic.request");

/** Why a traffic.request row's status is not one its route can answer, if it is not. */
async function statusProblem(row: Row): Promise<string | undefined> {
  const { method, route, status } = row.fields;
  return (await answerable(String(method), String(route))).has(Number(status))
    ? undefined
    : `${String(method)} ${String(route)} cannot answer ${String(status)}`;
}

// Per route, for every route of the inventory (inventory.ts): which layer
// can answer which status, against a rule written out here, not the layers.
describe("answerable, for every route of the inventory", () => {
  const inventoried = (key: string) => key in INVENTORY || key in SERVER_SOURCES;
  const SAFE = ["GET", "HEAD", "OPTIONS"];

  it.each(ROUTES.map((r) => [r.id, r] as const))("%s", async (_id, route) => {
    expect(inventoried(route.inventory)).toBe(true);
    const ops = isOpsPath(route.path);
    // The provider's back-channel, the add-in's two routes (PROC-DODATAK-SRV) and the two
    // CSP report routes (SIG-OTPORNOST-SRV) are not checked for origin on their own method.
    const key = `${route.method} ${route.path}`;
    const provider =
      route.access === "identity_provider" || ADDIN_ROUTES.has(key) || CSP_REPORT_ROUTES.has(key);
    const onPath = MOUNTED.filter((r) => r.path === route.path);
    const methods = new Set<string>(onPath.map((r) => r.method));
    for (const method of [...SAFE, "POST", "PUT", "PATCH", "DELETE", "OTHER"]) {
      const allowed = await answerable(method, route.path);
      // A path no mounted route has: the router's 404, route none.
      if (onPath.length === 0) {
        expect(allowed.size, `${method} ${route.path}`).toBe(0);
        continue;
      }
      const own = onPath.find((r) => r.method === method);
      const declared = new Set(own === undefined ? [405] : declaredOf(own));
      // An LTI platform's two posts (LTI13-SRV) by method and path: POST /api/v1/lti/initiation
      // shares its path with the GET of lti.initiation.get.
      const step7 =
        !SAFE.includes(method) &&
        !(provider && method === route.method) &&
        !LTI_PLATFORM_ROUTES.has(`${method} ${route.path}`);
      for (let status = 100; status < 600; status += 1) {
        const want =
          declared.has(status) ||
          [429, 499, 500].includes(status) ||
          (ops && [401, 403, 503].includes(status)) ||
          (step7 && status === 403);
        expect(allowed.has(status), `${method} ${route.path} ${status}`).toBe(want);
      }
      expect(allowed.has(405)).toBe(!methods.has(method));
    }
  });

  it("GET /api/v1/health answers none of 401, 403, 405 and 503; any other method 405", async () => {
    const health = await answerable("GET", "/api/v1/health");
    for (const status of [401, 403, 405, 503]) expect(health.has(status)).toBe(false);
    for (const method of ["HEAD", "OPTIONS", "DELETE", "OTHER"])
      expect((await answerable(method, "/api/v1/health")).has(405)).toBe(true);
  });

  it("an operator path and a mutation give 403; the provider's back-channel does not", async () => {
    const ops = await answerable("GET", "/api/v1/ops/events");
    for (const status of [401, 403, 503]) expect(ops.has(status)).toBe(true);
    const mutation = ROUTES.find((r) => r.method === "POST" && r.access !== "identity_provider");
    expect((await answerable(mutation!.method, mutation!.path)).has(403)).toBe(true);
    const provider = ROUTES.filter((r) => r.access === "identity_provider" && r.method === "POST");
    expect(provider.length).toBeGreaterThan(0);
    for (const r of provider) {
      expect(await originRefuses(r.method, r.path)).toBe(false);
      expect(declaredOf(r).includes(403) || isOpsPath(r.path)).toBe(
        (await answerable(r.method, r.path)).has(403),
      );
    }
  });

  // F4-SYNC-SRV: on the migration base settings.values.get is mounted (SRV-7E),
  // so every route still only in the contract is checked, not one example.
  it("a route only in the contract is not mounted: none answers its own statuses", async () => {
    expect(CONTRACT_ONLY).not.toContain("settings.values.get");
    expect(MOUNTED.map((r) => r.id)).toContain("settings.values.get");
    // DAN-843-2: the entry point mounts ops.events.get itself.
    expect(CONTRACT_ONLY).not.toContain("ops.events.get");
    expect(ENTRY_IDS).toContain("ops.events.get");
    expect(MOUNTED.map((r) => r.id)).toContain("ops.events.get");
    for (const id of CONTRACT_ONLY) expect(MOUNTED.some((r) => r.id === id)).toBe(false);
    for (const route of ROUTES.filter((r) => CONTRACT_ONLY.includes(r.id))) {
      const allowed = await answerable(route.method, route.path);
      const other = MOUNTED.some((r) => r.path === route.path);
      expect(allowed.has(405), route.id).toBe(other);
      for (const r of route.responses) expect(allowed.has(r.status), route.id).toBe(false);
    }
  });

  // QA self-check on #337: on main, ready and status had a contract and no
  // mount. F4-SYNC-SRV: the migration base mounts both (SRV-1812), so a row of
  // either is the route's own answer; a route only in the contract stays 404.
  it("the table is the entry point's: GET ready and GET status are mounted", async () => {
    expect(entryFactories(ENTRY_TEXT)).toEqual(ENTRY_ROUTES.map(([name]) => name));
    const { calls, rest } = entryTable(ENTRY_TEXT);
    expect(rest).toMatch(/^[\s,.]*$/u);
    expect(calls.at(-1)).toBe("routesOf(AREAS)");
    const held = ENTRY_TEXT.replace("...routesOf(AREAS),", "...routesOf(AREAS),\n      ready,");
    expect(entryTable(held).rest).not.toMatch(/^[\s,.]*$/u);
    expect(new Set(ENTRY_IDS).size).toBe(ENTRY_IDS.length);
    // The provisioning routes are server to server and stay out of the public
    // contract (server/http/internal-institutions.ts), as does the operator's
    // code exchange (server/http/internal-operator-sign-in.ts); every other
    // one is in it.
    const internal = [
      INTERNAL_INSTITUTIONS_POST.id,
      INTERNAL_INSTITUTION_GET.id,
      INTERNAL_OPERATOR_SIGN_IN_POST.id,
    ];
    for (const id of internal) expect(ENTRY_IDS).toContain(id);
    for (const id of ENTRY_IDS)
      expect(
        ROUTES.some((r) => r.id === id),
        id,
      ).toBe(!internal.includes(id));
    for (const path of ["/api/v1/ready", "/api/v1/status"]) {
      expect(ROUTES.some((r) => r.path === path)).toBe(true);
      expect((await answerable("GET", path)).has(200), path).toBe(true);
    }
    // The wrapper counts around a factory call and as its exact map postfix only.
    const wrappedFactories = entryFactories(ENTRY_TEXT);
    expect(wrappedFactories).toContain("createWorkPdfRouteFor");
    expect(wrappedFactories).toContain("createMerlinRosterRoutesFor");
    const otherMap = ENTRY_TEXT.replace(
      /\.map\(\(route\) =>\s*excludePracticeAssignment\(route, databases\.main\),?\s*\)/u,
      ".map((route) => route)",
    );
    expect(otherMap).not.toBe(ENTRY_TEXT);
    expect(entryTable(otherMap).rest).not.toMatch(/^[\s,.]*$/u);
    const bare = ENTRY_TEXT.replace(
      "...routesOf(AREAS),",
      "...routesOf(AREAS),\n      excludePracticeAssignment(held, databases.main),",
    );
    expect(entryTable(bare).rest).not.toMatch(/^[\s,.]*$/u);
    expect((await answerable("GET", "/api/v1/health")).has(200)).toBe(true);
    // A factory called but missing here, or a comment that names one, is told apart.
    const extra = ENTRY_TEXT.replace(
      "...routesOf(AREAS),",
      "...routesOf(AREAS),\n      createNoSuchRoute(x),",
    );
    expect(entryFactories(extra)).toContain("createNoSuchRoute");
    const commented = ENTRY_TEXT.replace(
      "...routesOf(AREAS),",
      "...routesOf(AREAS),\n      // createNoSuchRoute(x),",
    );
    expect(entryFactories(commented)).toEqual(ENTRY_ROUTES.map(([name]) => name));
  });

  it("a path outside the contract gives nothing; route none its own set", async () => {
    expect((await answerable("GET", "/api/v1/no-such-route")).size).toBe(0);
    expect([...(await answerable("GET", "none"))].sort()).toEqual([
      401, 403, 404, 429, 499, 500, 503,
    ]);
  });
});

/** The operator networks of the vectors' server: step 3 lets only these in. */
const OPERATOR_NETWORKS = parseAllowedNetworks("198.51.100.0/24")!;
/** The ports for a step 8 denial reason, and whether the request carries the cookie. */
// A Map, so "toString" or "__proto__" as a reason finds no ports.
const PORTS_FOR: ReadonlyMap<string, readonly [boolean, string, string]> = new Map([
  ["not_signed_in", [false, "listed", "confirmed"]],
  ["session_unknown", [true, "unauthenticated", "confirmed"]],
  ["not_operator", [true, "not_listed", "confirmed"]],
  ["second_factor_required", [true, "listed", "unconfirmed"]],
]);

/**
 * Runs the request of a traffic.request row through the real steps 2, 3 and
 * 8 with the real operator denial log on a fake clock, and compares what they
 * answer and write with the rows of that request id. The ports are chosen by
 * the step 8 row the vector has, if any; the request id is the server's own,
 * so it is checked against the answer's X-Request-Id and then set to the row's.
 */
async function denialProblem(rows: readonly Row[], traffic: Row): Promise<string | undefined> {
  const own = rows.filter((r) => r.requestId === traffic.requestId && r !== traffic);
  const step8 = own.find((r) => r.kind === "authz.operator_denied");
  const [cookie, listed, factor] = PORTS_FOR.get(String(step8?.fields.reason)) ?? [
    true,
    "listed",
    "confirmed",
  ];
  const message = new IncomingMessage(new Socket());
  Object.defineProperty(message.socket, "remoteAddress", { value: hostIn(traffic.fields.ip) });
  message.method = String(traffic.fields.method);
  message.url = traffic.fields.route === "none" ? NO_ROUTE_PATH : String(traffic.fields.route);
  if (cookie) message.headers.cookie = vector("page").request.headers!.cookie!;
  const response = new ServerResponse(message);
  const written: Record<string, unknown>[] = [];
  const at = own.length === 0 ? Date.parse(traffic.at) : Date.parse(own[0]!.at);
  const log = createOperatorDenialLog({
    write: async (record) => {
      written.push(record as Record<string, unknown>);
      return { ok: true } as never;
    },
    now: () => new Date(at),
  });
  // The layers as the pipeline builds them (createLayers), steps 2, 3 and 8.
  const layers = createLayers({
    expectedOrigin: null,
    allowedNetworks: () => OPERATOR_NETWORKS,
    operatorDenialLog: log,
    secondFactor: async () => factor as Awaited<ReturnType<SecondFactor>>,
    operators: async () => listed as Awaited<ReturnType<OperatorList>>,
  });
  await layers.clientIp(message, response);
  let outcome = await layers.ipRules(message, response);
  if (outcome === "next") outcome = await layers.operatorPolicy(message, response);
  await new Promise((resolve) => setImmediate(resolve));
  const status = outcome === "done" ? response.statusCode : "handler";
  if (outcome === "done" && status !== traffic.fields.status)
    return `steps 3 and 8 answer ${String(status)}, the row has ${String(traffic.fields.status)}`;
  if (outcome === "next" && own.length > 0) return "a denial row for a request that passes";
  // On this route 401 and 403 are the pipeline's alone (the summary).
  if (
    outcome === "next" &&
    isOpsPath(message.url) &&
    [401, 403].includes(Number(traffic.fields.status))
  )
    return "a 401 or 403 for a request steps 3 and 8 let through";
  const id = String(response.getHeader("x-request-id") ?? "");
  const made = written.map((record) => {
    if (record.requestId !== id) return { seq: -1 } as Row;
    const checked = checkEvent(
      { ...record, requestId: traffic.requestId },
      { routes: CONTRACT_PATHS },
    );
    if (!checked.ok) return { seq: -2 } as Row;
    return asOperatorLogRow(checked.value, 0, "");
  });
  const strip = (r: Row) => ({ ...r, seq: 0, at: "" });
  return JSON.stringify(made) === JSON.stringify(own.map(strip))
    ? undefined
    : `written ${JSON.stringify(made)}, rows ${JSON.stringify(own.map(strip))}`;
}

/** Every row other than traffic.request belongs to a request of the page, and each request checks out. */
async function pageProblem(rows: readonly Row[]): Promise<string | undefined> {
  const ids = new Set(trafficRows(rows).map((r) => r.requestId));
  const orphan = rows.find((r) => r.kind !== "traffic.request" && !ids.has(r.requestId));
  if (orphan !== undefined) return `seq ${orphan.seq} belongs to no request of the page`;
  for (const traffic of trafficRows(rows)) {
    const problem = await denialProblem(rows, traffic);
    if (problem !== undefined) return `seq ${traffic.seq}: ${problem}`;
  }
  return undefined;
}

/**
 * ARH-A3 (ductura/.github docs/plan/ARHITEKTURA-ULOGA.md §4, Faza 1): every
 * problem of a CONTRACT_ONLY list against all contract routes and the ids the
 * entry point mounts. tests/contracts/contract-only.test.ts checks only the
 * frozen task lists; this checks every contract.
 */
export function handlerProblems(
  list: readonly string[],
  routeIds: readonly string[],
  mountedIds: readonly string[],
): string[] {
  const problems: string[] = [];
  if (new Set(list).size !== list.length) problems.push("duplicate id in CONTRACT_ONLY");
  for (const id of list) {
    if (!routeIds.includes(id)) problems.push(`${id}: in CONTRACT_ONLY without a contract`);
    if (mountedIds.includes(id)) problems.push(`${id}: in CONTRACT_ONLY with a handler`);
  }
  for (const id of routeIds)
    if (!mountedIds.includes(id) && !list.includes(id))
      problems.push(`${id}: contract without a handler, not in CONTRACT_ONLY`);
  return problems;
}

// The table of the entry point is ENTRY_ROUTES, held equal to server.ts above
// ("the table is the entry point's"), factory by factory.
describe("every contract route has a handler in the entry table or is in CONTRACT_ONLY", () => {
  it("the entry table and CONTRACT_ONLY agree", () => {
    expect(
      handlerProblems(
        CONTRACT_ONLY,
        ROUTES.map((r) => r.id),
        ENTRY_IDS,
      ),
    ).toEqual([]);
  });

  // Fixed inputs, not the live ROUTES, so these stay true as contracts change.
  const routeIds = ["auth.login.get", "institution.users.get", "teacher.courses.get"];
  const mounted = ["auth.login.get", "teacher.courses.get"];

  it("refuses a contract route with no handler that is not listed", () => {
    expect(handlerProblems([], routeIds, mounted)).toEqual([
      "institution.users.get: contract without a handler, not in CONTRACT_ONLY",
    ]);
  });

  it("refuses a listed route with a handler, a listed id without a contract and a duplicate", () => {
    const list = [
      "institution.users.get",
      "teacher.courses.get",
      "live.document.get",
      "teacher.courses.get",
    ];
    expect(handlerProblems(list, routeIds, mounted)).toEqual([
      "duplicate id in CONTRACT_ONLY",
      "teacher.courses.get: in CONTRACT_ONLY with a handler",
      "live.document.get: in CONTRACT_ONLY without a contract",
      "teacher.courses.get: in CONTRACT_ONLY with a handler",
    ]);
  });

  it("accepts a list that is exactly the routes without a handler", () => {
    expect(handlerProblems(["institution.users.get"], routeIds, mounted)).toEqual([]);
  });
});

describe("the page vector is what the log flow writes and operator_log returns", () => {
  const page = vector("page");
  const rows = (page.response.body as { events: Row[] }).events;
  const query = page.request.query ?? {};

  it("has rows, and a traffic.request row among them", () => {
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.kind === "traffic.request")).toBe(true);
  });

  it.each(rows.map((r) => [r.seq, r.kind, r] as const))(
    "seq %d (%s): a record the catalog lets in, masked as operator_log masks it",
    async (_seq, kind, row) => {
      const record =
        kind === "traffic.request"
          ? await recorded(row)
          : {
              time: row.at,
              event: row.kind,
              requestId: row.requestId,
              accountKind: row.accountKind,
              fields: row.fields,
            };
      const checked = checkEvent(record, { routes: CONTRACT_PATHS });
      expect(checked).toMatchObject({ ok: true });
      if (!checked.ok) return;
      const time = Date.parse(checked.value.time);
      expect(Date.parse(row.at) - time).toBeGreaterThanOrEqual(0);
      expect(Date.parse(row.at) - time).toBeLessThanOrEqual(1000);
      expect(asOperatorLogRow(checked.value, row.seq, row.at)).toEqual(row);
    },
  );

  // Review on #328 at b6edc3e: 403 was let through on every route, so a
  // health row of 403 passed. Now per route, by answerable() below.
  it("every traffic.request status is one its route can answer", async () => {
    for (const row of trafficRows(rows))
      expect(await statusProblem(row), `seq ${row.seq}`).toBeUndefined();
  });

  // On an in-memory copy of the row, never the file: the health row as 403
  // (the review's case) and every status outside answerable, row by row.
  it("a status its route cannot answer fails the check, row by row", async () => {
    const health = trafficRows(rows).find((r) => r.fields.route === "/api/v1/health");
    expect(health?.seq).toBe(45);
    const as403 = { ...health!, fields: { ...health!.fields, status: 403 } };
    expect(await statusProblem(as403)).toBeDefined();
    for (const row of trafficRows(rows)) {
      const allowed = await answerable(String(row.fields.method), String(row.fields.route));
      for (let status = 100; status < 600; status += 1) {
        const mutant = { ...row, fields: { ...row.fields, status } };
        expect((await statusProblem(mutant)) === undefined, `seq ${row.seq} ${status}`).toBe(
          allowed.has(status),
        );
      }
    }
  });

  // PREDPROVJERA on #337: authn.login_* rows had no producer that writes them
  // to the log (the login flow reports to stderr). Every row other than
  // traffic.request is now what a producer of this server writes: the
  // operator denial log, through the real step 3 and step 8.
  it("has only kinds a producer here writes, each verified below", () =>
    expect([...new Set(rows.map((r) => r.kind))].sort()).toEqual([
      "authz.operator_denied",
      "traffic.ip_denied",
      "traffic.request",
    ]));

  it.each(trafficRows(rows).map((r) => [r.seq, r] as const))(
    "seq %d: steps 3 and 8 answer its status and write exactly its other rows",
    async (_seq, traffic) => expect(await denialProblem(rows, traffic)).toBeUndefined(),
  );

  it.each([
    [
      "a login row the login flow never writes",
      { kind: "authn.login_started", fields: { method: "aai_eduhr" } },
    ],
    [
      "another reason than step 8 gives",
      { fields: { route: "/api/v1/ops/events", reason: "not_operator" } },
    ],
    ["another route", { fields: { route: "/api/v1/health", reason: "not_signed_in" } }],
    ["another request id", { requestId: "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8" }],
  ])("a denial row with %s is refused", async (_name, change) => {
    const denial = rows.find((r) => r.kind === "authz.operator_denied")!;
    expect(await pageProblem(rows)).toBeUndefined();
    const mutated = rows.map((r) => (r === denial ? ({ ...r, ...change } as Row) : r));
    expect(await pageProblem(mutated)).toBeDefined();
  });

  it("a request without its denial row, or step 8 with the status of step 3, is refused", async () => {
    const traffic = trafficRows(rows).filter((r) => r.fields.route === "/api/v1/ops/events");
    expect(traffic.map((r) => r.fields.status)).toEqual([401, 403]);
    expect(await pageProblem(rows.filter((r) => r.kind !== "traffic.ip_denied"))).toBeDefined();
    const swapped = { ...traffic[0]!, fields: { ...traffic[0]!.fields, status: 403 } };
    expect(await pageProblem(rows.map((r) => (r === traffic[0] ? swapped : r)))).toBeDefined();
  });

  // Rows with one request id are one request: its traffic.request comes last,
  // and every other row falls inside that request, from its start (at minus
  // durationMs, less the lag of the clock above) to its end.
  it("rows of one request id are one request", () => {
    for (const traffic of rows.filter((r) => r.kind === "traffic.request")) {
      const same = rows.filter((r) => r.requestId === traffic.requestId && r !== traffic);
      const end = Date.parse(traffic.at);
      const start = end - 1000 - Number(traffic.fields.durationMs);
      for (const row of same) {
        expect(row.seq, `seq ${row.seq}`).toBeLessThan(traffic.seq);
        expect(Date.parse(row.at), `seq ${row.seq}`).toBeGreaterThanOrEqual(start);
        expect(Date.parse(row.at), `seq ${row.seq}`).toBeLessThanOrEqual(end);
        // A denial names the route of its request.
        expect(row.fields.route, `seq ${row.seq}`).toBe(traffic.fields.route);
      }
    }
    expect(rows.filter((r) => r.requestId === rows[0]!.requestId).length).toBeGreaterThan(1);
  });

  it("traffic.request with route none answered as the router's fallback does", () => {
    for (const row of rows.filter((r) => r.kind === "traffic.request" && r.fields.route === "none"))
      expect(row.fields.status).toBe(404);
  });

  it("is one page of the vector's window: in [from, to), after `after`, in seq order", () => {
    const from = Date.parse(query.from!);
    const to = Date.parse(query.to!);
    const after = Number(query.after ?? "0");
    let seq = after;
    let at = from;
    // The chain gives seq without gaps (log_chain: head.seq + 1 under a
    // lock, log_entry append only), and operator_log returns every row of
    // the window after `after`: with a clock that never steps back the rows
    // of one page follow each other. A step back of the database clock can
    // leave a row out of a window (QA on #328); this vector has no step.
    for (const [i, row] of rows.entries()) {
      expect(row.seq).toBeGreaterThan(seq);
      if (i > 0) expect(row.seq).toBe(seq + 1);
      expect(Date.parse(row.at)).toBeGreaterThanOrEqual(at);
      expect(Date.parse(row.at)).toBeLessThan(to);
      seq = row.seq;
      at = Date.parse(row.at);
    }
    expect(rows.length < 1000 ? null : seq).toBe((page.response.body as { next: unknown }).next);
  });

  // The rows of #320 at b777a70 (review c.6981562309, QA c.6981574605):
  // without the recorder and the catalog both would still pass the schema.
  it.each([
    ["an account kind the recorder never writes", { accountKind: "student" }, {}],
    ["a rule the recorder never checks", {}, { ipRule: "allowed", rateLimit: "allowed" }],
    ["no request id", { requestId: null }, {}],
    ["a host address, not a network", {}, { ip: "192.0.2.23" }],
  ])("a traffic.request row with %s is refused", async (_name, top, fields) => {
    const base = rows.find((r) => r.kind === "traffic.request")!;
    const row: Row = { ...base, ...top, fields: { ...base.fields, ...fields } };
    const passes = async () => {
      const checked = checkEvent(await recorded(row), { routes: CONTRACT_PATHS });
      return (
        checked.ok &&
        JSON.stringify(asOperatorLogRow(checked.value, row.seq, row.at)) === JSON.stringify(row)
      );
    };
    expect(await passes()).toBe(false);
  });

  it("the round trip of a network through a host in it", () => {
    expect(hostIn("2001:db8::/48")).toBe("2001:db8::17");
    expect(hostIn("192.0.2.0/24")).toBe("192.0.2.23");
  });
});

// The copy of the mask answers every case of pgTAP 040 (section 4, the
// table pg_temp.mask_case) as the function does, read from that file.
describe("the copy of operator_log's mask", () => {
  const sql = readFileSync(
    new URL("../../db/logs/tests/040-operator-log.sql", import.meta.url),
    "utf8",
  );
  const table = sql.slice(sql.indexOf("INSERT INTO pg_temp.mask_case VALUES"));
  const text = "'((?:[^']|'')*)'";
  const cases = [
    ...table
      .slice(0, table.indexOf(";\n"))
      .matchAll(new RegExp(`\\(([0-9]+),\\s*${text},\\s*${text},\\s*${text}\\)`, "gu")),
  ].map(([, n, fields, expected, why]) => ({
    n: Number(n),
    fields: JSON.parse(fields!.replaceAll("''", "'")) as Record<string, unknown>,
    expected: JSON.parse(expected!.replaceAll("''", "'")) as unknown,
    why: why!.replaceAll("''", "'"),
  }));

  it("reads all 14 cases", () =>
    expect(cases.map((c) => c.n)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1)));

  it("the shape case: a request id or account kind out of shape gives null", () => {
    expect(sql).toContain(`'{"requestId": "0B7E-not-a-uuid", "accountKind": "Anonymous "`);
    const row = asOperatorLogRow(
      { event: "x", requestId: "0B7E-not-a-uuid", accountKind: "Anonymous ", fields: {} },
      1,
      "",
    );
    expect([row.requestId, row.accountKind]).toEqual([null, null]);
  });

  it.each(cases.map((c) => [c.n, c.why, c] as const))("case %d: %s", (_n, _why, c) => {
    const row = asOperatorLogRow(
      { event: "x", requestId: "y", accountKind: "z", fields: c.fields },
      1,
      "",
    );
    expect(row.fields).toEqual(c.expected);
  });
});

// The summary is what clients read in openapi/v1.json, and the README
// section says the same (review and QA on #320 at 221669b). Each check is
// shown to refuse the text of #320 at fc6432b.
const OLD_SUMMARY =
  'The operator\'s read of the log: the records of a window, at most 1000 a page, in seq order, each as the operator read (operator_log) masks it (an address only as its /24 or /48 network, no token, cookie or session value; a value the read cannot vouch for is "hidden"). The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3) or without a confirmed second factor (step 8), 401 unauthenticated without a live session (step 8).';
const OLD_README =
  "## Operatorsko čitanje događaja (DAN-843-1)\n\nFunkcija maskira svaki zapis: adresa ostaje samo kao mreža /24 ili /48, a token, kolačić ni sesija ne izlaze. Pristup odlučuje pipeline: korak 3 (mreža) i korak 8 (živa sesija i potvrđen drugi faktor).\n";

/** What the summary misses; empty when it names every refusal and the real mask. */
function summaryMisses(summary: string): string[] {
  const words = ["step 3", "live session", "operator list", "second factor", "403", "401"];
  return [
    ...words.filter((w) => !summary.includes(w)),
    ...(summary.includes("503 unavailable when step 8 cannot ask") ? [] : ["step 8 503"]),
    ...(summary.includes("a shorter one such as /8 stays") ? [] : ["shorter mask"]),
    ...(/only as its \/24 or \/48/u.test(summary) ? ["only /24 or /48"] : []),
  ];
}

/** What the README section misses; empty when it says the same and is the last section. */
function sectionMisses(section: string): string[] {
  const words = ["korak 3", "živa sesija", "popis operatora", "drugi faktor", "/24", "/48"];
  return [
    ...words.filter((w) => !section.includes(w)),
    ...["Kraća maska ostaje", "10.0.0.0/8", "korak 8 ne može pitati"].filter(
      (w) => !section.includes(w),
    ),
    ...(/samo kao mreža \/24 ili \/48/u.test(section) ? ["samo /24 ili /48"] : []),
    ...(section.slice(3).includes("\n## ") ? ["not the last section"] : []),
  ];
}

describe("the summary of ops.events.get and its README section", () => {
  const summary = ROUTES.find((r) => r.id === "ops.events.get")?.summary ?? "";
  const readme = readFileSync(new URL("../../server/contracts/README.md", import.meta.url), "utf8");
  const start = readme.indexOf("## Operatorsko čitanje događaja (DAN-843-1)");

  it("the summary names step 3 and 8, the operator list and the real mask", () =>
    expect(summaryMisses(summary)).toEqual([]));

  it("the README section is there, last, and says the same", () => {
    expect(start).toBeGreaterThan(0);
    expect(sectionMisses(readme.slice(start))).toEqual([]);
  });

  it("both checks refuse the text of #320 at fc6432b", () => {
    expect(summaryMisses(OLD_SUMMARY)).toEqual([
      "operator list",
      "step 8 503",
      "shorter mask",
      "only /24 or /48",
    ]);
    expect(sectionMisses(OLD_README)).toEqual(
      expect.arrayContaining([
        "popis operatora",
        "Kraća maska ostaje",
        "korak 8 ne može pitati",
        "samo /24 ili /48",
      ]),
    );
    expect(sectionMisses(`${OLD_README}\n## Next\n`)).toContain("not the last section");
  });
});
