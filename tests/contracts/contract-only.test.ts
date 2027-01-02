// "Ugovoreno, nije implementirano" (DAN-803, Ductus#1836 c.6905207008 t. 0.1):
// a route in CONTRACT_ONLY has a contract that clients build against on the
// fake server, and no handler on this server. A handler mounted for it while
// it is still listed fails here, so the list cannot claim a route is unserved
// when it is served. A cross-area test (docs/server-map.md §2), as
// tests/contracts/evidence-domain.test.ts; outside server/http on purpose.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CONTRACT_ONLY, ROUTES } from "../../server/contracts/index.ts";
import type {
  ActorReader,
  SettingsWriter,
  TotpAuth,
  WebAuthnCredentials,
} from "../../server/database/index.ts";
import {
  AREA_NAMES,
  createInstitutionCourseRoutesFor,
  createInstitutionUsersRoutesFor,
  createInterfaceLocaleRoutesFor,
  createDownloadsManifestRoute,
  createWorkPdfRouteFor,
  createWorkPdfWithUncitedRouteFor,
  createWorkPdfChoiceRouteFor,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRouteFor,
  createProblemReportRouteFor,
  createProblemReportsRouteFor,
  createPublicVerificationRoutesFor,
  createInstitutionAssignmentRoutesFor,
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
  createInstitutionGroupRoutesFor,
  createAdminCourseRouteFor,
  createRosterImportRoutesFor,
  createTeacherImportRoutesFor,
  createIsvuSourceRoutesFor,
  createTeacherReadRoutesFor,
  createTeacherSubmissionDetailRoutesFor,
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
  createOperatorActionRoutesFor,
  createAppStateRoutesFor,
  createOpsEventsRouteFor,
  createActionLogRoutesFor,
  createOpsBackupsRouteFor,
  createOpsApsSignInRoute,
  createOpsCertificatesRouteFor,
  createOpsStatusRouteFor,
  createAnalysisRoutesFor,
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
  createAssistantSettingRouteFor,
  createInstitutionConfigRoutesFor,
  createWorkAccessRouteFor,
  createTeacherRosterRoutesFor,
  createDeadlineExtensionRoutesFor,
  createAssessmentObjectionRoutesFor,
  createLegalHoldRoutesFor,
  createWithheldItemRoutesFor,
  createWorkDeletionRoutesFor,
  createStudentDataExportRoutesFor,
  createSubmissionWithdrawalRoutesFor,
  createStudentDeadlineHistoryRouteFor,
  createAssignmentCopyRouteFor,
  createCourseCopyRouteFor,
  createCourseOpeningRoutesFor,
  createCourseUnitRoutesFor,
  createRhythmUnitRoutesFor,
  createAiRecordRoutesFor,
  createYearOpeningRoutesFor,
  createAutotyperFlagRouteFor,
  createReviewFlagsRouteFor,
  createConsultationSlotRoutesFor,
  createWorkInterviewRoutesFor,
  createWorkInterviewPdfRouteFor,
  createMerlinRosterRoutesFor,
  createMerlinPackageRoutesFor,
  createAssistantRoutesFor,
  createPracticeFeedbackRoutesFor,
  createInterviewQuestionSuggestionRoutesFor,
  createStatementRoutesFor,
  createTeacherMentorshipRequestRoutesFor,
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
  createWorkPlanRoutesFor,
  createQualitativeMaterialsRoutesFor,
  createQualitativeSegmentsRoutesFor,
  createThesisRoutesFor,
  createThesisTopicRoutesFor,
  createRepositoryDetailsRoutesFor,
  createThesisCommitteeRoutesFor,
  createThesisOverviewRoutesFor,
  createLiveRoutesFor,
  createSuggestionRoutesFor,
  createCollaborationCommentsRouteFor,
  createRevisionRequestsRouteFor,
  createConsultationRecordRoutesFor,
  createEventDisputeRoutesFor,
  createEventExplanationRoutesFor,
  createNotificationsRoutesFor,
  createInstitutionAnnouncementRoutesFor,
  createNotificationsArchiveRoutesFor,
  createAttachmentRoutesFor,
  createResearchAttachmentRoutesFor,
  createWorkDrawingRoutesFor,
  createPushRoutesFor,
  createCourseWeeklyPlanRoutesFor,
  createCourseAnnouncementsRoutesFor,
  createMessagesRoutesFor,
  createWorkMilestonesRoutesFor,
  createMilestoneTemplateRoutesFor,
  createAssignmentRubricRoutesFor,
  createAssignmentMilestonesRoutesFor,
  createAssignmentCodeTestsRoutesFor,
  createQuestionnaireRoutesFor,
  createWorkRubricRoutesFor,
  createChangeCriteriaRoutesFor,
  createWorkTemplateRoutesFor,
  createAssignmentTemplateRoutesFor,
  createFormatRulesRoutesFor,
  createWorkRulesRoutesFor,
  createReturnForRevisionRoutesFor,
  createSourceCheckRoutesFor,
  createSourceNotebookRoutesFor,
  createSourceAnnotationRoutesFor,
  createWorkVersionRouteFor,
  createWorkCompareRouteFor,
  createAcknowledgmentRouteFor,
  createSettingsReadRoutes,
  createPersonalSettingsRoutesFor,
  createSettingsValuesPutRouteFor,
  createStudentAssignmentWorkRouteFor,
  createStudentMyAssignmentsRouteFor,
  createStudentAssignmentsProgressRouteFor,
  createStudentTaskPlanRoutesFor,
  createWritingPaceRouteFor,
  createStudentEnrollmentsRouteFor,
  createStudentMaterialsRouteFor,
  createStudentSubmissionRoutesFor,
  createReceiptPdfRoutesFor,
  createStudentNoticeRouteFor,
  createStaffAffiliationRouteFor,
  createIsvuSyncRouteFor,
  createStudentNotesRoutesFor,
  createSubmissionRouteFor,
  createProcessSummaryRouteFor,
  createStudentAccessLogRouteFor,
  createStudentAssignmentsRouteFor,
  createUpcomingDeadlinesRouteFor,
  createTeacherDeadlineCalendarRouteFor,
  createTeacherPendingSummaryRoutesFor,
  createCalendarFeedRoutesFor,
  createEvidenceLogRoutesFor,
  createStudentWriteRoutesFor,
  createTeacherFastPathRouteFor,
  createTotpRoutesFor,
  createWebAuthnRoutesFor,
  REFUSING_SIGNER,
  routesOf,
  STORAGE_NOT_CONFIGURED,
  type OperatorTrail,
} from "../../server/http/index.ts";

// The operations of DAN-803 (c.6905207008, tables of PR1 to PR6), frozen: the
// task may add only these to CONTRACT_ONLY, and each of them that has a
// contract and no handler must be there. After the task the list only shrinks.
// (`submission.submit.post`: the table's `submission.post` has no name part,
// which checkRoute refuses.)
/**
 * The course routes of DAN-852, mounted by the entry point since 852-5a, and
 * the student, version and work language routes on the same front
 * (Ductus#2028, w1119o).
 */
const INSTITUTION_COURSE_ROUTES = [
  "institution.courses.post",
  "institution.enrollment-code.post",
  "institution.enrollment-code-revocation.post",
  "institution.student-removal.post",
  "institution.student-return.post",
  "institution.work-language.post",
  "institution.student-work-language.post",
  "institution.work-work-language.post",
  "institution.work-work-language.get",
] as const;

/** The teacher's reads (Ductus#2028, w1119o), in the order of their factory. */
const TEACHER_READ_ROUTES = [
  "teacher.courses.get",
  "teacher.access.get",
  "teacher.mentorships.get",
  "teacher.mentorship.get",
  "teacher.submissions.get",
  "teacher.assignment-submissions.post",
] as const;

/** ARH-S8c: the same reads with their second versions, in the order of their factory. */
const TEACHER_READ_FACTORY = [
  "teacher.courses.get",
  "teacher.access.get",
  "teacher.mentorships.get",
  "teacher.mentorship.get",
  "teacher.submissions.get",
  "teacher.submissions-third.get",
  "teacher.assignment-submissions.post",
  "teacher.assignment-submissions-second.post",
] as const;

const LIVE_ROUTES = [
  "live.document.get",
  "live.document.put",
  "teacher.work.live.get",
  "student.work.revision-shares.get",
  "student.work.revision-shares.post",
  "student.work.revision-share.delete",
] as const;

const SUGGESTION_ROUTES = [
  "collaboration.suggestions-list.post",
  "collaboration.suggestions-list-reasons.post",
  "collaboration.suggestions.post",
  "collaboration.shared-suggestions.post",
  "collaboration.suggestion-accept.post",
  "collaboration.suggestion-reject.post",
  "collaboration.suggestion-origins.post",
] as const;

const TEACHER_ROSTER_ROUTES = [
  "teacher.course-students.get",
  "teacher.assignment-overview.get",
  "teacher.assignment-follow-up.get",
];

/** The same routes as their factory gives them, with the second versions of ARH-S8c. */
const TEACHER_ROSTER_FACTORY = [
  "teacher.course-students.get",
  "teacher.assignment-overview.get",
  "teacher.assignment-overview-second.get",
  "teacher.assignment-follow-up.get",
  "teacher.assignment-follow-up-second.get",
];

export const DAN_803: readonly string[] = [
  "student.assignments.get",
  "support.problem-report.post",
  ...["live.document.get", "live.document.put", "collaboration.comments.post"],
  ...["collaboration.revision-requests.post", "projection.process-summary.post"],
  ...["institution.enrollments.post", "institution.acknowledgment.post"],
  ...["institution.work-language.post", "institution.student-work-language.post"],
  "institution.work-work-language.post",
  "institution.work-work-language.get",
  ...["teacher.courses.get", "teacher.submissions.get", "teacher.mentorships.get"],
  ...["teacher.mentorship.get", "teacher.fast-path.post", "institution.courses.post"],
  ...["institution.course-assignments.post", "institution.enrollment-code.post"],
  ...["institution.enrollment-code-revocation.post", "institution.student-removal.post"],
  ...["institution.student-return.post", "institution.assignment-versions.post"],
  ...["institution.role-confirmation.post", "institution.role-revocation.post"],
  "submission.submit.post",
];

// The operations of DAN-806 (settings, Ductus#1836 c.6906291102), frozen the
// same way: contract now, handlers in S-1J-g.
export const DAN_806: readonly string[] = [
  "settings.catalogue.get",
  "settings.values.get",
  "settings.values.put",
];

// The operations of DAN-840-1 (WebAuthn, Ductus#1836 c.6934850911: contract
// now, handlers in 840-3), frozen the same way.
export const DAN_840: readonly string[] = [
  "auth.webauthn-challenge.post",
  "auth.webauthn-registration.post",
  "auth.webauthn-assertion.post",
];

// The operations of DAN-903 (teacher reads, Ductus#1836 c.6947962506 and
// c.6948165042: contract now, handlers later), frozen the same way.
export const DAN_903: readonly string[] = [
  "teacher.assignment-submissions.post",
  "teacher.access.get",
];

// The operations of DAN-904 (the student's access log, Ductus#1836
// c.6948327193: contract now, handler later), frozen the same way.
export const DAN_904: readonly string[] = ["student.access-log.get"];

// The operation of DAN-989-1 (the student's work state, Ductus#1836
// c.6956258999: contract now, handler in 989-2), frozen the same way.
export const DAN_989: readonly string[] = ["student.assignment-work.get"];

// The operation of DAN-931 (the download manifest, Ductus#1836 c.6960799782:
// contract now, handler in DAN-932), frozen the same way.
export const DAN_931: readonly string[] = ["downloads.manifest.get"];

// The operations of SRV-02 (the student's contracts of wave 2, Ductus#2028
// c.7008147932: contract now, handlers in SRV-10), frozen the same way.
export const SRV_02: readonly string[] = ["student.enrollments.post", "student.notice-read.post"];
/** F4-OPE-R03-SRV: the v1 enrolment of DAN-803 joins them, in the order of their factory. */
const STUDENT_WRITE_ROUTES = [...SRV_02, "institution.enrollments.post"];

// The operations of SRV-03 (the administrator's course and the groups of wave
// 4, Ductus#2028 c.7008147932: contract now, handlers in SRV-12 and SRV-15).
export const SRV_03: readonly string[] = [
  "institution.admin-courses.post",
  "institution.course-groups.get",
  "institution.course-groups.post",
  "institution.course-group-teachers.post",
];

// The operations of UGOVORI-API (every /api/v1 contract ahead of its handler,
// Ductus#2028 c.7023902063; scope c.7022752457), frozen the same way.
export const UGOVORI_API: readonly string[] = [
  "student.notice.get",
  "institution.assignment.get",
  "institution.enrollment-code-state.get",
];

// SRV-19 defines the wire shapes ahead of the handlers in SRV-22 (mounted) and SRV-24.
const SRV_19 = [
  "student.submission.get",
  "student.assignment-requirements.get",
  "student.submission-notes.get",
  "student.submission-notes.post",
];

// SRV-9B (✓ C-6, Ductus#2028 c.7041664094): the public check of a receipt,
// contract first, the route mounted by the entry point in part 4.
const SRV_9B = ["public.verification.post"];
const SRV_9C = ["student.receipt-pdf.get", "teacher.receipt-pdf.get"] as const;
const SRV_31 = ["teacher.mentorship-requests.get", "teacher.mentorship-request-decision.post"];
const SRV_1414 = ["mentorship.student-requests.get", "mentorship.student-mentor-candidates.get"];
const SRV_MENTOR_1 = [
  "mentorship.open.post",
  "mentorship.student-mentorships.get",
  "notifications.mentorship-opened.list.get",
  "work.consultation-slot-details.get",
  "work.consultation-slot-requests.post",
  "work.consultation-slot-close.post",
  "work.consultation-tasks.get",
  "work.consultation-tasks.post",
  "work.consultation-task-mark.post",
];
const SRV_1412 = ["student-work.start.post", "student-work.works.get"];
const SRV_1407 = [
  "mentorship.requests.post",
  "mentorship.request-approve.post",
  "mentorship.request-decline.post",
  "mentorship.request-withdraw.post",
];
const SRV_1408 = [
  "institution.teaching-team.get",
  "institution.teaching-team-view.get",
  "institution.teaching-team-candidates.get",
  "institution.teaching-team.post",
  "institution.teaching-group-members.put",
];
const SRV_1413 = ["mentorship.notes.get", "mentorship.notes.post"];
// NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's work and the student's notice.
const NF_A_MENTOR_PRIJENOS = [
  "mentorship.transfer-preview.get",
  "mentorship.transfer.post",
  "mentorship.mentor-changes.list.get",
];
// NAS-ROK-1-SRV: the end of a role and the work of people without one.
const ROLE_ENDS = [
  "institution.role-expiry.get",
  "institution.role-expiries.get",
  "institution.work-without-role.get",
];
// NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute and the student's notice.
const NF_A_MENTOR_ZAMJENA = [
  "mentorship.substitution.post",
  "mentorship.substitutions.get",
  "mentorship.substitution-decision.post",
  "mentorship.substitution-end.post",
  "mentorship.substitute-notices.list.get",
];
const SRV_F4_MEN_R09 = ["mentorship.working-style.get", "mentorship.working-style.put"];
// SRV-V19-DNEVNIK-RUTE: the six routes of the practice journal.
const SRV_V19_DNEVNIK = [
  "practice.placements.post",
  "practice.placements.get",
  "practice.entries.get",
  "practice.entries.post",
  "practice.signoffs.post",
  "practice.signoffs.get",
];
// SRV-V19-GRUPA-RUTE: the nine routes of the work teams.
const SRV_V19_GRUPA = [
  "institution.assignment-team-setting.put",
  "institution.assignment-team-setting.get",
  "student.work-team.get",
  "student.work-team.post",
  "teacher.work-teams.get",
  "teacher.work-teams.post",
  "teacher.work-teams-second.post",
  "teacher.work-team-member.post",
  "student.work-team-contribution.get",
  "teacher.work-team-contribution.get",
  "student.work-team-document.get",
  "teacher.work-team-document.get",
];
// SRV-V19-RECENZIJA-RUTE: the routes of the anonymous peer review.
const SRV_V19_RECENZIJA = [
  "peer-review.round.put",
  "peer-review.round.get",
  "peer-review.allocate.post",
  "peer-review.teacher-overview.get",
  "peer-review.review.get",
  "peer-review.moderation.post",
  "peer-review.review-withdrawal.post",
  "student.peer-review-tasks.get",
  "student.peer-review-work.get",
  "student.peer-review.post",
  "student.peer-reviews-received.get",
  "student.peer-review-response.post",
  "peer-review.calibration-sample.post",
  "peer-review.calibration-overview.get",
  "student.peer-review-calibration.get",
  "student.peer-review-calibration-rating.post",
  "student.peer-review-usefulness.post",
];
// SRV-V18-KODIRANJE-SIFRARNIK: the four routes of the codebook of qualitative coding.
const SRV_V18_SIFRARNIK = [
  "student.qual-codes.get",
  "student.qual-codes.post",
  "student.qual-code.patch",
  "student.qual-code.delete",
];
// SRV-V18-KODIRANJE-GRADIVO: the four routes of the material of qualitative coding.
const SRV_V18_GRADIVO = [
  "student.qual-materials.get",
  "student.qual-materials.post",
  "student.qual-material.get",
  "student.qual-material.delete",
];
// SRV-V18-KODIRANJE-OZNAKE: the passages marked in a material and the export of the coding.
const SRV_V18_OZNAKE = [
  "student.qual-segments.get",
  "student.qual-segments.post",
  "student.qual-segment.delete",
  "student.qual-export.get",
];
// SRV-F4-PM2-R15: the two routes of the plan of a work; SRV-PLAN-VERZIJA: and the two of its version.
const SRV_F4_PLAN = [
  "work.plan.get",
  "work.plan.put",
  "work.plan.state.get",
  "work.plan.state.put",
];
const SRV_MENTOR_2 = [
  "work.submission-acceptance.get",
  "work.submission-acceptance.put",
  "institution.thesis-forms.get",
  "institution.thesis-forms.post",
  "institution.thesis-settings.get",
  "institution.thesis-settings.put",
  "work.thesis-forms.get",
  "work.thesis-form.put",
  "work.mentor-consent.get",
  "work.mentor-consent.put",
  "work.thesis-stage.get",
  "work.thesis-stage.put",
];
const SRV_V16_TEMA = [
  "work.thesis-topic.get",
  "work.thesis-topic.put",
  "work.thesis-topic-decision.post",
];
const ED_NOV_02 = ["work.repository-details.get", "work.repository-details.put"];
const SRV_V16_POVJERENSTVO = ["work.thesis-committee.get", "work.thesis-committee.put"];
const SRV_V16_POPIS = [
  // NF-A-IZVJESCE-DEKANAT-SRV: the counts per group for the dean's office, JSON and CSV.
  "institution.thesis-report.get",
  "institution.thesis-report-csv.get",
  // SRV-IZVJESCA-USTANOVE-DODATAK: the report by week and study programme, and its totals.
  "institution.thesis-report-filtered.get",
  "institution.thesis-report-filtered-csv.get",
  "institution.thesis-report-totals-csv.get",
  "institution.thesis-overview.get",
];
// The teacher contracts of SRV-27 (Ductus#2028 c.7009405737): contract now,
// handlers in SRV-29, SRV-30 and SRV-31.
const SRV_27 = [
  "teacher.course-students.get",
  "teacher.assignment-overview.get",
  "teacher.assignment-follow-up.get",
  "teacher.submission-receipt.get",
  "teacher.submission-receipt-second.get",
  ...SRV_31,
] as const;

// The operation of DAN-843-1 (the operator's read of events, Ductus#2028
// OPSEG c.6979453212: contract in 843-1, handler mounted in 843-2), frozen the
// same way.
export const DAN_843: readonly string[] = ["ops.events.get"];

// ARH-A3 (ductura/.github docs/plan/ARHITEKTURA-ULOGA.md §4): the contracts
// that tests/contracts/ops-events-step-8.test.ts found without a handler in
// server/server.ts, frozen the same way.
const ARH_A3: readonly string[] = [
  "institution.users.get",
  "student.work-profile.get",
  "student.work-profile.patch",
  "teacher.work-profile.get",
];

// RAZ-4-ULOGE-UGOVOR-SRV (Ductus#2077 c.7926643672): the contract alone; the
// handler follows with RAZ-4-ULOGE-SRV. Frozen the same way.
const RAZ_4: readonly string[] = ["work.sentence-roles.get"];
// HR-1 (D-340, Ductus#2085): the search of Hrcak, frozen the same way; the
// handler follows with HR-4.
const HR_1: readonly string[] = ["sources.hrcak-search.post"];
// ED-POB-161-SRV (ductura/.github#383): the PDF for printing, frozen the same way;
// the handler follows with the export for printing.
const ED_POB_161: readonly string[] = ["work.export-pdf-print.get"];

/** Every route a task has put on the list; nothing else may be there. */
const FROZEN: readonly string[] = [
  ...[...DAN_803, ...DAN_806, ...DAN_840, ...DAN_903, ...DAN_904],
  ...[...DAN_989, ...DAN_931, ...SRV_02, ...SRV_03, ...UGOVORI_API, ...SRV_19, ...SRV_9B],
  ...SRV_9C,
  ...SRV_27,
  ...DAN_843,
  ...ARH_A3,
  ...RAZ_4,
  ...HR_1,
  ...ED_POB_161,
];

// Routes the entry point mounts itself, over a database the areas cannot be
// given (DAN-826-2b): the exact call server/server.ts must hold, and the
// route id its factory gives. A call with another writer, or one commented
// out, is not a mount.
const NO_WRITER: SettingsWriter = { setValue: () => Promise.reject(new Error("no writer")) };
const NO_TRAIL: OperatorTrail = () => Promise.reject(new Error("no trail"));
const NO_ACTOR = { withActor: () => Promise.reject(new Error("no database")) };
const NO_MAIN = { ...NO_ACTOR, settingsWriter: NO_WRITER };
const NO_OPERATOR_LOG = { operatorLog: () => Promise.reject(new Error("no database")) };
const NO_READER = {} as ActorReader;
const NO_WEBAUTHN = { ...NO_ACTOR, webauthnCredentials: {} as WebAuthnCredentials };
const NO_TOTP = { ...NO_ACTOR, totp: {} as TotpAuth & { status: never } };
const ENTRY_MOUNTED: readonly { call: string; ids: string[]; routes: () => string[] }[] = [
  {
    call: "createWorkPdfRouteFor(databases.main, process.env.DUCTURA_PDF_RENDERER_ORIGIN, imageStore)",
    ids: ["work.export-pdf.get"],
    routes: () => [createWorkPdfRouteFor(NO_ACTOR, undefined).contract.id],
  },
  {
    // ED-POB-106: the same PDF with the uncited sources the student lists.
    call: [
      "createWorkPdfWithUncitedRouteFor(",
      "          databases.main,",
      "          process.env.DUCTURA_PDF_RENDERER_ORIGIN,",
      "          imageStore,",
      "        )",
    ].join("\n"),
    ids: ["work.export-pdf-with-uncited.get"],
    routes: () => [createWorkPdfWithUncitedRouteFor(NO_ACTOR, undefined).contract.id],
  },
  {
    // ED-POB-115: the same PDF with or without the marker colors.
    call: [
      "createWorkPdfChoiceRouteFor(",
      "          databases.main,",
      "          process.env.DUCTURA_PDF_RENDERER_ORIGIN,",
      "          imageStore,",
      "        )",
    ].join("\n"),
    ids: ["work.export-pdf-choice.get"],
    routes: () => [createWorkPdfChoiceRouteFor(NO_ACTOR, undefined).contract.id],
  },
  {
    // NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository.
    call: "createRepositoryPackageRouteFor(databases.main, process.env.DUCTURA_PDF_RENDERER_ORIGIN)",
    ids: ["work.repository-package.get"],
    routes: () => [createRepositoryPackageRouteFor(NO_ACTOR, undefined).contract.id],
  },
  {
    // ED-NOV-02-SRV: the second version of the package, with the record of the student.
    call: [
      "createRepositoryPackageSecondRouteFor(",
      "        databases.main,",
      "        process.env.DUCTURA_PDF_RENDERER_ORIGIN,",
      "      )",
    ].join("\n"),
    ids: ["work.repository-package-second.get"],
    routes: () => [createRepositoryPackageSecondRouteFor(NO_ACTOR, undefined).contract.id],
  },
  {
    call: "createStudentAssignmentWorkRouteFor(databases.main)",
    ids: ["student.assignment-work.get"],
    routes: () => [createStudentAssignmentWorkRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createStudentMyAssignmentsRouteFor(databases.main)",
    ids: ["student.my-assignments.get"],
    routes: () => [createStudentMyAssignmentsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createStudentAssignmentsProgressRouteFor(databases.main)",
    ids: ["student.assignment-progress.get"],
    routes: () => [createStudentAssignmentsProgressRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createStudentTaskPlanRoutesFor(databases.main)",
    ids: [
      "student.assignment-plan.get",
      "student.assignment-plan.put",
      "student.assignment-plan-suggestion.get",
    ],
    routes: () => createStudentTaskPlanRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createWritingPaceRouteFor(databases.main)",
    ids: ["student.assignment-writing-pace.get"],
    routes: () => [createWritingPaceRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createStudentEnrollmentsRouteFor(databases.main)",
    ids: ["student.enrollments.get"],
    routes: () => [createStudentEnrollmentsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createStudentMaterialsRouteFor(databases.main)",
    ids: ["student.materials.list.get"],
    routes: () => [createStudentMaterialsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createStudentNotesRoutesFor(databases.main)",
    ids: [
      "student.submission-notes.get",
      "student.submission-notes.post",
      "student.source-self-reports.post",
    ],
    routes: () => createStudentNotesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createSettingsValuesPutRouteFor(databases.main, operatorTrail)",
    ids: ["settings.values.put"],
    routes: () => [createSettingsValuesPutRouteFor(NO_MAIN, NO_TRAIL).contract.id],
  },
  {
    call: "createSettingsReadRoutes(databases.main)",
    ids: ["settings.catalogue.get", "settings.values.get"],
    routes: () =>
      createSettingsReadRoutes({ ...NO_ACTOR, actorReader: NO_READER }).map(
        (route) => route.contract.id,
      ),
  },
  {
    call: "createPersonalSettingsRoutesFor(databases.main)",
    ids: ["settings.personal.get", "settings.personal.patch"],
    routes: () => createPersonalSettingsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createInterfaceLocaleRoutesFor(databases.main)",
    ids: ["profile.interface-locale.get", "profile.interface-locale.post"],
    routes: () => createInterfaceLocaleRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // DAN-932: the download manifest over the release configuration built in.
    call: "createDownloadsManifestRoute()",
    ids: ["downloads.manifest.get"],
    routes: () => [createDownloadsManifestRoute().contract.id],
  },
  {
    // DAN-851-2d2a: the problem report over the main database.
    call: "createProblemReportRouteFor(databases.main)",
    ids: ["support.problem-report.post"],
    routes: () => [createProblemReportRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createProblemReportsRouteFor(databases.main)",
    ids: ["support.problem-reports.post"],
    routes: () => [createProblemReportsRouteFor(NO_ACTOR).contract.id],
  },
  {
    // DAN-852-5a: the three course routes over the main database.
    call: "createInstitutionCourseRoutesFor(databases.main)",
    ids: [...INSTITUTION_COURSE_ROUTES],
    routes: () => createInstitutionCourseRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createEnrollmentCodeStateRouteFor(databases.main)",
    ids: ["institution.enrollment-code-state.get"],
    routes: () => [createEnrollmentCodeStateRouteFor(NO_ACTOR).contract.id],
  },
  {
    // ARH-SRV-8: the users of the institution (ADM-KOR-1-SRV).
    call: "...createInstitutionUsersRoutesFor(databases.main, consoleLog)",
    ids: ["institution.users.get", "institution.users-search.get"],
    routes: () => createInstitutionUsersRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-ULOGA-POTVRDA-OPOZIV: the administrator confirms and revokes a teacher role.
    call: "createTeacherRoleRoutesFor(databases.main)",
    ids: ["institution.role-confirmation.post", "institution.role-revocation.post"],
    routes: () => createTeacherRoleRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorshipTransferRoutesFor(databases.main)",
    ids: NF_A_MENTOR_PRIJENOS,
    routes: () => createMentorshipTransferRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // PRISTUP-ODLAZAK-SRV: the administrator offboards a person who leaves the institution.
    call: "...createPersonOffboardingRoutesFor(databases.main)",
    ids: ["institution.person-offboarding.post"],
    routes: () => createPersonOffboardingRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // PRISTUP-ROK-SRV: the administrator gives a role an end date or takes it away.
    call: "...createRoleExpiryRoutesFor(databases.main)",
    ids: ["institution.role-expiry.post"],
    routes: () => createRoleExpiryRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // NAS-ROK-1-SRV: the end of a role and the work of people without one.
    call: "...createRoleEndsRoutesFor(databases.main, consoleLog)",
    ids: ROLE_ENDS,
    routes: () => createRoleEndsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // IDN-1-SRV: the institution confirms a student's study status.
    call: "...createStudyConfirmationRoutesFor(databases.main, consoleLog)",
    ids: ["institution.study-status.get", "institution.study-status.post"],
    routes: () => createStudyConfirmationRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorSubstitutionRoutesFor(databases.main)",
    ids: NF_A_MENTOR_ZAMJENA,
    routes: () => createMentorSubstitutionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-14: a course's new assignment and an assignment's next version.
    call: "createInstitutionAssignmentRoutesFor(databases.main, recordTeaching)",
    ids: ["institution.course-assignments.post", "institution.assignment-versions.post"],
    routes: () => createInstitutionAssignmentRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createAssignmentCurrentVersionRouteFor(databases.main)",
    ids: ["institution.assignment.get"],
    routes: () => [createAssignmentCurrentVersionRouteFor(NO_ACTOR).contract.id],
  },
  {
    // ARH-S9a: the current version of a mentorship's assignment.
    call: "createMentorshipAssignmentRouteFor(databases.main)",
    ids: ["mentorship.assignment.get"],
    routes: () => [createMentorshipAssignmentRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createAssignmentGradeRouteFor(databases.main)",
    ids: ["teacher.assignment-grade.get"],
    routes: () => [createAssignmentGradeRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-12: the administrator's course over the main database.
    call: "createAdminCourseRouteFor(databases.main)",
    ids: ["institution.admin-courses.post"],
    routes: () => [createAdminCourseRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-ADMIN-2: the administrator's roster import, preview and confirmation.
    call: "...createRosterImportRoutesFor(databases.main)",
    ids: ["institution.roster-imports.post", "institution.roster-import-confirm.post"],
    routes: () => createRosterImportRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // NF-A-UVOZ-NASTAVNIKA-SRV: the administrator's teacher import, preview, confirmation and read.
    call: "...createTeacherImportRoutesFor(databases.main)",
    ids: [
      "institution.teacher-imports.post",
      "institution.teacher-import-confirm.post",
      "institution.teacher-import.get",
    ],
    routes: () => createTeacherImportRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-V22-ISVU-POPIS: the trial ISVU source's courses and the preview of a course's students.
    call: "...createIsvuSourceRoutesFor(databases.main, { local: SECURITY.local })",
    ids: [
      "institution.isvu-courses.get",
      "institution.isvu-roster-imports.post",
      "teacher.isvu-grades-preview.post",
      "teacher.isvu-grades-confirm.post",
    ],
    routes: () => createIsvuSourceRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-15: a course's seminar groups and their teachers.
    call: "createInstitutionGroupRoutesFor(databases.main)",
    ids: [
      "institution.course-groups.get",
      "institution.course-groups.post",
      "institution.course-group-teachers.post",
    ],
    routes: () => createInstitutionGroupRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-13: the teacher's courses and access over the main database.
    call: "createTeacherReadRoutesFor(databases.main)",
    ids: [...TEACHER_READ_FACTORY],
    routes: () => createTeacherReadRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createCourseAggregateRouteFor(databases.main)",
    ids: ["course.aggregate.get"],
    routes: () => [createCourseAggregateRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createFacultyRuleRoutesFor(databases.main)",
    ids: [
      "institution.faculty-rules.get",
      "institution.faculty-rules.post",
      "institution.faculty-rules.student.get",
    ],
    routes: () => createFacultyRuleRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createFacultyExamTermRoutesFor(databases.main)",
    ids: [
      "institution.faculty-exam-terms.get",
      "institution.faculty-exam-terms.post",
      "institution.faculty-exam-terms.delete",
    ],
    routes: () => createFacultyExamTermRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createFacultyExamTermV2RoutesFor(databases.main)",
    ids: [
      "institution.faculty-exam-terms.second.get",
      "institution.faculty-exam-terms.second.post",
      "institution.faculty-exam-terms.second.student.get",
    ],
    routes: () => createFacultyExamTermV2RoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createFacultyExamTermProposalRoutesFor(databases.main)",
    ids: [
      "institution.faculty-exam-term-proposals.get",
      "institution.faculty-exam-term-proposals.post",
      "institution.faculty-exam-term-proposals.confirm.post",
      "institution.faculty-exam-term-proposals.reject.post",
    ],
    routes: () => createFacultyExamTermProposalRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createCourseRolloutRoutesFor(databases.main)",
    ids: [
      "institution.course-rollouts.get",
      "institution.course-rollout.put",
      "institution.course-rollout.delete",
    ],
    routes: () => createCourseRolloutRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // SRV-ME-PINS: the signed-in person's pinned places.
    call: "...createMePinsRoutesFor(databases.main)",
    ids: ["me.pins.get", "me.pins.put"],
    routes: () => createMePinsRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // SRV-SLIKA: the signed-in person's own profile photo.
    call: "...createProfilePhotoRoutesFor(databases.main)",
    ids: [
      "me.profile-photo.get",
      "me.profile-photo-image.get",
      "me.profile-photo.put",
      "me.profile-photo.delete",
    ],
    routes: () => createProfilePhotoRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // SRV-STANJE: the presence of the signed-in person.
    call: "...createProfilePresenceRoutesFor(databases.main)",
    ids: ["profile.presence.get", "profile.presence.put"],
    routes: () => createProfilePresenceRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createProfileAppearanceRoutesFor(databases.main)",
    ids: ["profile.appearance.get", "profile.appearance.put"],
    routes: () => createProfileAppearanceRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // POST-SRV-ODSUTNOST: the away period of the signed-in person.
    call: "...createProfileAwayRoutesFor(databases.main)",
    ids: ["profile.away.get", "profile.away.put"],
    routes: () => createProfileAwayRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // PROC-DODATAK-SRV: the add-in for Word and LibreOffice (off in production).
    call: "...createAddinLinkRoutesFor(databases.main, { enabled: addinReceptionMounted(SECURITY) })",
    ids: [
      "student.addin-link.post",
      "student.addin-link.get",
      "student.addin-link.delete",
      "student.addin-record.get",
      "addin.pair.post",
      "addin.records.post",
    ],
    routes: () => createAddinLinkRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "createAssistantSettingRouteFor(databases.main)",
    ids: ["institution.assistant-setting.get"],
    routes: () => [createAssistantSettingRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createInstitutionConfigRoutesFor(databases.main)",
    ids: ["institution.config.get", "institution.config-versions.post"],
    routes: () => createInstitutionConfigRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createAnalysisRoutesFor(databases.main, { enabled: ANALYSIS_LOCAL })",
    ids: ["analysis.catalogue.get", "analysis.runs.post"],
    routes: () => createAnalysisRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "createPilotMetricsRouteFor(databases.main)",
    ids: ["ops.pilot-metrics.get"],
    routes: () => [createPilotMetricsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createInstitutionUsageMetricsRouteFor(databases.main)",
    ids: ["institution.usage-metrics.get"],
    routes: () => [createInstitutionUsageMetricsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createMentorWorkloadRouteFor(databases.main)",
    ids: ["institution.mentor-workload.get"],
    routes: () => [createMentorWorkloadRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createInstitutionReportsRouteFor(databases.main)",
    ids: ["institution.reports-export.get"],
    routes: () => [createInstitutionReportsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createAppAdminRouteFor(databases.main)",
    ids: ["app-admin.me.get"],
    routes: () => [createAppAdminRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createFeedbackSnippetRoutesFor(databases.main)",
    ids: [
      "teacher.feedback-snippets.get",
      "teacher.feedback-snippets.post",
      "teacher.feedback-snippets.put",
      "teacher.feedback-snippets.delete",
    ],
    routes: () => createFeedbackSnippetRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createTeacherEditorRoutesFor(databases.main)",
    ids: [
      "teacher.comment-bank-usage.get",
      "teacher.comment-bank-use.post",
      "work.revision-plans.get",
      "work.revision-plans.post",
      "work.revision-plan-steps.post",
    ],
    routes: () => createTeacherEditorRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createRevisionPlanMarksRoutesFor(databases.main)",
    ids: [
      "work.marked-revision-plans.post",
      "work.revision-plan-marks.get",
      "work.revision-plan-review.post",
    ],
    routes: () => createRevisionPlanMarksRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createLektaFacultyRequestRoutesFor(databases.main)",
    ids: ["lekta.faculty-requests.post", "app-admin.lekta-faculty-requests.get"],
    routes: () => createLektaFacultyRequestRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createLektaEditorRepairRoutesFor(databases.main)",
    ids: [
      "app-admin.lekta-editor-repair.get",
      "app-admin.lekta-editor-repair.put",
      "lekta.editor-repair.get",
    ],
    routes: () => createLektaEditorRepairRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createInstitutionUsageRouteFor(databases.main)",
    ids: ["ops.institution-usage.get"],
    routes: () => [createInstitutionUsageRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createSessionsLiveRoutesFor(databases.main, consoleLog)",
    ids: ["ops.sessions-live.get", "institution.sessions-live.get"],
    routes: () => createSessionsLiveRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    // POST-SRV-MOJE-SESIJE: the own sessions of the signed-in person.
    call: "...createProfileSessionsRoutesFor(databases.main, consoleLog)",
    ids: [
      "profile.sessions.get",
      "profile.session-close.post",
      "profile.sessions-close-others.post",
    ],
    routes: () => createProfileSessionsRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createOperatorActionRoutesFor(databases.main)",
    ids: [
      "ops.operator-actions.get",
      "institution.operator-actions.get",
      "ops.operator-actions-second.get",
      "institution.operator-actions-second.get",
    ],
    routes: () => createOperatorActionRoutesFor(NO_ACTOR).map((r) => r.contract.id),
  },
  {
    call: "...createAppStateRoutesFor(databases.main, { ...consoleLog, trail: operatorTrail })",
    ids: ["platform.app-state.get", "ops.app-state.get", "ops.app-state.put"],
    routes: () => createAppStateRoutesFor(NO_ACTOR, { trail: NO_TRAIL }).map((r) => r.contract.id),
  },
  {
    call: "createOpsEventsRouteFor(databases.logsReader, databases.main)",
    ids: ["ops.events.get"],
    routes: () => [
      createOpsEventsRouteFor(NO_OPERATOR_LOG, { actorReader: NO_READER }).contract.id,
    ],
  },
  {
    call: "...createActionLogRoutesFor(databases.main, databases.logsReader, consoleLog)",
    ids: [
      "ops.action-log.get",
      "institution.action-log.get",
      "teacher.course-action-log.get",
      "student.action-log.get",
      "institution.action-log-export.get",
    ],
    routes: () =>
      createActionLogRoutesFor(NO_ACTOR, {
        actionLog: () => Promise.reject(new Error("no database")),
      }).map((r) => r.contract.id),
  },
  {
    call: "createOpsStatusRouteFor(databases.main, {",
    ids: ["ops.status.get"],
    routes: () => [
      createOpsStatusRouteFor(
        { actorReader: NO_READER },
        { serverVersion: "0.0.0", release: { tag: null, commit: null, builtAt: null } },
      ).contract.id,
    ],
  },
  {
    call: "createOpsBackupsRouteFor(databases.main, process.env)",
    ids: ["ops.backups.get"],
    routes: () => [createOpsBackupsRouteFor({ actorReader: NO_READER }, {}).contract.id],
  },
  {
    call: "createOpsApsSignInRoute({ env: process.env })",
    ids: ["ops.aps-sign-in.get"],
    routes: () => [createOpsApsSignInRoute({ env: {} }).contract.id],
  },
  {
    call: "createOpsCertificatesRouteFor(databases.main, APP_ORIGIN)",
    ids: ["ops.certificates.get"],
    routes: () => [createOpsCertificatesRouteFor({ actorReader: NO_READER }, null).contract.id],
  },
  {
    call: "createRetentionRouteFor(databases.main)",
    ids: ["institution.retention.get"],
    routes: () => [createRetentionRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createWorkAccessRouteFor(databases.main)",
    ids: ["work.access.get"],
    routes: () => [createWorkAccessRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "createTeacherRosterRoutesFor(databases.main)",
    ids: TEACHER_ROSTER_FACTORY,
    routes: () => createTeacherRosterRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createTeacherSubmissionDetailRoutesFor(databases.main)",
    ids: ["teacher.submission-detail.get", "teacher.submission-detail-second.get"],
    routes: () =>
      createTeacherSubmissionDetailRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1108: the deadline extensions of an assignment over the main database.
    call: "...createDeadlineExtensionRoutesFor(databases.main, recordTeaching)",
    ids: [
      "teacher.deadline-extensions.get",
      "teacher.deadline-extension.post",
      // SRV-NF4-IZNIMKA-ZAPIS: the late-submission exceptions share the port.
      "teacher.late-exceptions.get",
      "teacher.late-exception.post",
      "student.late-exceptions.get",
      // NF-S-PRODULJ-SRV: the students' requests over the same database.
      "student.deadline-requests.get",
      "student.deadline-request.post",
      "student.deadline-request.delete",
      "teacher.deadline-requests.get",
      "teacher.deadline-request-decision.post",
      // NF-N-SKUPNO-SRV: the extension for hand-picked students over the same database.
      "teacher.deadline-extension-some.post",
      // STU-PRODUZENJE-ZAHTJEV: the requests for a longer deadline with a reason of N-13.
      "student.extension-requests.get",
      "student.extension-requests-second.get",
      "student.extension-request.post",
      "student.extension-request.delete",
      "teacher.extension-requests.get",
      "teacher.extension-requests-second.get",
      "teacher.extension-request-decision.post",
      // TIM-ROK-IZNIMKA-SRV: a work team's extension or late exception over the same database.
      "teacher.team-deadline-grants.get",
      "teacher.team-deadline-grant.post",
    ],
    routes: () => createDeadlineExtensionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // NF-N-PRIGOVOR-SRV: the objection to a published assessment, the answer and the trail.
    call: "...createAssessmentObjectionRoutesFor(databases.main)",
    ids: [
      "student.assessment-objections.get",
      "student.assessment-objection.post",
      "teacher.assessment-objections.get",
      "teacher.assessment-objection-answer.post",
      "institution.assessment-objection-trail.get",
    ],
    routes: () => createAssessmentObjectionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1306: the legal holds of the institution over the main database.
    call: "...createLegalHoldRoutesFor(databases.main)",
    ids: [
      "institution.legal-holds.get",
      "institution.legal-holds.post",
      "institution.legal-hold-release.post",
    ],
    routes: () => createLegalHoldRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // R-152: the withheld items of a legal hold over the main database.
    call: "...createWithheldItemRoutesFor(databases.main)",
    ids: ["institution.withheld-items.get", "institution.withheld-items.post"],
    routes: () => createWithheldItemRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // ARH-D2: the trash of drafts and the deletion requests over the main database.
    call: "...createWorkDeletionRoutesFor(databases.main)",
    ids: [
      "student.work-trash.post",
      "student.work-restore.post",
      "student.trash.get",
      "student.work-deletion-request.post",
      "student.deletion-requests.get",
      "institution.deletion-requests.get",
      "institution.deletion-request-approve.post",
      "institution.deletion-request-reject.post",
    ],
    routes: () => createWorkDeletionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1308: the student data export through the registry office over the main database.
    call: "...createStudentDataExportRoutesFor(databases.main, process.env, process.cwd())",
    ids: [
      "institution.student-data-exports.get",
      "institution.student-data-export-students.get",
      "institution.student-data-exports.post",
      "institution.student-data-exports-approve.post",
      "student.data-export.get",
      "student.data-exports.post",
    ],
    routes: () =>
      createStudentDataExportRoutesFor(NO_ACTOR as never, {}, ".").map(
        (route) => route.contract.id,
      ),
  },
  {
    call: "createStudentDeadlineHistoryRouteFor(databases.main)",
    ids: ["student.deadline-history.get"],
    routes: () => [createStudentDeadlineHistoryRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-1903: withdrawal, the histories and the teacher's switch, with the submission's signer.
    call: "...createSubmissionWithdrawalRoutesFor(databases.main, evidenceDeps)",
    ids: [
      "student.submission-withdrawal.post",
      "student.submission-withdrawal.get",
      "student.submission-history.get",
      "teacher.submission-history.get",
      "teacher.submission-history-second.get",
      "teacher.submission-history-third.get",
      "teacher.submission-withdrawal.get",
      "teacher.submission-withdrawal.post",
    ],
    routes: () =>
      createSubmissionWithdrawalRoutesFor(NO_ACTOR, { signer: REFUSING_SIGNER }).map(
        (route) => route.contract.id,
      ),
  },
  {
    // SRV-1904 (P-D4): copying an assignment over the main database.
    call: "createAssignmentCopyRouteFor(databases.main, recordTeaching)",
    ids: ["teacher.assignment-copy.post"],
    routes: () => [createAssignmentCopyRouteFor(NO_ACTOR).contract.id],
  },
  {
    // FUN-KOPIJA-SRV: copying the assignments of a course over the main database.
    call: "createCourseCopyRouteFor(databases.main, recordTeaching)",
    ids: ["teacher.course-assignments-copy.post"],
    routes: () => [createCourseCopyRouteFor(NO_ACTOR).contract.id],
  },
  {
    // NAS-KOLEGIJ-SRV: a teacher opens a course; the administrator lists and resolves the openings.
    call: "...createCourseOpeningRoutesFor(databases.main)",
    ids: [
      "teacher.course-openings.post",
      "institution.admin-course-openings.get",
      "institution.admin-course-opening-resolution.post",
      "institution.admin-course-handover.post",
    ],
    routes: () => createCourseOpeningRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // FAK-15-SRV: the administrator reads and sets which faculty (unit) runs a course.
    call: "...createCourseUnitRoutesFor(databases.main)",
    ids: ["institution.admin-course-units.get", "institution.admin-course-unit.put"],
    routes: () => createCourseUnitRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // RITAM-ROK-SRV: the administrator switches the rhythm of typing per faculty (unit).
    call: "...createRhythmUnitRoutesFor(databases.main)",
    ids: ["institution.admin-rhythm-units.get", "institution.admin-rhythm-unit.put"],
    routes: () => createRhythmUnitRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // FAK-10-SRV: the administrator publishes what each faculty (unit) writes about AI.
    call: "...createAiRecordRoutesFor(databases.main)",
    ids: [
      "institution.admin-ai-records.get",
      "institution.admin-ai-record.put",
      "institution.admin-ai-record-check.post",
    ],
    routes: () => createAiRecordRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // NF-A-NOVA-GODINA-SRV: the administrator prepares and confirms the opening of a year.
    call: "...createYearOpeningRoutesFor(databases.main)",
    ids: ["institution.admin-year-opening-preview.post", "institution.admin-year-openings.post"],
    routes: () => createYearOpeningRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1109: the Merlin roster of an assignment and its CSV over the main database.
    call: "...createMerlinRosterRoutesFor(databases.main)",
    ids: [
      "teacher.merlin-roster.get",
      "teacher.merlin-roster-second.get",
      "teacher.merlin-roster-csv.get",
    ],
    routes: () => createMerlinRosterRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1110: the Merlin package of an assignment and its download over the main database.
    call: "...createMerlinPackageRoutesFor(databases.main)",
    ids: [
      "teacher.merlin-packages.post",
      "teacher.merlin-package.get",
      "teacher.merlin-package-download.get",
    ],
    routes: () => createMerlinPackageRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-1204: the AI assistant proxy; no provider in production (ai_disabled).
    call: "...createAssistantRoutesFor(databases.main, assistantProvider)",
    ids: ["student.assistant-request.post", "student.assistant-conversation.get"],
    routes: () => createAssistantRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // FUN-ASISTENT-POVRATNA-SRV: feedback on a practice assignment, the same provider.
    call: "...createPracticeFeedbackRoutesFor(databases.main, assistantProvider)",
    ids: [
      "student.practice-feedback.post",
      "teacher.practice-feedback.get",
      "teacher.practice-feedback.put",
    ],
    routes: () => createPracticeFeedbackRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // PROC-RAZGOVOR-SRV: suggested questions for the conversation, the same provider.
    call: "...createInterviewQuestionSuggestionRoutesFor(databases.main, assistantProvider)",
    ids: ["work.interview-question-suggestions.post"],
    routes: () =>
      createInterviewQuestionSuggestionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createStatementRoutesFor(databases.main)",
    ids: [
      "student.declaration.get",
      "student.declaration-conversations.get",
      "student.declaration.put",
      "student.declaration-attachments.post",
      "student.declaration-second.get",
      "student.declaration-second.put",
      "student.declaration-third.get",
      "student.declaration-third.put",
    ],
    routes: () => createStatementRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createTeacherMentorshipRequestRoutesFor(databases.main)",
    ids: SRV_31,
    routes: () =>
      createTeacherMentorshipRequestRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createConsultationSlotRoutesFor(databases.main)",
    ids: [
      "work.consultation-slots.get",
      "work.consultation-slots.post",
      "work.consultation-slots.patch",
    ],
    routes: () => createConsultationSlotRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkInterviewRoutesFor(databases.main)",
    ids: [
      "work.interview.get",
      "work.interview-questions.post",
      "work.interview-questions.delete",
      "work.interview-question-close.post",
      "work.interview-question-criterion.put",
      "work.interview-invite.post",
      "work.interview-appointment.put",
      "work.interview-held.post",
      "work.interview-explanations.post",
      "work.interview-notes.post",
    ],
    routes: () => createWorkInterviewRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createWorkInterviewPdfRouteFor(databases.main)",
    ids: ["work.interview-pdf.get"],
    routes: () => [createWorkInterviewPdfRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createMentorshipRequestRoutesFor(databases.main)",
    ids: SRV_1407,
    routes: () => createMentorshipRequestRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorshipStudentRoutesFor(databases.main)",
    ids: SRV_1414,
    routes: () => createMentorshipStudentRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorshipConsultationRoutesFor(databases.main)",
    ids: SRV_MENTOR_1,
    routes: () => createMentorshipConsultationRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createStudentWorkRoutesFor(databases.main)",
    ids: SRV_1412,
    routes: () => createStudentWorkRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createKeyDatesRoutesFor(databases.main)",
    ids: ["mentorship.key-dates.get"],
    routes: () => createKeyDatesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createTeachingTeamRoutesFor(databases.main)",
    ids: SRV_1408,
    routes: () => createTeachingTeamRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorWorkingStyleRoutesFor(databases.main)",
    ids: SRV_F4_MEN_R09,
    routes: () => createMentorWorkingStyleRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMentorNotesRoutesFor(databases.main)",
    ids: SRV_1413,
    routes: () => createMentorNotesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createPracticeJournalRoutesFor(databases.main)",
    ids: SRV_V19_DNEVNIK,
    routes: () => createPracticeJournalRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkTeamRoutesFor(databases.main)",
    ids: SRV_V19_GRUPA,
    routes: () => createWorkTeamRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createPeerReviewRoutesFor(databases.main)",
    ids: SRV_V19_RECENZIJA,
    routes: () => createPeerReviewRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createQualitativeCodesRoutesFor(databases.main)",
    ids: SRV_V18_SIFRARNIK,
    routes: () => createQualitativeCodesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createQualitativeMaterialsRoutesFor(databases.main)",
    ids: SRV_V18_GRADIVO,
    routes: () => createQualitativeMaterialsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createQualitativeSegmentsRoutesFor(databases.main)",
    ids: SRV_V18_OZNAKE,
    routes: () => createQualitativeSegmentsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkPlanRoutesFor(databases.main)",
    ids: SRV_F4_PLAN,
    routes: () => createWorkPlanRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createThesisRoutesFor(databases.main)",
    ids: SRV_MENTOR_2,
    routes: () => createThesisRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createThesisTopicRoutesFor(databases.main)",
    ids: SRV_V16_TEMA,
    routes: () => createThesisTopicRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createRepositoryDetailsRoutesFor(databases.main)",
    ids: ED_NOV_02,
    routes: () => createRepositoryDetailsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createThesisCommitteeRoutesFor(databases.main)",
    ids: SRV_V16_POVJERENSTVO,
    routes: () => createThesisCommitteeRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createThesisOverviewRoutesFor(databases.main)",
    ids: SRV_V16_POPIS,
    routes: () => createThesisOverviewRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // Ductus#2028 (w1119o): the live view over the main database.
    call: "createLiveRoutesFor(databases.main)",
    ids: [...LIVE_ROUTES],
    routes: () =>
      createLiveRoutesFor({ ...NO_ACTOR, actorReader: NO_READER }).map(
        (route) => route.contract.id,
      ),
  },
  {
    call: "createCollaborationCommentsRouteFor(databases.main)",
    ids: ["collaboration.comments.post"],
    routes: () => [createCollaborationCommentsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createSuggestionRoutesFor(databases.main)",
    ids: [...SUGGESTION_ROUTES],
    routes: () => createSuggestionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createRevisionRequestsRouteFor(databases.main)",
    ids: ["collaboration.revision-requests.post"],
    routes: () => [createRevisionRequestsRouteFor(NO_ACTOR).contract.id],
  },
  {
    call: "...createConsultationRecordRoutesFor(databases.main)",
    ids: [
      "work.consultation-records.get",
      "work.consultation-records.post",
      "work.consultation-additions.post",
      "work.consultation-confirmation.post",
    ],
    routes: () => createConsultationRecordRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createEventDisputeRoutesFor(databases.main)",
    ids: ["work.event-disputes.get", "work.event-disputes.post"],
    routes: () => createEventDisputeRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createEventExplanationRoutesFor(databases.main)",
    ids: ["work.event-explanations.get", "work.event-explanations.post"],
    routes: () => createEventExplanationRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createNotificationsRoutesFor(databases.main, reminderCooldown)",
    ids: [
      "notifications.list.get",
      "notifications.returned-for-revision.list.get",
      "notifications.messages-and-slots.list.get",
      "notifications.questionnaires.list.get",
      "notifications.work-events.list.get",
      "notifications.course-announcements.list.get",
      "notifications.assessment-objections.list.get",
      "notifications.retention-warnings.list.get",
      "notifications.deadline-requests.list.get",
      "notifications.rubric-changes.list.get",
      "notifications.grades.list.get",
      "notifications.institution-announcements.list.get",
      "notifications.digest.list.get",
      "notifications.read.post",
    ],
    routes: () => createNotificationsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // NF-A-OBAVIJEST-SRV: an administrator's announcement to the institution.
    call: "...createInstitutionAnnouncementRoutesFor(databases.main, process.env)",
    ids: ["notifications.institution-announcements.post"],
    routes: () =>
      createInstitutionAnnouncementRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createNotificationsArchiveRoutesFor(databases.main)",
    ids: [
      "notifications.archive.post",
      "notifications.restore.post",
      "notifications.snooze.post",
      "notifications.muted-kinds.get",
      "notifications.muted-kinds.put",
      "notifications.muted-kinds-all.get",
      "notifications.muted-kinds-all.put",
    ],
    routes: () => createNotificationsArchiveRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createAttachmentRoutesFor(databases.main, process.env, process.cwd())",
    ids: [
      "work.attachments.post",
      "work.attachments.get",
      "work.attachments-svg.post",
      "work.attachments-svg.get",
      "work.attachments-usage.get",
      "work.attachments-blurs.post",
      "work.attachments-blurs.get",
      "work.attachments-origins.get",
    ],
    routes: () =>
      createAttachmentRoutesFor(NO_ACTOR as never, {}, ".").map((route) => route.contract.id),
  },
  {
    call: "...createResearchAttachmentRoutesFor(databases.main, process.env, process.cwd())",
    ids: [
      "student.research-attachments.post",
      "student.research-attachments.get",
      "student.research-attachment.put",
      "work.research-attachment.get",
      "teacher.research-attachments.get",
    ],
    routes: () =>
      createResearchAttachmentRoutesFor(NO_ACTOR as never, {}, ".").map(
        (route) => route.contract.id,
      ),
  },
  // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
  {
    call: "...createWorkDrawingRoutesFor(databases.main, process.env, process.cwd())",
    ids: [
      "student.work-drawings.post",
      "student.work-drawing-versions.post",
      "student.work-drawings.get",
      "teacher.work-drawings.get",
      "work.work-drawing-preview.get",
      "work.work-drawing-file.get",
      "work.replay-drawing-versions.get",
    ],
    routes: () =>
      createWorkDrawingRoutesFor(NO_ACTOR as never, {}, ".").map((route) => route.contract.id),
  },
  {
    call: "...createPushRoutesFor(databases.main, process.env)",
    ids: [
      "push.status.get",
      "push.subscription.put",
      "push.subscription.delete",
      "push.preferences.get",
      "push.preferences.put",
    ],
    routes: () => createPushRoutesFor(NO_ACTOR as never, {}).map((route) => route.contract.id),
  },
  {
    call: "...createCourseWeeklyPlanRoutesFor(databases.main, process.env, process.cwd())",
    ids: [
      "teacher.course-weekly-plan.get",
      "teacher.course-week.put",
      "teacher.course-week-materials.post",
      "teacher.course-week-materials.delete",
      "student.course-weekly-plan.get",
      "course.weekly-plan-material.get",
    ],
    routes: () =>
      createCourseWeeklyPlanRoutesFor(NO_ACTOR as never, {}, ".").map((route) => route.contract.id),
  },
  {
    call: "...createCourseAnnouncementsRoutesFor(databases.main)",
    ids: [
      "teacher.course-announcements.post",
      "teacher.course-announcements.get",
      "student.course-announcements.get",
    ],
    routes: () =>
      createCourseAnnouncementsRoutesFor(NO_ACTOR as never).map((route) => route.contract.id),
  },
  {
    call: "...createMessagesRoutesFor(databases.main)",
    ids: [
      "messages.conversations.get",
      "messages.conversations.post",
      "messages.conversation-messages.get",
      "messages.conversation-messages.post",
      "messages.read.post",
      "notifications.conversation-messages.list.get",
      "messages.mute.post",
      "messages.archive.post",
    ],
    routes: () => createMessagesRoutesFor(NO_ACTOR as never).map((route) => route.contract.id),
  },
  {
    call: "...createWorkMilestonesRoutesFor(databases.main)",
    ids: [
      "work.milestones.get",
      "work.milestones.patch",
      "work.milestones.delete",
      "work.milestone-states.get",
      "work.milestones.details.patch",
      "work.milestones.submit.post",
      "work.milestones.request-revision.post",
      "work.milestones.approve.post",
    ],
    routes: () => createWorkMilestonesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createMilestoneTemplateRoutesFor(databases.main)",
    ids: [
      "institution.milestone-template.get",
      "institution.milestone-template.put",
      "work.milestone-plan.get",
      "work.milestone-plan.add.post",
      "work.milestone-plan.apply-template.post",
    ],
    routes: () => createMilestoneTemplateRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createAssignmentRubricRoutesFor(databases.main, recordTeaching)",
    ids: [
      "teacher.assignment-rubric.get",
      "teacher.assignment-rubric.put",
      "student.assignment-rubric.get",
      "teacher.assignment-rubric-scale.get",
      "student.assignment-rubric-scale.get",
      "teacher.assignment-rubric-stats.get",
      "teacher.assignment-rubric-changes.get",
      "student.assignment-rubric-changes.get",
    ],
    routes: () => createAssignmentRubricRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createAssignmentMilestonesRoutesFor(databases.main, recordTeaching)",
    ids: ["teacher.assignment-milestones.get", "teacher.assignment-milestones.put"],
    routes: () => createAssignmentMilestonesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createAssignmentCodeTestsRoutesFor(databases.main)",
    ids: [
      "teacher.assignment-code-tests.get",
      "teacher.assignment-code-tests.put",
      "student.assignment-code-tests.get",
    ],
    routes: () => createAssignmentCodeTestsRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createQuestionnaireRoutesFor(databases.main)",
    ids: [
      "teacher.questionnaires.get",
      "teacher.questionnaires.post",
      "teacher.questionnaire.get",
      "teacher.questionnaire.patch",
      "teacher.questionnaire-state.post",
    ],
    routes: () => createQuestionnaireRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkRubricRoutesFor(databases.main, recordTeaching)",
    ids: [
      "teacher.work-rubric-aids.get",
      "teacher.work-rubric-passages.put",
      "teacher.work-rubric-passages-for-submission.put",
      "teacher.work-rubric-passages-for-version.put",
      "teacher.work-rubric-examples.put",
      "teacher.work-rubric-examples-for-submission.put",
      "teacher.work-rubric.get",
      "teacher.work-rubric-mark.put",
      "teacher.work-rubric-mark-for-submission.put",
      "teacher.work-rubric-mark-for-draft.put",
      "teacher.exercise-rubric-publication.put",
      "student.exercise-rubric-publication.get",
      "teacher.exercise-rubric-definition.get",
      "teacher.assessment-publication.post",
      "teacher.assessment-publications.post",
      "student.assessment-publication.get",
      "teacher.work-grade.get",
      "teacher.work-grade.put",
      "student.work-grade.get",
      "teacher.course-work-grades.get",
    ],
    routes: () => createWorkRubricRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createChangeCriteriaRoutesFor(databases.main)",
    ids: ["teacher.change-criteria.get", "teacher.change-criterion.put"],
    routes: () => createChangeCriteriaRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkTemplateRoutesFor(databases.main)",
    ids: [
      "institution.work-template.get",
      "institution.work-template.put",
      "institution.work-template-second.get",
      "institution.work-template-second.put",
    ],
    routes: () => createWorkTemplateRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createAssignmentTemplateRoutesFor(databases.main)",
    ids: [
      "teacher.assignment-template.put",
      "student.assignment-template.get",
      "student.assignment-template-second.get",
    ],
    routes: () => createAssignmentTemplateRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createFormatRulesRoutesFor(databases.main)",
    ids: [
      "student.assignment-format-rules.get",
      "student.assignment-format-rules-second.get",
      "student.assignment-format-rules-third.get",
      "student.assignment-submission-citation-styles.get",
    ],
    routes: () => createFormatRulesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createWorkRulesRoutesFor(databases.main)",
    ids: ["student.work-rules.get", "student.work-rules.put"],
    routes: () => createWorkRulesRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "...createReturnForRevisionRoutesFor(databases.main, recordTeaching)",
    // NF-N-SKUPNO-SRV: the return and the publishing of drafts on several works of one assignment.
    ids: [
      "work.return-for-revision.post",
      "teacher.assignment-submission-ids.post",
      "teacher.returns-for-revision.post",
      "teacher.comments-publish.post",
    ],
    routes: () => createReturnForRevisionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createSourceNotebookRoutesFor(databases.main)",
    ids: [
      "work.source-notes.get",
      "work.source-notes.post",
      "work.source-notes.patch",
      "work.source-notes.delete",
    ],
    routes: () => createSourceNotebookRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createSourceCheckRoutesFor(databases.main, process.env)",
    ids: ["work.source-checks.post", "work.source-checks.get"],
    routes: () => createSourceCheckRoutesFor(NO_ACTOR, {}).map((route) => route.contract.id),
  },
  {
    call: "createSourceAnnotationRoutesFor(databases.main)",
    ids: [
      "work.source-annotations.get",
      "work.source-annotations.post",
      "work.source-annotations.patch",
      "work.source-annotations.delete",
    ],
    routes: () => createSourceAnnotationRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    call: "createWorkVersionRouteFor(databases.main, evidenceDeps)",
    ids: ["work.version.get"],
    routes: () => [
      createWorkVersionRouteFor(NO_ACTOR, { payloads: STORAGE_NOT_CONFIGURED }).contract.id,
    ],
  },
  {
    call: "createWorkCompareRouteFor(databases.main, evidenceDeps)",
    ids: ["work.compare.get"],
    routes: () => [
      createWorkCompareRouteFor(NO_ACTOR, { payloads: STORAGE_NOT_CONFIGURED }).contract.id,
    ],
  },
  {
    call: "createAcknowledgmentRouteFor(databases.main)",
    ids: ["institution.acknowledgment.post"],
    routes: () => [createAcknowledgmentRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-18: a student's submission over the process's signer and storage;
    // EVID-ZIG-PREDAJE: with the time stamping of its receipt (submissionDeps).
    call: "createSubmissionRouteFor(databases.main, submissionDeps)",
    ids: ["submission.submit.post"],
    routes: () => [
      createSubmissionRouteFor(
        { ...NO_ACTOR, actorReader: {} as ActorReader },
        { signer: REFUSING_SIGNER, payloads: STORAGE_NOT_CONFIGURED },
      ).contract.id,
    ],
  },
  {
    // SRV-23: the process summary over the process's storage and the thresholds of the environment.
    call: "createProcessSummaryRouteFor(databases.main, evidenceDeps, process.env)",
    ids: ["projection.process-summary.post"],
    routes: () => [
      createProcessSummaryRouteFor(NO_ACTOR, { payloads: STORAGE_NOT_CONFIGURED }, {}).contract.id,
    ],
  },
  {
    // SRV-22: the student's submission state and word range over the main database.
    call: "...createStudentSubmissionRoutesFor(databases.main)",
    ids: [
      "student.submission.get",
      "student.assignment-requirements.get",
      "teacher.submission-receipt.get",
      "teacher.submission-receipt-second.get",
      // SRV-NF1-PREDANO: the same states for every own assignment at once.
      "student.assignment-submissions.get",
      "student.submission-confirmation-code.get",
      "student.submission-unconfirmed-receipt.get",
      "teacher.submission-confirmation-code.get",
    ],
    routes: () => createStudentSubmissionRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // SRV-9C, INT-31: the receipt PDF over the main database and the pipeline's origin.
    call: "...createReceiptPdfRoutesFor(databases.main, APP_ORIGIN)",
    ids: [...SRV_9C],
    routes: () => createReceiptPdfRoutesFor(NO_ACTOR, null).map((route) => route.contract.id),
  },
  {
    // SRV-NG: the notice of the current version over the main database.
    call: "createStudentNoticeRouteFor(databases.main)",
    ids: ["student.notice.get"],
    routes: () => [createStudentNoticeRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-1403: the caller's own staff affiliation over the main database.
    call: "createStaffAffiliationRouteFor(databases.main)",
    ids: ["profile.staff-affiliation.get"],
    routes: () => [createStaffAffiliationRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-DS-ISVU-SINK: the caller's own last ISVU sync over the main database.
    call: "createIsvuSyncRouteFor(databases.main)",
    ids: ["profile.isvu-sync.get"],
    routes: () => [createIsvuSyncRouteFor(NO_ACTOR).contract.id],
  },
  {
    // SRV-9B and design 1.1: the public check of a receipt, by pair and by
    // code, over the main database and one limiter.
    call: "createPublicVerificationRoutesFor(databases.main)",
    ids: [
      "public.verification.post",
      "public.verification-code.post",
      "public.drawing-verification.post",
    ],
    routes: () => createPublicVerificationRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // DAN-840-3f1: over the same origin as the pipeline (server.ts APP_ORIGIN).
    call: "createWebAuthnRoutesFor(databases.main, APP_ORIGIN)",
    ids: [
      "auth.webauthn-challenge.post",
      "auth.webauthn-registration.post",
      "auth.webauthn-assertion.post",
    ],
    routes: () => createWebAuthnRoutesFor(NO_WEBAUTHN, null).map((route) => route.contract.id),
  },
  {
    // IDE-2FA-SRV: TOTP over the auth port, the key parsed once in the entry.
    call: "createTotpRoutesFor(databases.main, totpOptions)",
    ids: [
      "auth.second-factor.get",
      "auth.totp-enrolment.post",
      "auth.totp-enrolment-confirm.post",
      "auth.totp-verify.post",
      "auth.totp-recovery.post",
      "auth.totp-recovery-codes.post",
    ],
    routes: () => createTotpRoutesFor(NO_TOTP, { key: null }).map((route) => route.contract.id),
  },
  {
    // SRV-8E: the teacher's fast path, mounted with SRV-8E and left on the list.
    call: "createTeacherFastPathRouteFor(databases.main, evidenceDeps, process.env)",
    ids: ["teacher.fast-path.post"],
    routes: () => [
      createTeacherFastPathRouteFor(NO_ACTOR, { payloads: STORAGE_NOT_CONFIGURED }, {}).contract.id,
    ],
  },
  {
    // Faza 3 readiness: the student's assignment list over the main database (DAN-803).
    call: "createStudentAssignmentsRouteFor(databases.main)",
    ids: ["student.assignments.get"],
    routes: () => [createStudentAssignmentsRouteFor(NO_ACTOR).contract.id],
  },
  {
    // FUN-ROKOVI-LJUSKA-SRV: the caller's nearest deadlines for the shell.
    call: "createUpcomingDeadlinesRouteFor(databases.main)",
    ids: ["profile.upcoming-deadlines.get"],
    routes: () => [createUpcomingDeadlinesRouteFor(NO_ACTOR).contract.id],
  },
  {
    // NF-N-KAL-SRV: the deadline calendar of a teacher and mentor.
    call: "createTeacherDeadlineCalendarRouteFor(databases.main)",
    ids: ["teacher.deadline-calendar.get"],
    routes: () => [createTeacherDeadlineCalendarRouteFor(NO_ACTOR).contract.id],
  },
  {
    // NTE-PLO-1-SRV: what waits for a teacher ("Što danas").
    call: "...createTeacherPendingSummaryRoutesFor(databases.main)",
    ids: ["teacher.pending-summary.get", "teacher.pending-summary-second.get"],
    routes: () => createTeacherPendingSummaryRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // STU-KALENDAR-VEZA: the student's calendar link and its public feed.
    call: "...createCalendarFeedRoutesFor(databases.main)",
    ids: [
      "student.calendar-feed.get",
      "student.calendar-feed.post",
      "student.calendar-feed-courses.post",
      "student.calendar-feed.delete",
      "public.calendar-feed.get",
    ],
    routes: () => createCalendarFeedRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the evidence log and the keys.
    call: "...createEvidenceLogRoutesFor(databases.main, evidenceDeps)",
    ids: ["evidence.log-inclusion.get", "evidence.log-consistency.get", "evidence.log-keys.get"],
    routes: () =>
      createEvidenceLogRoutesFor(
        { actorReader: { currentActor: () => Promise.reject(new Error("no database")) } },
        { payloads: {}, signer: { publicVerificationKey: () => Promise.reject(new Error("no")) } },
      ).map((r) => r.contract.id),
  },
  {
    // Faza 3 readiness: the student's own access log over the main database (DAN-904).
    call: "createStudentAccessLogRouteFor(databases.main)",
    ids: ["student.access-log.get"],
    routes: () => [createStudentAccessLogRouteFor(NO_ACTOR).contract.id],
  },
  {
    // Faza 3 readiness: enrolment by code and the notice read (SRV-02), and the v1 enrolment.
    call: "...createStudentWriteRoutesFor(databases.main)",
    ids: [...STUDENT_WRITE_ROUTES],
    routes: () => createStudentWriteRoutesFor(NO_ACTOR).map((route) => route.contract.id),
  },
  {
    // A1-AUTOTIPKAC-ZASTAVICA (C14): the autotyper flag of a work over the main database.
    call: "createAutotyperFlagRouteFor(databases.main)",
    ids: ["work.autotyper-flag.get"],
    routes: () => [createAutotyperFlagRouteFor(NO_ACTOR).contract.id],
  },
  {
    // IDE-F3-SRV-ZASTAVICE-PRAGOVI: the review flags of a work over the main database.
    call: "createReviewFlagsRouteFor(databases.main)",
    ids: ["work.review-flags.get"],
    routes: () => [createReviewFlagsRouteFor(NO_ACTOR).contract.id],
  },
];
const ENTRY_TEXT = readFileSync(new URL("../../server/server.ts", import.meta.url), "utf8");

/** The text of an entry point without its comments. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "");

/** The ids of ENTRY_MOUNTED whose exact call is in the entry text. */
export function entryMounted(entry: string): string[] {
  const text = code(entry);
  return ENTRY_MOUNTED.filter((row) => text.includes(row.call)).flatMap((row) => row.ids);
}

const mounted = (): string[] => [
  ...routesOf(AREA_NAMES).map((route) => route.contract.id),
  ...entryMounted(ENTRY_TEXT),
];

/** Every problem of a CONTRACT_ONLY list against the routes and the mounted ids. */
export function contractOnlyProblems(
  list: readonly string[],
  routeIds: readonly string[],
  mountedIds: readonly string[],
): string[] {
  const problems: string[] = [];
  if (new Set(list).size !== list.length) problems.push("duplicate id");
  for (const id of list) {
    if (!FROZEN.includes(id)) problems.push(`${id}: not a contract-only route of a task`);
    if (!routeIds.includes(id)) problems.push(`${id}: no contract`);
    if (mountedIds.includes(id)) problems.push(`${id}: mounted`);
  }
  for (const id of FROZEN)
    if (routeIds.includes(id) && !mountedIds.includes(id) && !list.includes(id))
      problems.push(`${id}: contract without a handler, not in CONTRACT_ONLY`);
  return problems;
}

describe("CONTRACT_ONLY", () => {
  const ids = ROUTES.map((route) => route.id);

  it("is exactly the DAN-803, DAN-806, DAN-840, DAN-903, DAN-904, DAN-989 and DAN-931 routes with a contract and no handler", () => {
    expect(new Set(DAN_803).size).toBe(28);
    expect(new Set(DAN_806).size).toBe(3);
    expect(new Set(DAN_840).size).toBe(3);
    expect(DAN_806.filter((id) => DAN_803.includes(id))).toEqual([]);
    expect(DAN_840.filter((id) => DAN_803.includes(id) || DAN_806.includes(id))).toEqual([]);
    expect(contractOnlyProblems(CONTRACT_ONLY, ids, mounted())).toEqual([]);
  });

  // Fixed inputs, not the live ROUTES, so these stay true as DAN-803 adds routes.
  const routeIds = ["auth.login.get", "student.assignments.get", "teacher.courses.get"];

  it("refuses a route outside both tasks, a route without contract, a duplicate and a mounted one", () => {
    expect(
      contractOnlyProblems(
        ["teacher.courses.get", "auth.login.get", "live.document.get", "teacher.courses.get"],
        routeIds,
        ["teacher.courses.get", "student.assignments.get"],
      ),
    ).toEqual([
      "duplicate id",
      "teacher.courses.get: mounted",
      "auth.login.get: not a contract-only route of a task",
      "live.document.get: no contract",
      "teacher.courses.get: mounted",
    ]);
  });

  it("refuses a DAN-803 or DAN-806 contract left out of the list", () => {
    expect(contractOnlyProblems([], [...routeIds, "settings.values.put"], [])).toEqual([
      "student.assignments.get: contract without a handler, not in CONTRACT_ONLY",
      "teacher.courses.get: contract without a handler, not in CONTRACT_ONLY",
      "settings.values.put: contract without a handler, not in CONTRACT_ONLY",
    ]);
    expect(
      contractOnlyProblems(["student.assignments.get", "teacher.courses.get"], routeIds, []),
    ).toEqual([]);
    const withoutSettings = CONTRACT_ONLY.filter((id) => !DAN_806.includes(id));
    // Compared as sets: the problems follow the order of FROZEN, in which the
    // work language routes come before the course routes.
    expect(contractOnlyProblems(withoutSettings, ids, []).sort()).toEqual(
      // With nothing mounted, the WebAuthn routes (mounted since 840-3f1), the
      // problem report (851-2d2a), the course routes (852-5a), the download
      // manifest (DAN-932), the teacher's reads (SRV-13) and the assignment
      // routes (SRV-14), group routes (SRV-15), student work state (SRV-AWG)
      // and submission (SRV-18), process summary (SRV-23), submission state and
      // requirements (SRV-22), the public check (SRV-9B) and the operator's read
      // of events (DAN-843-2) are missing too.
      [
        ...["support.problem-report.post", "projection.process-summary.post"],
        "institution.users.get",
        ...TEACHER_READ_ROUTES,
        ...TEACHER_ROSTER_ROUTES,
        ...SRV_31,
        ...INSTITUTION_COURSE_ROUTES,
        "institution.enrollment-code-state.get",
        ...["institution.role-confirmation.post", "institution.role-revocation.post"],
        "institution.course-assignments.post",
        "institution.assignment-versions.post",
        "submission.submit.post",
        ...[...DAN_806, ...DAN_840, ...DAN_989, ...DAN_931],
        ...["institution.admin-courses.post", "institution.course-groups.get"],
        ...["institution.course-groups.post", "institution.course-group-teachers.post"],
        "institution.assignment.get",
        ...["student.submission.get", "student.assignment-requirements.get"],
        "teacher.submission-receipt.get",
        "teacher.submission-receipt-second.get",
        "student.notice.get",
        "student.submission-notes.get",
        "student.submission-notes.post",
        "live.document.get",
        "live.document.put",
        "collaboration.comments.post",
        "collaboration.revision-requests.post",
        "institution.acknowledgment.post",
        "public.verification.post",
        ...SRV_9C,
        ...["teacher.fast-path.post", "student.assignments.get", "student.access-log.get"],
        ...STUDENT_WRITE_ROUTES,
        ...DAN_843,
      ]
        .map((id) => `${id}: contract without a handler, not in CONTRACT_ONLY`)
        .sort(),
    );
  });

  it("refuses a DAN-806 route that is mounted", () => {
    for (const id of DAN_806) {
      expect(contractOnlyProblems([...CONTRACT_ONLY, id], ids, mounted())).toEqual([
        `${id}: mounted`,
      ]);
    }
  });
});

describe("routes the entry point mounts itself", () => {
  it("server.ts mounts the settings PUT, the interface language and WebAuthn over the main database", () => {
    expect(entryMounted(ENTRY_TEXT)).toEqual([
      "work.export-pdf.get",
      "work.export-pdf-with-uncited.get",
      "work.export-pdf-choice.get",
      "work.repository-package.get",
      "work.repository-package-second.get",
      "student.assignment-work.get",
      "student.my-assignments.get",
      "student.assignment-progress.get",
      "student.assignment-plan.get",
      "student.assignment-plan.put",
      "student.assignment-plan-suggestion.get",
      "student.assignment-writing-pace.get",
      "student.enrollments.get",
      "student.materials.list.get",
      "student.submission-notes.get",
      "student.submission-notes.post",
      "student.source-self-reports.post",
      "settings.values.put",
      "settings.catalogue.get",
      "settings.values.get",
      "settings.personal.get",
      "settings.personal.patch",
      "profile.interface-locale.get",
      "profile.interface-locale.post",
      "downloads.manifest.get",
      "support.problem-report.post",
      "support.problem-reports.post",
      ...INSTITUTION_COURSE_ROUTES,
      "institution.enrollment-code-state.get",
      "institution.users.get",
      "institution.users-search.get",
      "institution.role-confirmation.post",
      "institution.role-revocation.post",
      ...NF_A_MENTOR_PRIJENOS,
      "institution.person-offboarding.post",
      "institution.role-expiry.post",
      ...ROLE_ENDS,
      "institution.study-status.get",
      "institution.study-status.post",
      ...NF_A_MENTOR_ZAMJENA,
      "institution.course-assignments.post",
      "institution.assignment-versions.post",
      "institution.assignment.get",
      "mentorship.assignment.get",
      "teacher.assignment-grade.get",
      "institution.admin-courses.post",
      "institution.roster-imports.post",
      "institution.roster-import-confirm.post",
      "institution.teacher-imports.post",
      "institution.teacher-import-confirm.post",
      "institution.teacher-import.get",
      "institution.isvu-courses.get",
      "institution.isvu-roster-imports.post",
      "teacher.isvu-grades-preview.post",
      "teacher.isvu-grades-confirm.post",
      "institution.course-groups.get",
      "institution.course-groups.post",
      "institution.course-group-teachers.post",
      ...TEACHER_READ_FACTORY,
      "course.aggregate.get",
      "institution.faculty-rules.get",
      "institution.faculty-rules.post",
      "institution.faculty-rules.student.get",
      "institution.faculty-exam-terms.get",
      "institution.faculty-exam-terms.post",
      "institution.faculty-exam-terms.delete",
      "institution.faculty-exam-terms.second.get",
      "institution.faculty-exam-terms.second.post",
      "institution.faculty-exam-terms.second.student.get",
      "institution.faculty-exam-term-proposals.get",
      "institution.faculty-exam-term-proposals.post",
      "institution.faculty-exam-term-proposals.confirm.post",
      "institution.faculty-exam-term-proposals.reject.post",
      "institution.course-rollouts.get",
      "institution.course-rollout.put",
      "institution.course-rollout.delete",
      "me.pins.get",
      "me.pins.put",
      "me.profile-photo.get",
      "me.profile-photo-image.get",
      "me.profile-photo.put",
      "me.profile-photo.delete",
      "profile.presence.get",
      "profile.presence.put",
      "profile.appearance.get",
      "profile.appearance.put",
      "profile.away.get",
      "profile.away.put",
      "student.addin-link.post",
      "student.addin-link.get",
      "student.addin-link.delete",
      "student.addin-record.get",
      "addin.pair.post",
      "addin.records.post",
      "institution.assistant-setting.get",
      "institution.config.get",
      "institution.config-versions.post",
      "analysis.catalogue.get",
      "analysis.runs.post",
      "ops.pilot-metrics.get",
      "institution.usage-metrics.get",
      "institution.mentor-workload.get",
      "institution.reports-export.get",
      "app-admin.me.get",
      "teacher.feedback-snippets.get",
      "teacher.feedback-snippets.post",
      "teacher.feedback-snippets.put",
      "teacher.feedback-snippets.delete",
      "teacher.comment-bank-usage.get",
      "teacher.comment-bank-use.post",
      "work.revision-plans.get",
      "work.revision-plans.post",
      "work.revision-plan-steps.post",
      "work.marked-revision-plans.post",
      "work.revision-plan-marks.get",
      "work.revision-plan-review.post",
      "lekta.faculty-requests.post",
      "app-admin.lekta-faculty-requests.get",
      "app-admin.lekta-editor-repair.get",
      "app-admin.lekta-editor-repair.put",
      "lekta.editor-repair.get",
      "ops.institution-usage.get",
      "ops.sessions-live.get",
      "institution.sessions-live.get",
      "profile.sessions.get",
      "profile.session-close.post",
      "profile.sessions-close-others.post",
      "ops.operator-actions.get",
      "institution.operator-actions.get",
      "ops.operator-actions-second.get",
      "institution.operator-actions-second.get",
      "platform.app-state.get",
      "ops.app-state.get",
      "ops.app-state.put",
      "ops.events.get",
      "ops.action-log.get",
      "institution.action-log.get",
      "teacher.course-action-log.get",
      "student.action-log.get",
      "institution.action-log-export.get",
      "ops.status.get",
      "ops.backups.get",
      "ops.aps-sign-in.get",
      "ops.certificates.get",
      "institution.retention.get",
      "work.access.get",
      ...TEACHER_ROSTER_FACTORY,
      "teacher.submission-detail.get",
      "teacher.submission-detail-second.get",
      "teacher.deadline-extensions.get",
      "teacher.deadline-extension.post",
      "teacher.late-exceptions.get",
      "teacher.late-exception.post",
      "student.late-exceptions.get",
      "student.deadline-requests.get",
      "student.deadline-request.post",
      "student.deadline-request.delete",
      "teacher.deadline-requests.get",
      "teacher.deadline-request-decision.post",
      "teacher.deadline-extension-some.post",
      "student.extension-requests.get",
      "student.extension-requests-second.get",
      "student.extension-request.post",
      "student.extension-request.delete",
      "teacher.extension-requests.get",
      "teacher.extension-requests-second.get",
      "teacher.extension-request-decision.post",
      "teacher.team-deadline-grants.get",
      "teacher.team-deadline-grant.post",
      "student.assessment-objections.get",
      "student.assessment-objection.post",
      "teacher.assessment-objections.get",
      "teacher.assessment-objection-answer.post",
      "institution.assessment-objection-trail.get",
      "institution.legal-holds.get",
      "institution.legal-holds.post",
      "institution.legal-hold-release.post",
      "institution.withheld-items.get",
      "institution.withheld-items.post",
      "student.work-trash.post",
      "student.work-restore.post",
      "student.trash.get",
      "student.work-deletion-request.post",
      "student.deletion-requests.get",
      "institution.deletion-requests.get",
      "institution.deletion-request-approve.post",
      "institution.deletion-request-reject.post",
      "institution.student-data-exports.get",
      "institution.student-data-export-students.get",
      "institution.student-data-exports.post",
      "institution.student-data-exports-approve.post",
      "student.data-export.get",
      "student.data-exports.post",
      "student.deadline-history.get",
      "student.submission-withdrawal.post",
      "student.submission-withdrawal.get",
      "student.submission-history.get",
      "teacher.submission-history.get",
      "teacher.submission-history-second.get",
      "teacher.submission-history-third.get",
      "teacher.submission-withdrawal.get",
      "teacher.submission-withdrawal.post",
      "teacher.assignment-copy.post",
      "teacher.course-assignments-copy.post",
      "teacher.course-openings.post",
      "institution.admin-course-openings.get",
      "institution.admin-course-opening-resolution.post",
      "institution.admin-course-handover.post",
      "institution.admin-course-units.get",
      "institution.admin-course-unit.put",
      "institution.admin-rhythm-units.get",
      "institution.admin-rhythm-unit.put",
      "institution.admin-ai-records.get",
      "institution.admin-ai-record.put",
      "institution.admin-ai-record-check.post",
      "institution.admin-year-opening-preview.post",
      "institution.admin-year-openings.post",
      "teacher.merlin-roster.get",
      "teacher.merlin-roster-second.get",
      "teacher.merlin-roster-csv.get",
      "teacher.merlin-packages.post",
      "teacher.merlin-package.get",
      "teacher.merlin-package-download.get",
      "student.assistant-request.post",
      "student.assistant-conversation.get",
      "student.practice-feedback.post",
      "teacher.practice-feedback.get",
      "teacher.practice-feedback.put",
      "work.interview-question-suggestions.post",
      "student.declaration.get",
      "student.declaration-conversations.get",
      "student.declaration.put",
      "student.declaration-attachments.post",
      "student.declaration-second.get",
      "student.declaration-second.put",
      "student.declaration-third.get",
      "student.declaration-third.put",
      ...SRV_31,
      "work.consultation-slots.get",
      "work.consultation-slots.post",
      "work.consultation-slots.patch",
      "work.interview.get",
      "work.interview-questions.post",
      "work.interview-questions.delete",
      "work.interview-question-close.post",
      "work.interview-question-criterion.put",
      "work.interview-invite.post",
      "work.interview-appointment.put",
      "work.interview-held.post",
      "work.interview-explanations.post",
      "work.interview-notes.post",
      "work.interview-pdf.get",
      ...SRV_1407,
      ...SRV_1414,
      ...SRV_MENTOR_1,
      ...SRV_1412,
      "mentorship.key-dates.get",
      ...SRV_1408,
      ...SRV_F4_MEN_R09,
      ...SRV_1413,
      ...SRV_V19_DNEVNIK,
      ...SRV_V19_GRUPA,
      ...SRV_V19_RECENZIJA,
      ...SRV_V18_SIFRARNIK,
      ...SRV_V18_GRADIVO,
      ...SRV_V18_OZNAKE,
      ...SRV_F4_PLAN,
      ...SRV_MENTOR_2,
      ...SRV_V16_TEMA,
      ...ED_NOV_02,
      ...SRV_V16_POVJERENSTVO,
      ...SRV_V16_POPIS,
      ...LIVE_ROUTES,
      "collaboration.comments.post",
      ...SUGGESTION_ROUTES,
      "collaboration.revision-requests.post",
      "work.consultation-records.get",
      "work.consultation-records.post",
      "work.consultation-additions.post",
      "work.consultation-confirmation.post",
      "work.event-disputes.get",
      "work.event-disputes.post",
      "work.event-explanations.get",
      "work.event-explanations.post",
      "notifications.list.get",
      "notifications.returned-for-revision.list.get",
      "notifications.messages-and-slots.list.get",
      "notifications.questionnaires.list.get",
      "notifications.work-events.list.get",
      "notifications.course-announcements.list.get",
      "notifications.assessment-objections.list.get",
      "notifications.retention-warnings.list.get",
      "notifications.deadline-requests.list.get",
      "notifications.rubric-changes.list.get",
      "notifications.grades.list.get",
      "notifications.institution-announcements.list.get",
      "notifications.digest.list.get",
      "notifications.read.post",
      "notifications.institution-announcements.post",
      "notifications.archive.post",
      "notifications.restore.post",
      "notifications.snooze.post",
      "notifications.muted-kinds.get",
      "notifications.muted-kinds.put",
      "notifications.muted-kinds-all.get",
      "notifications.muted-kinds-all.put",
      "work.attachments.post",
      "work.attachments.get",
      "work.attachments-svg.post",
      "work.attachments-svg.get",
      "work.attachments-usage.get",
      "work.attachments-blurs.post",
      "work.attachments-blurs.get",
      "work.attachments-origins.get",
      "student.research-attachments.post",
      "student.research-attachments.get",
      "student.research-attachment.put",
      "work.research-attachment.get",
      "teacher.research-attachments.get",
      // PRILOG-CRTEZ-VERZIJE-SRV: versioned drawings of a work.
      "student.work-drawings.post",
      "student.work-drawing-versions.post",
      "student.work-drawings.get",
      "teacher.work-drawings.get",
      "work.work-drawing-preview.get",
      "work.work-drawing-file.get",
      "work.replay-drawing-versions.get",
      "push.status.get",
      "push.subscription.put",
      "push.subscription.delete",
      "push.preferences.get",
      "push.preferences.put",
      "teacher.course-weekly-plan.get",
      "teacher.course-week.put",
      "teacher.course-week-materials.post",
      "teacher.course-week-materials.delete",
      "student.course-weekly-plan.get",
      "course.weekly-plan-material.get",
      "teacher.course-announcements.post",
      "teacher.course-announcements.get",
      "student.course-announcements.get",
      "messages.conversations.get",
      "messages.conversations.post",
      "messages.conversation-messages.get",
      "messages.conversation-messages.post",
      "messages.read.post",
      "notifications.conversation-messages.list.get",
      "messages.mute.post",
      "messages.archive.post",
      "work.milestones.get",
      "work.milestones.patch",
      "work.milestones.delete",
      "work.milestone-states.get",
      "work.milestones.details.patch",
      "work.milestones.submit.post",
      "work.milestones.request-revision.post",
      "work.milestones.approve.post",
      "institution.milestone-template.get",
      "institution.milestone-template.put",
      "work.milestone-plan.get",
      "work.milestone-plan.add.post",
      "work.milestone-plan.apply-template.post",
      "teacher.assignment-rubric.get",
      "teacher.assignment-rubric.put",
      "student.assignment-rubric.get",
      "teacher.assignment-rubric-scale.get",
      "student.assignment-rubric-scale.get",
      "teacher.assignment-rubric-stats.get",
      "teacher.assignment-rubric-changes.get",
      "student.assignment-rubric-changes.get",
      "teacher.assignment-milestones.get",
      "teacher.assignment-milestones.put",
      "teacher.assignment-code-tests.get",
      "teacher.assignment-code-tests.put",
      "student.assignment-code-tests.get",
      "teacher.questionnaires.get",
      "teacher.questionnaires.post",
      "teacher.questionnaire.get",
      "teacher.questionnaire.patch",
      "teacher.questionnaire-state.post",
      "teacher.work-rubric-aids.get",
      "teacher.work-rubric-passages.put",
      "teacher.work-rubric-passages-for-submission.put",
      "teacher.work-rubric-passages-for-version.put",
      "teacher.work-rubric-examples.put",
      "teacher.work-rubric-examples-for-submission.put",
      "teacher.work-rubric.get",
      "teacher.work-rubric-mark.put",
      "teacher.work-rubric-mark-for-submission.put",
      "teacher.work-rubric-mark-for-draft.put",
      "teacher.exercise-rubric-publication.put",
      "student.exercise-rubric-publication.get",
      "teacher.exercise-rubric-definition.get",
      "teacher.assessment-publication.post",
      "teacher.assessment-publications.post",
      "student.assessment-publication.get",
      "teacher.work-grade.get",
      "teacher.work-grade.put",
      "student.work-grade.get",
      "teacher.course-work-grades.get",
      "teacher.change-criteria.get",
      "teacher.change-criterion.put",
      "institution.work-template.get",
      "institution.work-template.put",
      "institution.work-template-second.get",
      "institution.work-template-second.put",
      "teacher.assignment-template.put",
      "student.assignment-template.get",
      "student.assignment-template-second.get",
      "student.assignment-format-rules.get",
      "student.assignment-format-rules-second.get",
      "student.assignment-format-rules-third.get",
      "student.assignment-submission-citation-styles.get",
      "student.work-rules.get",
      "student.work-rules.put",
      "work.return-for-revision.post",
      "teacher.assignment-submission-ids.post",
      "teacher.returns-for-revision.post",
      "teacher.comments-publish.post",
      "work.source-notes.get",
      "work.source-notes.post",
      "work.source-notes.patch",
      "work.source-notes.delete",
      "work.source-checks.post",
      "work.source-checks.get",
      "work.source-annotations.get",
      "work.source-annotations.post",
      "work.source-annotations.patch",
      "work.source-annotations.delete",
      "work.version.get",
      "work.compare.get",
      "institution.acknowledgment.post",
      "submission.submit.post",
      "projection.process-summary.post",
      "student.submission.get",
      "student.assignment-requirements.get",
      "teacher.submission-receipt.get",
      "teacher.submission-receipt-second.get",
      "student.assignment-submissions.get",
      "student.submission-confirmation-code.get",
      "student.submission-unconfirmed-receipt.get",
      "teacher.submission-confirmation-code.get",
      "student.receipt-pdf.get",
      "teacher.receipt-pdf.get",
      "student.notice.get",
      "profile.staff-affiliation.get",
      "profile.isvu-sync.get",
      "public.verification.post",
      "public.verification-code.post",
      "public.drawing-verification.post",
      "auth.webauthn-challenge.post",
      "auth.webauthn-registration.post",
      "auth.webauthn-assertion.post",
      "auth.second-factor.get",
      "auth.totp-enrolment.post",
      "auth.totp-enrolment-confirm.post",
      "auth.totp-verify.post",
      "auth.totp-recovery.post",
      "auth.totp-recovery-codes.post",
      "teacher.fast-path.post",
      "student.assignments.get",
      "profile.upcoming-deadlines.get",
      "teacher.deadline-calendar.get",
      "teacher.pending-summary.get",
      "teacher.pending-summary-second.get",
      "student.calendar-feed.get",
      "student.calendar-feed.post",
      "student.calendar-feed-courses.post",
      "student.calendar-feed.delete",
      "public.calendar-feed.get",
      "evidence.log-inclusion.get",
      "evidence.log-consistency.get",
      "evidence.log-keys.get",
      "student.access-log.get",
      ...STUDENT_WRITE_ROUTES,
      "work.autotyper-flag.get",
      "work.review-flags.get",
    ]);
    expect(mounted()).toContain("settings.values.put");
    expect(mounted()).toContain("profile.interface-locale.get");
    expect(mounted()).toContain("profile.interface-locale.post");
    expect(mounted()).toContain("support.problem-report.post");
    expect(CONTRACT_ONLY).not.toContain("support.problem-report.post");
    expect(mounted()).toContain("downloads.manifest.get");
    expect(CONTRACT_ONLY).not.toContain("downloads.manifest.get");
    for (const id of [...INSTITUTION_COURSE_ROUTES, ...TEACHER_READ_FACTORY]) {
      expect(mounted()).toContain(id);
      expect(CONTRACT_ONLY).not.toContain(id);
    }
  });

  it("mounts the work PDF route only with the main database, renderer and image store", () => {
    const call =
      "createWorkPdfRouteFor(databases.main, process.env.DUCTURA_PDF_RENDERER_ORIGIN, imageStore)";
    expect(entryMounted(call)).toEqual(["work.export-pdf.get"]);
    for (const entry of [
      `// ${call}`,
      call.replace("databases.main", "databases.admin"),
      call.replace("process.env.DUCTURA_PDF_RENDERER_ORIGIN", "undefined"),
      call.replace(", imageStore", ""),
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
  });

  it("the course routes commented out, over another database or with no argument are not a mount", () => {
    const call = "createInstitutionCourseRoutesFor(databases.main)";
    for (const entry of [
      `// ...${call},`,
      `/* ...${call}, */`,
      "",
      "...createInstitutionCourseRoutesFor(databases.admin),",
      "...createInstitutionCourseRoutesFor(fakeMain),",
      "...createInstitutionCourseRoutesFor(),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
    expect(entryMounted(`routes: [\n  ...${call},\n]`)).toEqual([...INSTITUTION_COURSE_ROUTES]);
  });

  it("the problem report commented out, over another database or with no argument is not a mount", () => {
    const call = "createProblemReportRouteFor(databases.main)";
    for (const entry of [
      `// ${call},`,
      `/* ${call}, */`,
      "",
      "createProblemReportRouteFor(databases.admin),",
      "createProblemReportRouteFor(fakeMain),",
      "createProblemReportRouteFor(),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
    expect(entryMounted(`routes: [\n  ${call},\n]`)).toEqual(["support.problem-report.post"]);
  });

  it("the download manifest commented out or over another configuration is not a mount", () => {
    const call = "createDownloadsManifestRoute()";
    for (const entry of [
      `// ${call},`,
      `/* ${call}, */`,
      "",
      "createDownloadsManifestRoute(() => releases),",
      "createDownloadsManifestRoute(undefined),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
    expect(entryMounted(`routes: [\n  ${call},\n]`)).toEqual(["downloads.manifest.get"]);
  });

  it("each factory gives the route ids of its row", () => {
    for (const row of ENTRY_MOUNTED) expect(row.routes()).toEqual(row.ids);
  });

  it("a call commented out, removed or given another writer is not a mount", () => {
    const call = "createSettingsValuesPutRouteFor(databases.main, operatorTrail)";
    for (const entry of [
      `// ${call},`,
      `/* ${call}, */`,
      "",
      "createSettingsValuesPutRouteFor(fakeMain, operatorTrail),",
      "createSettingsValuesPutRouteFor(databases.main),",
      "createSettingsValuesPutRouteFor(),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
    expect(entryMounted(`routes: [\n  ${call},\n]`)).toEqual(["settings.values.put"]);
  });

  it("WebAuthn commented out, over another database or another origin is not a mount", () => {
    const call = "createWebAuthnRoutesFor(databases.main, APP_ORIGIN)";
    for (const entry of [
      `// ...${call},`,
      `/* ...${call}, */`,
      "",
      "...createWebAuthnRoutesFor(fakeMain, APP_ORIGIN),",
      "...createWebAuthnRoutesFor(databases.main, null),",
      "...createWebAuthnRoutesFor(databases.main, appOrigin(process.env)),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
  });

  it("server.ts reads APP_ORIGIN once and gives it to the pipeline and to WebAuthn", () => {
    const text = code(ENTRY_TEXT);
    expect(text.match(/\bappOrigin\(/gu)).toHaveLength(1);
    expect(text).toContain("const APP_ORIGIN = appOrigin(process.env);");
    expect(text).toContain("expectedOrigin: APP_ORIGIN");
    expect(text).toContain("createWebAuthnRoutesFor(databases.main, APP_ORIGIN)");
  });

  it("the interface language commented out or over another database is not a mount", () => {
    const call = "createInterfaceLocaleRoutesFor(databases.main)";
    for (const entry of [
      `// ...${call},`,
      `/* ...${call}, */`,
      "",
      "...createInterfaceLocaleRoutesFor(databases.admin),",
      "...createInterfaceLocaleRoutesFor(fakeMain),",
      "...createInterfaceLocaleRoutesFor(),",
    ]) {
      expect(entryMounted(entry)).toEqual([]);
    }
    expect(entryMounted(`routes: [\n  ...${call},\n]`)).toEqual([
      "profile.interface-locale.get",
      "profile.interface-locale.post",
    ]);
  });
});
