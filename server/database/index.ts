import type pg from "pg";

import { createLogsChainCheck } from "./evidence-chain-check.ts";
import { createBackchannelLogout, type BackchannelLogout } from "./backchannel-logout.ts";
import { createActorReader, type ActorReader } from "./current-actor.ts";
import { createDeviceLabelReader, type DeviceLabelReader } from "./device-label.ts";
import { assertNoParameterLogging, withLogCheck } from "./log-settings.ts";
import {
  createInstitutionProvisioning,
  type InstitutionProvisioning,
} from "./institution-provisioning.ts";
import { createOpenSession, type OpenSession } from "./open-session.ts";
import { createConfirmWebAuthnSession, type ConfirmWebAuthnSession } from "./operator-session.ts";
import { createOperatorApsCodes, type OperatorApsCodes } from "./operator-aps-code.ts";
import type { LegalQuery } from "./institution-addendum/index.ts";
import { createTotpAuth, type TotpAuth } from "./totp.ts";
import { createRecordLoginStudyStatus, type RecordLoginStudyStatus } from "./study-status.ts";
import { createMyAccessLogReader, type MyAccessLogReader } from "./my-access-log.ts";
import { createWorkOpener, type WorkOpener } from "./open-work.ts";
import { createOperatorLogReader, type OperatorLogReader } from "./operator-log/index.ts";
import { createRateLimitSettingsReader, type RateLimitSettingsReader } from "./settings/index.ts";
import type { ActionLogQuery } from "./action-log/index.ts";
import { createRegistry, type HealthReport, type Registry } from "./registry.ts";
import { createWithActor, type WithActor } from "./with-actor.ts";
import type { RetentionPool } from "./problem-report-retention.ts";

export {
  ACTION_LOG_NAMES_MAX,
  ACTION_LOG_PAGE,
  ACTION_LOG_VIEWS,
  ACTION_LOG_WINDOW_MS,
  createActionLogReader,
  type ActionLogQuery,
  type ActionLogReader,
  type ActionLogRow,
  type ActionLogScope,
  type ActionLogScopeRead,
  type ActionLogView,
  type ActionLogWindow,
  type ActorName,
} from "./action-log/index.ts";
export {
  createOperatorLogReader,
  OPERATOR_LOG_PAGE,
  type OperatorLogQuery,
  type OperatorLogReader,
  type OperatorLogRow,
  type OperatorLogWindow,
} from "./operator-log/index.ts";

export { createConsultationSlotStore } from "./consultation-slots/index.ts";
export { createWorkInterviewStore } from "./work-interview/index.ts";
export { createMentorshipRequestStore } from "./mentorship/index.ts";
export { createStudentMentorshipReader } from "./mentorship/index.ts";
export {
  createMentorshipEligibilityReader,
  MENTORSHIP_NOT_ELIGIBLE,
  type MentorshipEligibilityReader,
} from "./mentorship/index.ts";
export {
  createMentorshipConsultationStore,
  type ConsultationTaskKind,
  type SlotPreparation,
} from "./mentorship-consultations/index.ts";
export {
  createStudentWorkStarter,
  createStudentWorksReader,
  type StartWorkOutcome,
} from "./student-work/index.ts";
export { createTeachingTeam } from "./teaching-team/index.ts";
export { createMentorNotesStore } from "./mentor-notes/index.ts";
export { createMentorWorkingStyleStore } from "./mentor-working-style/index.ts";
export { createPracticeJournalStore } from "./practice-journal/index.ts";
export { createQuestionnaireStore, type QuestionnaireForm } from "./questionnaire/index.ts";
export {
  createQualitativeCodingStore,
  type QualCode,
  type QualCodeChange,
} from "./qualitative-coding.ts";
export {
  createWorkTeamStore,
  type ContributionSource,
  type TeamDocumentRows,
} from "./work-team/index.ts";
export { createPeerReviewStore } from "./peer-review/index.ts";
export {
  createThesisStore,
  type ThesisStore,
  createMentorshipTransferStore,
  readTransferPreview,
  type MentorshipTransferStore,
  type TransferPreview,
  createMentorSubstitutionStore,
  type MentorSubstitutionStore,
} from "./thesis/index.ts";
export { createThesisTopicStore, type ThesisTopicStore } from "./thesis-topic/index.ts";
export {
  createRepositoryDetailsStore,
  type RepositoryDetailsStore,
} from "./repository-details/index.ts";
// PRISTUP-ODLAZAK-SRV: a person leaves the institution.
export {
  createPersonOffboardingStore,
  type OffboardingOutcome,
  type PersonOffboardingStore,
} from "./person-offboarding/index.ts";
// PRISTUP-ROK-SRV: the end date of a role.
export { createRoleExpiryStore, type RoleExpiryStore } from "./role-expiry/index.ts";
// NAS-ROK-1-SRV: the end of a role and the work of people without one.
export { createRoleEndsStore, type RoleEndsStore } from "./role-ends/index.ts";
// IDN-1-SRV: the institution's confirmation of a student's study status.
export {
  createStudyConfirmationStore,
  type StudyConfirmationStore,
  type StudyValues,
} from "./study-confirmation/index.ts";
export { createThesisCommitteeStore, type ThesisCommitteeStore } from "./thesis-committee/index.ts";
export {
  createRepositoryPackageReader,
  createRepositoryPackageSecondReader,
  type RepositoryPackageReader,
  type RepositoryPackageRecord,
  type RepositoryPackageSource,
} from "./repository-package/index.ts";
export {
  createThesisOverviewStore,
  reportCount,
  type ReportCount,
  shapeReport,
  type ThesisReport,
  type ThesisReportQuery,
  type ThesisReportTotals,
  decodeThesisOverviewCursor,
  encodeThesisOverviewCursor,
  type ThesisOverviewStore,
} from "./thesis-overview/index.ts";
export {
  createInstitutionConfigStore,
  facultyRulesProblems,
  loadFacultyRules,
  type FacultyRules,
  type FacultyRulesCatalog,
  type InstitutionConfigStore,
  type InstitutionConfigVersion,
} from "./institution-config/index.ts";
// SRV-SLIKA: the signed-in person's own profile photo.
export {
  createProfilePhotoStore,
  type ProfilePhotoBytesOutcome,
  type ProfilePhotoMediaType,
  type ProfilePhotoPut,
  type ProfilePhotoPutOutcome,
  type ProfilePhotoReadOutcome,
  type ProfilePhotoRemoveOutcome,
  type ProfilePhotoStore,
  type StoredProfilePhoto,
} from "./profile-photo/index.ts";
// SRV-USTANOVA-ZNAK: the display mark of the institution and its logo.
export {
  createInstitutionBrandingStore,
  type BrandingPut,
  type BrandingPutOutcome,
  type BrandingReadOutcome,
  type BrandingWriterOutcome,
  type InstitutionBrandingStore,
  type LogoOutcome,
  type StoredBranding,
} from "./institution-branding/index.ts";
export type {
  BackchannelLogout,
  BackchannelLogoutInput,
  BackchannelLogoutResult,
} from "./backchannel-logout.ts";
export type { ActorReader, CurrentActor, CurrentActorWithInstitution } from "./current-actor.ts";
export type { DeviceLabelReader } from "./device-label.ts";
export type { OpenSession, OpenSessionInput, OpenSessionResult } from "./open-session.ts";
export type {
  InstitutionProvisioning,
  InstitutionProvisionInput,
  InstitutionProvisionOutcome,
  InstitutionSeats,
  OperatorRefusalCause,
  ProvisionedInstitution,
  InstitutionOnboarding,
  OnboardingAction,
  OnboardingRefusal,
  OperatorBrandingWrite,
  OperatorInstitutionInput,
  OperatorInstitutionRow,
  OperatorOnboardingEvent,
  OwnOnboardingEvent,
} from "./institution-provisioning.ts";
export type {
  MyAccount,
  MyAccountReader,
  MyAccountResult,
  MyAccountRole,
  MyUnit,
} from "./my-account.ts";
export type {
  CommitContextReader,
  EvidenceCommitContext,
  EvidenceCommitContextResult,
  EvidenceCommitState,
} from "./commit-context.ts";
export type {
  EvidenceAiTransferLink,
  EvidenceCommitFault,
  EvidenceCommitInput,
  EvidenceCommitOutcome,
  EvidenceCommitSigning,
  EvidenceCommitter,
  EvidenceRevisionResolution,
  ReceiptSigner,
} from "./commit-evidence.ts";
export type { OpenedWork, OpenWorkResult, ReceiptKey, WorkOpener } from "./open-work.ts";
export type { DocumentSchemaVersion, WorkVersion } from "./evidence-work-version.ts";
export type { InterfaceLocaleStore } from "./interface-locale.ts";
export {
  createProblemReportStore,
  PROBLEM_REPORT_DATABASE_ERROR,
  PROBLEM_REPORT_ERRORS,
  PROBLEM_REPORT_INVALID,
  PROBLEM_REPORT_PARAMETERS,
  PROBLEM_REPORT_ROW_MALFORMED,
  PROBLEM_REPORT_TOO_MANY,
  PROBLEM_REPORT_UNAUTHENTICATED,
} from "./problem-report.ts";
export type { ProblemReportStore } from "./problem-report.ts";
export type {
  CourseCreateOutcome,
  CourseInput,
  EnrollmentCodeIssueOutcome,
  EnrollmentCodeRevokeOutcome,
  InstitutionCourses,
} from "./institution-courses.ts";
export type {
  InstitutionMembers,
  StudentRemovalOutcome,
  StudentReturnOutcome,
} from "./institution-members.ts";
export type {
  AssignmentSubmission,
  AssignmentSubmissionsOutcome,
  AssignmentSubmissionsReader,
  ShownAssignmentSubmission,
  ShownSubmissionsOutcome,
  ShownSubmissionsReader,
} from "./assignment-submissions.ts";
export type {
  NoticeAcknowledgmentOutcome,
  NoticeAcknowledgments,
} from "./notice-acknowledgment.ts";
export type { LivePublishOutcome, LiveReadOutcome, LiveStates } from "./live-state.ts";
export type {
  MentoredWork,
  MentoredWorkOutcome,
  MentoredWorksOutcome,
  MentoredWorksReader,
} from "./mentored-works.ts";
export type {
  AssignmentWorkLanguageOutcome,
  WorkLanguageOutcome,
  WorkLanguageReadOutcome,
  WorkLanguages,
} from "./work-language.ts";
export type { Enrollment, InstitutionEnrollment } from "./institution-enrollment.ts";
export type {
  AccessLogCursor,
  AccessLogEntry,
  AccessLogRole,
  AccessLogSurface,
  MyAccessLogPage,
  MyAccessLogReader,
} from "./my-access-log.ts";
export type {
  AttachReceiptSignatureCommand,
  AttachReceiptSignatureOutcome,
  PendingBacklogRead,
  PendingBacklogRow,
  PendingReceiptQueue,
  PendingReceiptRow,
  PendingReceiptsRead,
  PendingReceiptStore,
  ReceiptKeysRead,
} from "./pending-receipt-signing.ts";
export type {
  ReplayAuthorName,
  ReplayAuthorReader,
  ReplayAuthorsResult,
  ReplaySegmentAuthor,
} from "./replay-authors.ts";
export type {
  ReplayCheckpointsResult,
  ReplayHead,
  ReplayResolutionMark,
  ReplayResolutionReader,
  ReplayResolutionsResult,
  ReplaySegmentSession,
  ReplaySessionReader,
  ReplaySessionsResult,
  ReplaySource,
  ReplaySourceResult,
  ReplaySuggestionEvent,
  ReplaySuggestionReader,
  ReplaySuggestionsResult,
} from "./replay-source.ts";
export type {
  TeamDocumentChangesReader,
  TeamDocumentChangesResult,
  TeamDocumentStoredChange,
} from "./team-document-changes.ts";
export type {
  SettingsWriteOutcome,
  SettingsWriter,
  SettingWriteBound,
  SettingWriteInput,
  SettingWriteLevel,
  SettingWriteValue,
} from "./settings-writer.ts";
export type {
  WebAuthnAddOutcome,
  WebAuthnCredential,
  WebAuthnCredentials,
  WebAuthnListOutcome,
  WebAuthnUseOutcome,
} from "./webauthn-credentials.ts";
export type { ActorTransaction, WithActor } from "./with-actor.ts";
export { connectLockClient } from "./migration-lock.ts";
export type { DatabaseHealth, DatabaseName, HealthReport } from "./registry.ts";
export { DATABASE_HEALTH_WORDS, handleConnectionErrors } from "./registry.ts";
// The factories over a pool the caller owns: the tests in tests/db build them
// over logins of their own, as Ductus tests/integration imported them from the
// modules of src/server/db. Another folder reaches this folder only through
// this file (docs/CODE_STYLE.md 6).
export { createBackchannelLogout } from "./backchannel-logout.ts";
export { createActorReader } from "./current-actor.ts";
export { createDeviceLabelReader } from "./device-label.ts";
export { createOpenSession } from "./open-session.ts";
export { createRecordLoginStudyStatus, withStudyStatus } from "./study-status.ts";
export type { LoginStudyStatus, RecordLoginStudyStatus } from "./study-status.ts";
export {
  createInstitutionOnboarding,
  createInstitutionProvisioning,
} from "./institution-provisioning.ts";
export {
  createJournalKeyReader,
  createMyAccountReader,
  MY_ACCOUNT_ROLES,
  unitOf,
} from "./my-account.ts";
// SRV-1403: the caller's own staff affiliation (identity.my_staff_affiliation).
export {
  createMyStaffAffiliationReader,
  STAFF_AFFILIATION_MISSING_CODE,
  STAFF_AFFILIATION_SOURCE_NAMES,
  type MyStaffAffiliation,
  type MyStaffAffiliationReader,
  type MyStaffAffiliationResult,
} from "./staff-affiliation.ts";
// SRV-DS-ISVU-SINK: the caller's own last ISVU sync (app.my_isvu_sync).
export {
  createMyIsvuSyncReader,
  type MyIsvuSync,
  type MyIsvuSyncReader,
  type MyIsvuSyncResult,
  // NF-N-ISVU-OCJ-SRV: the teacher's grade export to the trial ISVU source.
  createIsvuGradeExports,
  IsvuGradeRollback,
  isvuGradeConfirmationOf,
  isvuGradePreviewOf,
  type IsvuGradeConfirmation,
  type IsvuGradeExports,
  type IsvuGradePreviewed,
  type IsvuGradeRefusal,
  type IsvuGradeStep,
} from "./isvu-sync.ts";
export {
  createSchemaReadinessReader,
  MIGRATION_LOCK_KEY,
  type SchemaReadiness,
  type SchemaReadinessReader,
} from "./schema-readiness.ts";
export { createInstitutionAssignments } from "./institution-assignments.ts";
export { createInstitutionGroups } from "./institution-groups.ts";
export { createAdminCourses } from "./admin-courses.ts";
export type {
  AdminCourseInput,
  AdminCourseOutcome,
  AdminCourses,
  AdminYearOpenings,
  YearOpeningOutcome,
  YearOpeningPreview,
  YearOpeningPreviewOutcome,
  YearOpeningRow,
} from "./admin-courses.ts";
export { createRosterImports } from "./roster-imports.ts";
export { createTeacherImports, TEACHER_IMPORT_DATABASE_STATUSES } from "./institution-groups.ts";
export type {
  TeacherCandidate,
  TeacherImportConfirmOutcome,
  TeacherImportPreviewOutcome,
  TeacherImportReadOutcome,
  TeacherImportRow,
  TeacherImports,
} from "./institution-groups.ts";
export type {
  RosterConfirmOutcome,
  RosterDatabaseStatus,
  RosterImportCandidate,
  RosterImports,
  RosterPreviewOutcome,
} from "./roster-imports.ts";
export type {
  CourseGroup,
  CourseGroupsOutcome,
  CourseGroupTeacher,
  GroupCreateOutcome,
  GroupTeacherOutcome,
  InstitutionGroups,
} from "./institution-groups.ts";
export type {
  AssignmentContent,
  AssignmentCreateOutcome,
  AssignmentDocumentKind,
  AssignmentPublishOutcome,
  AssignmentSetup,
  InstitutionAssignments,
} from "./institution-assignments.ts";
export {
  createTeacherAccessReader,
  createTeacherCoursesReader,
  teacherCoursesOf,
} from "./teacher-reads.ts";
export type {
  TeacherAccessReader,
  TeacherAccessResult,
  TeacherAssignment,
  TeacherCourse,
  TeacherCoursesReader,
  TeacherCoursesResult,
} from "./teacher-reads.ts";
export { createCommitContextReader } from "./commit-context.ts";
export { createEvidenceCommitter } from "./commit-evidence.ts";
export { createEvidenceCommitHistory, type EvidenceCommitHistory } from "./commit-history.ts";
export {
  createRefusedTransitionRecorder,
  type RefusedTransitionRecorder,
} from "./refused-transition.ts";
export {
  createWorkOpener,
  OPEN_WORK_DATABASE_ERROR,
  OPEN_WORK_ERRORS,
  OPEN_WORK_NOT_ACCEPTING,
  OPEN_WORK_NOT_CONFIGURED,
  OPEN_WORK_NOT_FOUND,
  OPEN_WORK_NOT_STARTED,
  OPEN_WORK_ROW_MALFORMED,
  OPEN_WORK_UNAUTHENTICATED,
  // NF-S-EVID-IZVOZ-SRV: the evidence export reads the work's receipt keys as the open route does.
  receiptKeys,
} from "./open-work.ts";
export {
  ACCESS_LOG_PAGE,
  createMyAccessLogReader,
  MY_ACCESS_LOG_DATABASE_ERROR,
  MY_ACCESS_LOG_ERRORS,
  MY_ACCESS_LOG_NOT_FOUND,
  MY_ACCESS_LOG_ROW_MALFORMED,
  MY_ACCESS_LOG_UNAUTHENTICATED,
} from "./my-access-log.ts";
export {
  createMyAssignmentWorkReader,
  MY_ASSIGNMENT_WORK_DATABASE_ERROR,
  MY_ASSIGNMENT_WORK_ERRORS,
  MY_ASSIGNMENT_WORK_ROW_MALFORMED,
  MY_ASSIGNMENT_WORK_UNAUTHENTICATED,
} from "./my-assignment-work.ts";
export type { AssignmentWork, MyAssignmentWorkReader, WorkState } from "./my-assignment-work.ts";
export {
  createMyAssignmentsReader,
  MY_ASSIGNMENTS_SQL,
  myAssignmentOf,
  type MyAssignment,
  type MyAssignmentsReader,
  type MyAssignmentsRead,
} from "./my-assignments.ts";
export {
  createStudentAssignmentsProgressReader,
  type StudentAssignmentProgress,
  type StudentAssignmentsProgressRead,
  type StudentAssignmentsProgressReader,
} from "./student-assignments-progress.ts";
export {
  archiveDeletesOn,
  createStudentArchiveReader,
  type StudentArchiveRead,
  type StudentArchiveReader,
  type StudentArchiveSubmission,
  type StudentArchiveWork,
} from "./student-archive.ts";
export {
  readStudentEnrollments,
  type StudentEnrollment,
  type StudentEnrollmentsRead,
} from "./student-enrollments.ts";
export {
  materialFileUrl,
  readStudentMaterials,
  STUDENT_MATERIALS_SQL,
  type StudentCourseMaterials,
  type StudentMaterial,
  type StudentMaterialsRead,
} from "./student-materials.ts";
export {
  createMySubmissionStateReader,
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  MY_SUBMISSION_STATE_ERRORS,
  MY_SUBMISSION_STATE_NOT_FOUND,
  MY_SUBMISSION_STATE_ROW_MALFORMED,
  MY_SUBMISSION_STATE_UNAUTHENTICATED,
  NOT_FOUND as MY_SUBMISSION_STATE_ABSENT,
  readMySubmissionStateIn,
} from "./my-submission-state.ts";
export type {
  MySubmissionStateReader,
  StoredSubmissionState,
  StoredWordRange,
} from "./my-submission-state.ts";
export { createMyAssignmentSubmissionsReader } from "./my-assignment-submissions.ts";
export { createMySubmissionConfirmationCodeReader } from "./my-submission-confirmation-code.ts";
export type { MySubmissionConfirmationCodeReader } from "./my-submission-confirmation-code.ts";
export {
  createMyUnconfirmedSubmissionReceiptReader,
  type MyUnconfirmedSubmissionReceiptReader,
} from "./my-unconfirmed-submission-receipt.ts";
export type {
  MyAssignmentSubmissionsReader,
  StoredAssignmentSubmission,
} from "./my-assignment-submissions.ts";
export {
  createStudentNoticeReader,
  STUDENT_NOTICE_DATABASE_ERROR,
  STUDENT_NOTICE_ERRORS,
  STUDENT_NOTICE_NOT_FOUND,
  STUDENT_NOTICE_ROW_MALFORMED,
  STUDENT_NOTICE_UNAUTHENTICATED,
  type StoredNotice,
  type StudentNoticeReader,
} from "./student-notice.ts";
export {
  createInterfaceLocaleStore,
  INTERFACE_LOCALE_DATABASE_ERROR,
  INTERFACE_LOCALE_ERRORS,
  INTERFACE_LOCALE_INVALID,
  INTERFACE_LOCALE_ROW_MALFORMED,
  INTERFACE_LOCALE_UNAUTHENTICATED,
} from "./interface-locale.ts";
// The worker's read of the pending receipts, over the worker's own login;
// only the worker process builds it (D-71, D-102).
export { createPendingReceiptQueue } from "./pending-receipt-queue.ts";
export * from "./evidence-chain-check.ts";
// The worker's read of a domain's receipt keys (820b-2a), same login and owner.
export { readReceiptKeys } from "./receipt-keys.ts";
// The worker's receipt store: the key read and the attach of a signature
// (820b-2b-2), same login and owner.
export { createPendingReceiptStore } from "./pending-receipt-store.ts";
// The worker's read of the segment object a pending receipt names (SRV-1502).
export {
  createPendingReceiptObjectSource,
  type PendingReceiptObject,
  type PendingReceiptObjectRead,
  type PendingReceiptObjectSource,
} from "./receipts/index.ts";
export { createReplayAuthorReader } from "./replay-authors.ts";
export {
  createReplayResolutionReader,
  createReplaySessionReader,
  createReplaySource,
  createReplaySuggestionReader,
} from "./replay-source.ts";
export { sessionTeamDocumentChanges, teamDocumentChangesResult } from "./team-document-changes.ts";
export { createReplayRestoreReader, restoresResult } from "./replay-restores/index.ts";
export type {
  ReplayStepsNotReceivedMark,
  ReplayStepsNotReceivedReader,
  ReplayStepsNotReceivedResult,
  SummarySurface,
} from "./replay-steps-not-received/index.ts";
export {
  createReplayStepsNotReceivedReader,
  createSummaryStepsNotReceivedReader,
  stepsNotReceivedResult,
} from "./replay-steps-not-received/index.ts";
export type {
  ReplayRestoreMark,
  ReplayRestoreReader,
  ReplayRestoresResult,
} from "./replay-restores/index.ts";
export { createSettingsWriter } from "./settings-writer.ts";
export {
  createIdleMinutesFor,
  readAssignmentCitationStyle,
  readAssignmentSubmissionCitationStyles,
  readAssignmentSubmittedCitationStyle,
  readFacultyFormat,
  readSubmittedFacultyFormat,
  readPersonalSettings,
  readSettingsValues,
  readTextCheckConfig,
  readWorkCitationStyle,
  readWorkSubmissionCitationStyles,
  readWorkSubmittedCitationStyle,
  settingsCatalogue,
  writePersonalSettings,
  type CitationStyleOutcome,
  type PrintVersion,
  type SubmissionCitationStyle,
  type SubmissionCitationStylesOutcome,
  type SubmittedCitationStyleOutcome,
  type PersonalSettingWrite,
  type FacultyFormat,
  type RateLimitSettingsReader,
  type TextCheckConfig,
} from "./settings/index.ts";
export {
  BIBLIOGRAPHY_FILE_NAMES,
  BIBLIOGRAPHY_TEXT_LIMIT,
  bibliographyRecordWithId,
  isBibliographyFormat,
  parseBibliographyFile,
  parseBibliographyFileEntries,
  parseBibliographyFileRecords,
  planBibliographyImport,
  serializeBibliography,
  type BibliographyFormat,
  type BibliographyRejection,
  compareWithCatalogue,
  createWorkSources,
  isWorkSourceDoi,
  isWorkSourceIsbn,
  type CatalogueRecord,
  type SourceExistence,
  type StoredSource,
  type WorkSource,
  type WorkSourceEntry,
  type WorkSourceEntryImport,
  type WorkSourceEntryList,
  type WorkSourceEntrySave,
  type WorkSourceImport,
  type WorkSourceRecordImport,
  type WorkSourceInput,
  type WorkSourceList,
  type WorkSourceRecordList,
  type WorkSourceRecordSave,
  type WorkSourceRecordV5,
  type WorkSourceRemove,
  type WorkSourceRequirement,
  type WorkSourceSave,
  type WorkSources,
} from "./work-sources/index.ts";
export {
  createWorkRules,
  RULES_REASONS,
  RULES_SOURCES,
  type WorkRules,
  type WorkRulesChoice,
  type WorkRulesChoiceInput,
  type WorkRulesRead,
  type WorkRulesSave,
} from "./work-rules/index.ts";
export {
  createTeacherSources,
  type ProofImage,
  type ProofRequestInput,
  type RecommendationInput,
  type SourceGuidanceInput,
  type TeacherSources,
} from "./teacher-sources/index.ts";
export { createSourceNotebook, type SourceNoteFields } from "./source-notebook/index.ts";
export { createSourceAnnotations } from "./source-annotations/index.ts";
export {
  createSourceProofs,
  isSourceProofJpeg,
  SOURCE_PROOF_MAX_BYTES,
  type SourceProof,
  type SourceProofs,
} from "./source-proofs/index.ts";
export {
  createWorkAttachments,
  isWorkAttachmentMediaType,
  WORK_ATTACHMENT_MAX_BYTES,
  WORK_ATTACHMENT_SVG_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_BYTES,
  WORK_ATTACHMENTS_MAX_COUNT,
  WORK_ATTACHMENT_MEDIA_TYPES,
  type WorkAttachment,
  type WorkAttachmentAdd,
  type WorkAttachmentBlur,
  type WorkAttachmentBlurAdd,
  type WorkAttachmentBlurInput,
  type WorkAttachmentBlurList,
  type WorkAttachmentOrigin,
  type WorkAttachmentOriginAdd,
  type WorkAttachmentOriginInput,
  type WorkAttachmentOriginList,
  type WorkAttachmentRemoved,
  type WorkAttachmentInput,
  type WorkAttachmentList,
  type WorkAttachmentListed,
  type WorkAttachmentMediaType,
  type WorkAttachmentRead,
  type WorkAttachmentRecord,
  type WorkAttachments,
} from "./work-attachments/index.ts";
export {
  createResearchAttachments,
  type ResearchAttachment,
  type ResearchAttachmentAdd,
  type ResearchAttachmentDescribe,
  type ResearchAttachmentInput,
  type ResearchAttachmentList,
  type ResearchAttachmentRead,
  type ResearchAttachmentRecord,
  type ResearchAttachments,
  type ResearchPackage,
  type ResearchPackageItem,
  bytesMatchMediaType,
  checkResearchAttachmentDescription,
  isResearchAttachmentKind,
  mediaTypeOfFileName,
  RESEARCH_ATTACHMENT_MAX_BYTES,
  researchAttachmentCitation,
  researchAttachmentManifestSha256,
  type ResearchAttachmentDescription,
  type ResearchAttachmentKind,
} from "./research-attachments/index.ts";
// PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work as versioned attachments.
export {
  createWorkDrawings,
  type WorkDrawing,
  type WorkDrawingList,
  type WorkDrawingRead,
  type WorkDrawings,
  type WorkDrawingStored,
  type WorkDrawingUpload,
  type WorkDrawingVersion,
  type WorkDrawingVersionRecord,
  type WorkDrawingWrite,
  drawingMediaTypeOfFileName,
  isDwg,
  isDxf,
  isPdf,
  isWorkDrawingText,
  WORK_DRAWING_MAX_BYTES,
  WORK_DRAWING_PREVIEW_MAX_BYTES,
  WORK_DRAWING_SUMMARY_MAX,
  WORK_DRAWING_SVG_MAX_BYTES,
  WORK_DRAWING_TITLE_MAX,
  type WorkDrawingMediaType,
  type WorkDrawingPreviewType,
} from "./work-drawings/index.ts";
// R-11: the places of those versions in the record the replay shows.
export {
  readReplayDrawingVersions,
  type ReplayDrawingVersion,
  type ReplayDrawingVersionsOutcome,
} from "./replay-drawing-versions/index.ts";
// SRV-PUSH: the ports of Web Push and the pure rules the edge and the worker apply.
export {
  createPushQueue,
  createPushStore,
  encryptPushPayload,
  parsePushSubscription,
  parseVapidKeys,
  PUSH_ENABLED,
  pushOutcomeOf,
  pushPayload,
  pushRequestHeaders,
  vapidAuthorization,
  type PushCategory,
  type PushChange,
  type PushDelivery,
  type PushOutcome,
  type PushPreferences,
  type PushPreferencesAnswer,
  type PushQueue,
  type PushQueuePool,
  type PushRefusal,
  type PushStore,
  type PushSubscriptionKeys,
  type VapidKeys,
} from "./push/index.ts";
export {
  createDeadlineExtensions,
  type DeadlineExtension,
  type DeadlineExtensionAdd,
  type DeadlineExtensionInput,
  type DeadlineExtensionList,
  type DeadlineExtensions,
} from "./deadline-extensions/index.ts";
export {
  createDeadlineExtensionsSome,
  type DeadlineExtensionsSome,
} from "./deadline-extensions/index.ts";
export {
  createTeamDeadlineGrants,
  type TeamDeadlineGrant,
  type TeamDeadlineGrantInput,
  type TeamDeadlineGrantList,
  type TeamDeadlineGrantResult,
  type TeamDeadlineGrants,
} from "./deadline-extensions/index.ts";
export {
  createExtensionRequests,
  type ExtensionRequest,
  type ExtensionRequestCreate,
  type ExtensionRequestDecision,
  type ExtensionRequestDecisionInput,
  type ExtensionRequestInput,
  type ExtensionRequestList,
  type ExtensionRequests,
  type ExtensionRequestState,
  type OwnExtensionRequest,
  type OwnExtensionRequestList,
} from "./deadline-extensions/index.ts";
export {
  createDeadlineRequests,
  type DeadlineDecision,
  type DeadlineDecisionInput,
  type DeadlineRequest,
  type DeadlineRequestCreate,
  type DeadlineRequestInput,
  type DeadlineRequestList,
  type DeadlineRequests,
  type DeadlineRequestWithdraw,
  type OwnDeadlineRequest,
  type OwnDeadlineRequestList,
} from "./deadline-requests/index.ts";
export {
  createEventDisputes,
  EVENT_DISPUTE_KINDS,
  type EventDispute,
  type EventDisputeAdd,
  type EventDisputeInput,
  type EventDisputeKind,
  type EventDisputeList,
  type EventDisputes,
} from "./event-disputes/index.ts";
export {
  createEventExplanations,
  type EventExplanation,
  type EventExplanationAdd,
  type EventExplanationList,
  type EventExplanationWorkInput,
  type EventExplanations,
} from "./event-explanations/index.ts";
export {
  createSubmissionWithdrawals,
  type StoredWithdrawalReceipt,
  type SubmissionHistoryEvent,
  type SubmissionWithdrawals,
} from "./submission-withdrawal/index.ts";
export {
  createAssignmentCopy,
  type AssignmentCopy,
  type AssignmentCopyInput,
  type AssignmentCopyResult,
} from "./assignment-copy/index.ts";
export {
  createCourseCopy,
  type CourseCopy,
  type CourseCopyInput,
  type CourseCopyPair,
  type CourseCopyResult,
} from "./course-copy/index.ts";
export {
  createCourseOpenings,
  type CourseOpeningInput,
  type CourseOpeningResolution,
  type CourseOpeningResult,
  type CourseOpenings,
  type CourseOpeningState,
  type OpenedCourse,
  type OpenedCoursesResult,
  type ResolutionResult,
} from "./course-openings/index.ts";
export {
  createCourseUnits,
  type CourseUnit,
  type CourseUnitChange,
  type CourseUnits,
  type CourseUnitsResult,
} from "./course-units/index.ts";
export {
  type AiRecord,
  type AiRecordChange,
  type AiRecordCheck,
  type AiRecords,
  type AiRecordsResult,
  type AiRecordUnit,
  createAiRecords,
} from "./ai-records/index.ts";
export {
  createRhythmUnits,
  type RhythmUnit,
  type RhythmUnitChange,
  type RhythmUnits,
  type RhythmUnitsResult,
} from "./rhythm-units/index.ts";
export {
  createSubmittedWorksReader,
  type SubmittedWorkSource,
  type SubmittedWorksOutcome,
  type SubmittedWorksReader,
} from "./submitted-works/index.ts";
export {
  createMerlinPackages,
  type MerlinPackageDownload,
  type MerlinPackageRead,
  type MerlinPackageRequest,
  type MerlinPackages,
  type MerlinPackageState,
  type MerlinPackageStatus,
  type MerlinPackageWrite,
} from "./merlin-packages/index.ts";
export {
  createWorkVersionsReader,
  pageOf as workVersionsPageOf,
  WORK_VERSIONS_PAGE_SIZE,
  type WorkVersionsItem,
  type WorkVersionsPage,
  type WorkVersionsReader,
} from "./work-versions/index.ts";
export {
  createWorkCommentsReader,
  type WorkComments,
  type WorkCommentsReader,
  createWorkExportFormatReader,
  createWorkCitationStyleWriter,
  createWorkFacultyStyleReader,
  createWorkExportRulesStateReader,
  createWorkExportReader,
  readWorkExport,
  type WorkExportFormat,
  type WorkExportFormatReader,
  type WorkCitationStyleWriter,
  type WorkFacultyStyleReader,
  type WorkExportReader,
  type WorkExportRulesState,
  type WorkExportRulesStateReader,
  type WorkExportSource,
} from "./work-export/index.ts";
export {
  createPortableRecordReader,
  type PortableRecordRead,
  type PortableRecordReader,
  type PortableRecordRows,
} from "./portable-record/index.ts";
// NF-PORTFELJ: the student's process portfolio across the whole study.
export {
  createPortfolioReader,
  MAX_PORTFOLIO_WORKS,
  type PortfolioItemRows,
  type PortfolioRead,
  type PortfolioReader,
} from "./portable-record/index.ts";
// OC-83: the record of the published grade of the student's own work.
export {
  createGradeRecordReader,
  type GradeRecordRead,
  type GradeRecordReader,
} from "./portable-record/index.ts";
// NF-S-EVID-IZVOZ-SRV: the student's own evidence up to the last confirmed revision.
export {
  createEvidenceExportReader,
  createSubmittedUnderReader,
  type SubmittedUnder,
  type SubmittedUnderReader,
  type EvidenceExportReader,
  type EvidenceExportSegmentRow,
  type EvidenceExportSource,
  type EvidenceExportSourceRead,
} from "./evidence-export/index.ts";
// SRV-DNEVNIK-WORKER-PRAVA: the worker's reads for the nightly chain check of the writing record.
export * from "./worker-nightly-chain/index.ts";
export {
  createConsultationRecords,
  isCalendarDate,
  recordsOf,
  type AddAnswer,
  type Addition,
  type ConfirmationState,
  type ConsultationRecord,
  type ConsultationRecords,
  type CreateAnswer,
  type ListAnswer,
  type RecordInput,
} from "./consultation-records/index.ts";
export {
  createTeacherEditorStore,
  type StepInput,
  type StepKind,
  type StepState,
  type TeacherEditorStore,
} from "./teacher-editor/index.ts";
export { createWorkMilestones } from "./work-milestones/index.ts";
export {
  createMilestoneTemplate,
  type MilestoneTemplate,
  type MilestoneTemplateItem,
  type MilestoneTemplateVersion,
} from "./milestone-template/index.ts";
export {
  createAssignmentRubric,
  defaultRubricCriteria,
  type AssignmentRubric,
  type AssignmentRubricStore,
  type RubricCriterion,
  type RubricScaleEntry,
} from "./assignment-rubric/index.ts";
export {
  createRubricVariants,
  type RubricVariants,
  type RubricVariantsStore,
  type RubricVariantText,
  type StudentRubricVariant,
  type TeacherRubricVariant,
} from "./rubric-variants/index.ts";
export {
  createStudentTaskPlanPort,
  type StudentTaskPlanPort,
  type TaskPlan,
  type TaskPlanRead,
  type TaskPlanStep,
  type TaskPlanSuggestion,
  type TaskPlanSuggestionRead,
  type TaskPlanWrite,
} from "./student-task-plan/index.ts";
export {
  createWritingPaceReader,
  type WritingPace,
  type WritingPacePlan,
  type WritingPaceRead,
  type WritingPaceReader,
} from "./writing-pace/index.ts";
export {
  createAssignmentMilestonesStore,
  type AssignmentMilestoneChange,
  type AssignmentMilestoneRow,
  type AssignmentMilestonesAnswer,
  type AssignmentMilestonesRefusal,
  type AssignmentMilestonesStore,
} from "./assignment-milestones/index.ts";
export {
  createAssignmentCodeTests,
  type AssignmentCodeTestsRevision,
  type AssignmentCodeTestsStore,
  type StoredCodeTest,
} from "./assignment-code-tests/index.ts";
export {
  createAssessmentPublication,
  createCourseWorkGrades,
  createExerciseRubricPublication,
  createWorkGrade,
  createWorkRubric,
  createWorkRubricAid,
  type AssessmentDraftItem,
  type AssessmentPublicationInput,
  type ExerciseRubricPublicationInput,
  type WorkGradeInput,
  type WorkRubricAidEntry,
  type WorkRubricAidExample,
  type WorkRubricAidRefusal,
  type WorkRubricAidStore,
  type WorkRubricLevel,
  type WorkRubricMark,
  type WorkRubricMarks,
  type WorkRubricRefusal,
  type WorkRubricStore,
} from "./work-rubric/index.ts";
export {
  createWorkTemplate,
  type WorkTemplate,
  type WorkTemplateContent,
  type WorkTemplateSection,
  type WorkTemplateTitleField,
  type WorkTemplateVersion,
} from "./work-template/index.ts";
export {
  createAssignmentTemplate,
  type AssignmentTemplate,
  type AssignmentTemplateReadResult,
  type AssignmentTemplateSetResult,
  type FrozenAssignmentTemplate,
} from "./assignment-template/index.ts";
// ED-POCETNI-PAPIR-SRV: the title page of the student's own work.
export {
  createAssignmentTitlePage,
  titlePageRequiredBy,
  type AssignmentTitlePage,
  type AssignmentTitlePageReadResult,
  type AssignmentTitlePageStore,
  type TitlePageValues,
} from "./assignment-title-page/index.ts";
// ANON-OCJENJIVANJE-SRV: anonymous grading of one assignment.
export {
  ANONYMOUS_GRADING_SQL,
  anonymousGradingViewOf,
  createAnonymousGrading,
  type AnonymousGradingReadOutcome,
  type AnonymousGradingState,
  type AnonymousGradingStore,
  type AnonymousGradingSecondReadOutcome,
  type AnonymousGradingSecondView,
  type AnonymousGradingView,
  type AnonymousGradingWriteOutcome,
} from "./anonymous-grading/index.ts";
// PROC-DODATAK-SRV: the add-in for Word and LibreOffice.
export {
  createAddinLinkStore,
  type AddinLinkRow,
  type AddinLinkStore,
  type AddinRecordRow,
  type AddinRecordToAdd,
  type AddinRecordWithText,
  type AddinSourceValue,
} from "./addin-link/index.ts";
export {
  createAccountOf,
  createReturnForRevision,
  createReturnsForRevision,
  type ReturnsForRevision,
} from "./return-for-revision/index.ts";
export { createWebAuthnCredentials } from "./webauthn-credentials.ts";
export { createConfirmWebAuthnSession, createOperatorSessionReader } from "./operator-session.ts";
export type { ConfirmWebAuthnSession, OperatorSessionState } from "./operator-session.ts";
export { createOperatorApsCodes } from "./operator-aps-code.ts";
export type {
  OperatorApsCodeIssue,
  OperatorApsCodes,
  OperatorApsRedeemed,
} from "./operator-aps-code.ts";
export {
  createFreshSecondFactorReader,
  createSecondFactorStatusReader,
  createTotpAuth,
  TOTP_SQL,
} from "./totp.ts";
export type {
  FreshSecondFactorReader,
  FreshSecondFactorRefusal,
  SecondFactorStatus,
  SecondFactorStatusReader,
  TotpUnavailableReason,
  TotpAuth,
  TotpRefusal,
  TotpSecretRow,
} from "./totp.ts";
export { createInstitutionCourses } from "./institution-courses.ts";
export { createInstitutionMembers } from "./institution-members.ts";
export { createWorkLanguages } from "./work-language.ts";
export {
  createAssignmentSubmissionsReader,
  createShownSubmissionsReader,
  shownSubmissionOf,
  submissionOf,
} from "./assignment-submissions.ts";
export {
  createTeacherSubmissionReader,
  type TeacherSubmissionReader,
  createAssignmentStatusExportReader,
  createCourseStatusExportReader,
  type StatusExportFormat,
  type StatusExportReader,
  type StatusExportRow,
} from "./teacher-submissions/index.ts";
export {
  createTeacherDeclarationConversationReader,
  createTeacherDeclarationReader,
  type TeacherDeclarationConversation,
  type TeacherDeclarationConversationReader,
  type TeacherDeclaration,
  type TeacherDeclarationReader,
} from "./teacher-declaration/index.ts";
export {
  createAddendumInstitutionLabels,
  createInstitutionAddendumStore,
  createInstitutionAdminCheck,
  type AddendumDeciderKind,
  type AddendumInForce,
  type AddendumInstitutionLabels,
  type AddendumLanguage,
  type AddendumVersion,
  type InstitutionAddendumStore,
  type InstitutionAdminAnswer,
  type InstitutionAdminCheck,
  type LegalQuery,
} from "./institution-addendum/index.ts";
export {
  createLegalHolds,
  type LegalHold,
  type LegalHolds,
  type LegalHoldSubjectType,
} from "./legal-hold/index.ts";
export {
  createWithheldItems,
  type WithheldItem,
  type WithheldItems,
} from "./withheld-item/index.ts";
export {
  createWorkDeletion,
  type OwnDeletionRequest,
  type PendingDeletionRequest,
  type TrashedDraft,
  type WorkDeletion,
  type WorkDeletionRefusal,
} from "./work-deletion/index.ts";
export {
  createOwnStudentDataExportWorker,
  createStudentDataExports,
  createStudentDataExportWorker,
  type StudentDataExportContents,
  type StudentDataExportRow,
  type StudentDataExports,
  type StudentDataExportState,
  type OwnStudentDataExportWorkerPort,
  type StudentDataExportWorkerPort,
} from "./student-data-export/index.ts";
// POST-SRV-MOJI-PODACI: the download of the caller's own data.
export {
  createMyDataExports,
  type MyDataContents,
  type MyDataExports,
  zagrebReadableMinute,
} from "./my-data-export/index.ts";
export {
  createTeacherSubmissionNotesReader,
  type TeacherSubmissionNote,
  type TeacherSubmissionNotesReader,
} from "./teacher-submission-notes/index.ts";
export { createMentoredWorksReader } from "./mentored-works.ts";
export { createLiveStates, readLiveState } from "./live-state.ts";
export { createNoticeAcknowledgments } from "./notice-acknowledgment.ts";
export {
  createInstitutionEnrollment,
  ENROLLMENT_DATABASE_ERROR,
  ENROLLMENT_ERRORS,
  ENROLLMENT_EXPIRED_CODE,
  ENROLLMENT_FORBIDDEN,
  ENROLLMENT_REFUSED,
  ENROLLMENT_ROW_MALFORMED,
  ENROLLMENT_TOO_MANY_ATTEMPTS,
  ENROLLMENT_UNAUTHENTICATED,
} from "./institution-enrollment.ts";
export {
  createStudentAssignmentsReader,
  createStudentMentoredAssignmentsReader,
} from "./student-assignments.ts";
// FUN-ROKOVI-LJUSKA-SRV: the caller's nearest deadlines for the shell.
export {
  createUpcomingDeadlinesReader,
  UPCOMING_DEADLINES_SQL,
  upcomingDeadlineOf,
  type UpcomingDeadline,
  type UpcomingDeadlinesRead,
  type UpcomingDeadlinesReader,
} from "./upcoming-deadlines.ts";
// STU-KALENDAR-VEZA: the student's calendar link and its public feed.
export {
  calendarFeedEventOf,
  createCalendarFeedStore,
  type CalendarFeedCoursesRotated,
  type CalendarFeedEvent,
  type CalendarFeedStore,
} from "./calendar-feed.ts";
// NF-N-KAL-SRV: the deadline calendar of a teacher and mentor.
export {
  createDeadlineCalendarReader,
  DEADLINE_CALENDAR_MAX_DAYS,
  DEADLINE_CALENDAR_MAX_ITEMS,
  DEADLINE_CALENDAR_SQL,
  deadlineCalendarItemOf,
  isDeadlineCalendarRange,
  type DeadlineCalendarItem,
  type DeadlineCalendarRead,
  type DeadlineCalendarReader,
} from "./teacher-deadline-calendar.ts";
// NTE-PLO-1-SRV: what waits for a teacher.
export {
  createPendingSummaryReader,
  PENDING_SUMMARY_MAX_ITEMS,
  PENDING_SUMMARY_SQL,
  type PendingSummary,
  type PendingSummaryRead,
  type PendingSummaryReader,
} from "./teacher-pending-summary.ts";
export type {
  StudentAssignmentRow,
  StudentAssignmentsRead,
  StudentAssignmentsReader,
  StudentMentoredAssignmentRow,
  StudentMentoredAssignmentsRead,
  StudentMentoredAssignmentsReader,
} from "./student-assignments.ts";
export { createStudentNoticeRead } from "./student-notice-read.ts";
export {
  type ConversationSummary,
  createStudentConversationsReader,
  STUDENT_CONVERSATIONS_DATABASE_ERROR,
  STUDENT_CONVERSATIONS_NOT_FOUND,
  STUDENT_CONVERSATIONS_ROW_MALFORMED,
  STUDENT_CONVERSATIONS_UNAUTHENTICATED,
  type StudentConversationsReader,
} from "./student-assistant-conversations.ts";
export type { NoticeReadOutcome, StudentNoticeRead } from "./student-notice-read.ts";
export {
  createTeacherWork,
  type TeacherWork,
  type TeacherWorkOutcome,
  type TeacherWorkRead,
  type TeacherWorkOptions,
  type TeacherWorkState,
} from "./teacher-work/index.ts";
export {
  namesWithheld,
  shownStudentIds,
  shownWorkIds,
  withStudent,
  withWork,
  withWorks,
  WorkRefMalformed,
  type ResolvedStudent,
  type ResolvedStudentId,
  type ResolvedWork,
  type ResolvedWorkId,
} from "./work-ref/index.ts";
export {
  createTeacherSubmittedVersion,
  type SubmittedVersionOutcome,
  type TeacherSubmittedVersion,
} from "./teacher-submitted-version/index.ts";
export { createWorkFiles, type SubmittedFileOutcome, type WorkFiles } from "./work-file/index.ts";
// PROC-RAZGOVOR-SRV: the suggested conversation questions of a submitted work.
export {
  createInterviewQuestionSuggestions,
  type InterviewQuestionSuggestions,
  type InterviewSubmittedText,
  type InterviewSuggestionBegin,
  type InterviewSuggestionFinish,
} from "./interview-question-suggestions/index.ts";
export {
  createOriginKind,
  type LektaEdit,
  ORIGIN_KINDS_WITH_UNKNOWN,
  type OriginCompositionOutcome,
  type OriginCompositionSecondOutcome,
  type OriginExplainOutcome,
  type OriginKind,
  type OriginKindName,
  type OriginPart,
  type OriginRecordKind,
  type OriginRecordOutcome,
  type OriginSegment,
  type OriginSegmentInput,
  type OriginSegmentsOutcome,
  type OriginSegmentsRecordOutcome,
  type TypedBound,
} from "./origin-kind/index.ts";
export {
  createSubmissionWordRangeReader,
  type SubmissionWordRangeRead,
  type SubmissionWordRangeReader,
} from "./submission-word-range.ts";
export {
  createDeclarationQuestionPort,
  createDeclarationRequiredSwitch,
  createSubmissionDeclarationGate,
  type DeclarationQuestionPort,
  type DeclarationQuestionSetting,
  type DeclarationFormPublished,
  type DeclarationRequiredSetting,
  type DeclarationRequiredSwitch,
  type SubmissionDeclarationGate,
  type SubmissionDeclarationGateAnswer,
} from "./declaration/index.ts";
export {
  createProfileToolsPort,
  type ProfileToolsPort,
  type ProfileToolsSetting,
  type StudentProfileTools,
} from "./profile-tools/index.ts";
export {
  COURSE_PAGE_SQL,
  createCoursePagePort,
  type CoursePagePort,
  type CoursePageRead,
  type PassingRules,
  passingRulesOf,
} from "./course-page/index.ts";
export {
  type CoursePassingRulesPort,
  type CoursePassingRulesResult,
  createCoursePassingRulesPort,
  type PassingRulesInput,
} from "./course-passing-rules/index.ts";
export {
  type CourseAnnouncementDraft,
  type CourseAnnouncementPostResult,
  type CourseAnnouncementRow,
  type CourseAnnouncementsPageRead,
  type CourseAnnouncementsPort,
  type CourseAnnouncementsResult,
  createCourseAnnouncementsPort,
} from "./course-announcements/index.ts";
export {
  type ConversationDraft,
  type ConversationMessagePostResult,
  type ConversationMessageRow,
  type ConversationMessagesPageRead,
  type ConversationMessagesResult,
  type ConversationReadResult,
  type ConversationRow,
  type ConversationSetting,
  type ConversationSettingResult,
  type ConversationsPageRead,
  type ConversationsResult,
  type ConversationStartResult,
  type MessagesPort,
  type MessagesRefusal,
  type MuteDuration,
  createMessagesPort,
  // POST-SRV-ODSUTNOST: the away notes beside a page and the caller's own away period.
  type ConversationAwayNoticeRow,
  type AwayPeriod,
  type AwayPort,
  type AwayResult,
  type AwayState,
  createAwayPort,
  // PAR-POR-KONTEKST-SRV: the course or work a conversation is about.
  type ConversationContext,
} from "./messages/index.ts";
// NF-N-PRIGOVOR-SRV: the student's objection to a published assessment and the teacher's answer.
export {
  type AssessmentObjectionAnswer,
  type AssessmentObjectionAnswerInput,
  type AssessmentObjectionFile,
  type AssessmentObjectionInput,
  type AssessmentObjections,
  type AssessmentObjectionTrailRead,
  createAssessmentObjections,
  type OwnAssessmentObjectionsRead,
  type TeacherAssessmentObjectionsRead,
} from "./assessment-objections/index.ts";
export {
  type CourseSyllabusPort,
  type CourseSyllabusResult,
  createCourseSyllabusPort,
  type Syllabus,
  type SyllabusInput,
} from "./course-syllabus/index.ts";
export {
  type CourseWeek,
  type CourseWeekInput,
  type CourseWeekMaterialFile,
  type CourseWeekMaterialFileResult,
  type CourseWeekMaterialInput,
  type CourseWeeklyPlan,
  type CourseWeeklyPlanPort,
  type CourseWeeklyPlanResult,
  createCourseWeeklyPlanPort,
} from "./course-weekly-plan/index.ts";
export {
  createOwnReuseReader,
  type OwnReuseReader,
  type OwnReuseRecord,
  type OwnReuseSources,
} from "./own-reuse/index.ts";
export {
  createSourceRulePort,
  type SourceRule,
  type SourceRulePort,
  type SourceRuleResult,
  type SourceRuleValue,
} from "./source-rule/index.ts";
export {
  createLateRulePort,
  type LateRule,
  type LateRulePort,
  type LateRuleResult,
  type LateRuleValue,
  type LateSubmissionView,
  type StudentLateSubmissions,
  type TeacherLateSubmissions,
} from "./late-rule/index.ts";
export {
  createSubmissionContentsPort,
  type SubmissionContentsEntry,
  type SubmissionContentsPort,
  type SubmissionContentsResult,
} from "./submission-contents/index.ts";
export {
  createSubmissionTitlesPort,
  type SubmissionTitlesPort,
} from "./submission-titles/index.ts";
export {
  createSubmissionReflectionsPort,
  type SubmissionReflection,
  type SubmissionReflectionAdd,
  type SubmissionReflectionInput,
  type SubmissionReflectionsPort,
  type SubmissionReflectionsRead,
} from "./submission-reflections/index.ts";
export {
  createLateSubmissionPort,
  type LateSubmissionPort,
  type LateSubmissionSetting,
} from "./late-submission.ts";
export {
  createSubmissionReconstructionPort,
  type SubmissionReconstructionPort,
  type SubmissionReconstructionRead,
  type SubmissionReconstructionState,
} from "./submission-reconstruction.ts";
export {
  createCourseAssistantPort,
  type AssistantAvailability,
  type AssistantRequestCount,
  type AssistantRequestLimit,
  type CourseAssistantPort,
  type CourseAssistantSwitch,
} from "./course-assistant.ts";
export {
  createCourseAnalytics,
  createWorkAnalyticsShown,
  workAnalyticsShown,
  type CourseAnalytic,
  type CourseAnalytics,
} from "./course-analytics/index.ts";
export {
  createInputRhythm,
  RHYTHM_MAX_GAPS_PER_BURST,
  type InputRhythm,
  type RhythmBurst,
} from "./input-rhythm/index.ts";
export {
  createRevisionRestore,
  RESTORE_MAX_FROM,
  type RestoreOutcome,
  type RestoreRecord,
  type RevisionRestore,
} from "./revision-restore/index.ts";
export {
  createParagraphRestores,
  type ParagraphRestore,
  type ParagraphRestores,
  type RestoredParagraph,
} from "./paragraph-restore/index.ts";
export {
  createRevisionPoint,
  isPointName,
  POINT_NAME_LIMIT,
  type RevisionPoint,
  type RevisionPointRecord,
} from "./revision-point/index.ts";
export {
  createReplayMoments,
  type ReplayComment,
  type ReplayDeclaration,
  type ReplayMoments,
} from "./replay-moments/index.ts";
export {
  createWorkRecordState,
  type WorkRecordState,
  type WorkRecordStateName,
} from "./work-record-state/index.ts";
export {
  createWorkRulesAtStart,
  type ReadWorkRulesAtStart,
  type WorkRulesAtStart,
} from "./work-rules-at-start/index.ts";
export {
  createVersionNotes,
  isVersionNote,
  VERSION_NOTE_LIMIT,
  VERSION_NOTES_PAGE_SIZE,
  type VersionNote,
  type VersionNotes,
} from "./version-notes/index.ts";
export {
  createEditingPlaces,
  type EditingPlace,
  type EditingPlaceResult,
  type EditingPlaces,
} from "./editing-place/index.ts";
export {
  CHANGE_CRITERIA_LIMIT,
  type ChangeCriteria,
  type ChangeCriterionLink,
  type ChangeCriterionWrite,
  createChangeCriteria,
} from "./change-criteria/index.ts";
export {
  COURSE_ROLLOUT_STATES,
  COURSE_ROLLOUTS_MAX,
  createCourseRollouts,
  isCourseRolloutInput,
  type CourseRollout,
  type CourseRolloutInput,
  type CourseRolloutResult,
  type CourseRolloutState,
  type CourseRollouts,
} from "./course-rollouts/index.ts";
export {
  createFacultyExamTerms,
  EXAM_TERM_GRANULARITIES,
  EXAM_TERM_KINDS,
  isExamTermDay,
  isExamTermName,
  isExamTermNote,
  isExamTermSource,
  type ExamTerm,
  type ExamTermGranularity,
  type ExamTermInput,
  type ExamTermKind,
  type ExamTermResult,
  type ExamTermV2,
  type ExamTermV2Input,
  type FacultyExamTerms,
  type StudentExamTerms,
} from "./faculty-exam-terms/index.ts";
export {
  createFacultyExamTermProposals,
  isExamTermProposalInput,
  type ExamTermProposal,
  type ExamTermProposalInput,
  type FacultyExamTermProposals,
} from "./faculty-exam-term-proposals/index.ts";
export {
  createAssistantMatch,
  type AssistantMatch,
  type AssistantMatchCheckOutcome,
  type AssistantMatchFinding,
  type AssistantMatchFound,
  type AssistantMatchListOutcome,
} from "./assistant-match/index.ts";
// PODUDARNOST-SRV (D-260): the version of a work whose similarity is checked.
export {
  createSimilarityExclusions,
  createSimilaritySettings,
  createSimilarityWorkReader,
  type SimilarityExclusionRecord,
  type SimilarityExclusions,
  type SimilaritySettingsStore,
  type SimilarityWork,
  type SimilarityWorkReader,
} from "./work-similarity/index.ts";
export {
  createReportExclusions,
  type ReportExclusionInput,
  type ReportExclusionRecord,
  type ReportExclusions,
} from "./report-exclusions/index.ts";
// LTI13-SRV: the LTI 1.3 tool: launches, account and resource links, scores, members.
export {
  createLti13Store,
  type Lti13Attempt,
  type Lti13Claim,
  type Lti13DeepLinkTarget,
  type Lti13LaunchClaims,
  type Lti13Link,
  type Lti13MembersTarget,
  type Lti13ScoreOutcome,
  type Lti13ScoreTarget,
  type Lti13Store,
} from "./lti13/index.ts";
export {
  createAiTransfers,
  type AiTransferCreated,
  type AiTransferCreateOutcome,
  type AiTransfers,
  type RecordedAiTransfer,
  type RecordedAiTransfersOutcome,
} from "./ai-transfer/index.ts";
export {
  COURSE_THRESHOLD_KINDS,
  createFacultyThresholds,
  THRESHOLD_ORIGINS,
  THRESHOLD_ORIGINS_WITH_UNKNOWN,
  type CourseThresholdKind,
  type FacultyThresholds,
  type Threshold,
  type ThresholdComparison,
  type ThresholdOrigin,
  type ThresholdOriginWithUnknown,
  type ThresholdState,
} from "./faculty-thresholds/index.ts";
export {
  AI_LEVELS_SQL,
  createAiLevels,
  type AiLevel,
  type AiLevelInput,
  type AiLevelNames,
  type AiLevels,
  type AiLevelWriteOutcome,
} from "./ai-levels.ts";
export { createTeacherNotes, TEMPLATE_KINDS } from "./teacher-notes.ts";
export {
  createTeacherSecondFactorSetting,
  TEACHER_SECOND_FACTOR_SQL,
  type TeacherSecondFactorSetting,
} from "./teacher-second-factor.ts";
export {
  createTeacherDefenceQuestions,
  type DefenceQuestion,
  type TeacherDefenceQuestions,
} from "./teacher-defence-questions/index.ts";
export {
  createWorkDefence,
  DEFENCE_KINDS,
  type DefenceAct,
  type DefenceEvent,
  type WorkDefence,
} from "./work-defence/index.ts";
export {
  createStudioMentoring,
  PREP_KINDS,
  TWO_MENTOR_KINDS,
  type Agreement,
  type AgreementChange,
  type AgreementState,
  type GroupGuide,
  type MentoringRefusal,
  type NewAgreement,
  type NewGroupGuide,
  type NewReadingNote,
  type PrepAct,
  type PrepEvent,
  type PrepKind,
  type ReadingAspect,
  type ReadingNote,
  type StudentGroupGuide,
  type StudioMentoring,
  type TeacherGroupGuide,
  type TwoMentorAct,
  type TwoMentorEvent,
  type TwoMentorKind,
  type Visibility,
} from "./studio-mentoring/index.ts";
export {
  createTeacherWorkingCriteria,
  WORKING_CRITERIA,
  type Assessment as WorkingCriterionAssessment,
  type TeacherWorkingCriteria,
  type WorkingCriterion,
  type WorkingCriterionId,
} from "./teacher-working-criteria/index.ts";
export {
  createTeacherPrivateNotes,
  type PrivateNote,
  type TeacherPrivateNotes,
} from "./teacher-private-notes/index.ts";
export { createStudioExchange, type ExchangeLane } from "./studio-exchange/index.ts";
export { createStudioAssessments } from "./studio-assessment/index.ts";
export {
  createTeacherStudio,
  isTeacherStudioState,
  type TeacherStudio,
} from "./teacher-studio/index.ts";
export {
  createStudentStudio,
  isStudentStudioState,
  type StudentStudio,
} from "./student-studio/index.ts";
export {
  createTeacherReadingProgress,
  type ReadChapter,
  type TeacherReadingProgress,
} from "./teacher-reading-progress/index.ts";
export {
  createTeacherVersionReadingProgress,
  type TeacherVersionReadingProgress,
} from "./teacher-version-reading-progress/index.ts";
export {
  createConsultationMinutes,
  type ConfirmAnswer,
  type ConfirmedMinutes,
  type ConsultationMinutes,
  type ListConfirmationsAnswer,
  type ListedConfirmation,
  type MinutesAnswer,
  type MinutesCopy,
} from "./consultation-minutes/index.ts";
export {
  createTeacherSubmissionVersion,
  roundOf,
  type SubmissionEvent,
  type SubmissionVersionOutcome,
  type TeacherSubmissionVersion,
} from "./teacher-submission-version/index.ts";
export {
  createTeacherTextNotes,
  type StudentTextNote,
  type TeacherTextNotes,
  type TextNote,
} from "./teacher-private-notes/index.ts";
export type { CommentTemplate, TeacherNote, TeacherNotes, TemplateKind } from "./teacher-notes.ts";
export { createWorkRevisionDue, type WorkRevisionDue } from "./work-revision-due/index.ts";
export { createWorkRetention, type WorkRetention } from "./work-retention/index.ts";
// SRV-PREDANO-4: the mentor's closing review of a submitted work.
export {
  createWorkConclusions,
  type TeacherWorkConclusion,
  type TeacherWorkConclusionState,
  type WorkConclusionLockedDraft,
  type WorkConclusionPackage,
  type WorkConclusionPublication,
  type WorkConclusionPublished,
  type WorkConclusions,
} from "./work-conclusion/index.ts";
export { createWithActor, ENTER_TIMEOUT_MS, leadingKeyword } from "./with-actor.ts";
export { findRefusedLabels, MIGRATION, readRule, report } from "./plain-label-check.ts";
// A registry over an environment of the caller's own, for tests/db; in the
// server only this file makes one (registry-boundary.test.ts).
export { createRegistry, POOLS, type Registry } from "./registry.ts";

let appWithActor: WithActor | undefined;
let authOpenSession: OpenSession | undefined;
let authConfirmWebAuthnSession: ConfirmWebAuthnSession | undefined;
let authTotp: TotpAuth | undefined;
let authBackchannelLogout: BackchannelLogout | undefined;
let authRecordStudyStatus: RecordLoginStudyStatus | undefined;
let authInstitutionProvisioning: InstitutionProvisioning | undefined;

// Limits of the web process pool. Every wait has an end, so a stuck request
// fails instead of holding a connection or a caller for good.

/**
 * Connections of one web process. Stated instead of left to the driver
 * default: the database has a fixed number of connections, shared with the
 * worker and the migrator, and a request holds one only for its transaction.
 */
export const APP_POOL_MAX = 10;

/**
 * Longest wait for a connection, from the pool or for a new one. The driver
 * default is to wait forever, which turns an exhausted pool, or a withActor
 * nested inside another, into a request that never answers. Five seconds
 * rides out a burst and still fails well before a browser gives up.
 */
export const APP_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Longest single statement, enforced by the server. Requests run short
 * statements; one that takes this long is a lock wait or a runaway query and
 * must not keep its connection. Long work belongs to the worker.
 */
export const APP_STATEMENT_TIMEOUT_MS = 15_000;

/**
 * Longest pause between statements inside a transaction, enforced by the
 * server, which then closes the connection. It bounds how long a stalled
 * request can keep locks and a pool slot. It is longer than the connection
 * timeout, so a nested withActor fails on its own wait first, with the
 * clearer error.
 */
export const APP_IDLE_IN_TRANSACTION_TIMEOUT_MS = 10_000;

/**
 * Longest wait for the answer to one statement, enforced by the driver. The
 * two limits above are the server's, and a server that is frozen or behind a
 * dead network enforces nothing: without this the request waits until the
 * operating system gives the connection up. It is longer than the statement
 * limit, so a server that still answers cancels the statement itself, with
 * the clearer error and a connection that stays usable. When this limit does
 * end a wait, the ROLLBACK that follows waits once more and the connection
 * is dropped. A COMMIT that ends this way may still have been applied, as
 * with any connection lost during COMMIT.
 */
export const APP_QUERY_TIMEOUT_MS = 20_000;

/** The pool settings without the pool: tests apply them to a pool of their own. */
export function appPoolConfig(connectionString: string): pg.PoolConfig {
  return {
    connectionString,
    max: APP_POOL_MAX,
    connectionTimeoutMillis: APP_CONNECTION_TIMEOUT_MS,
    query_timeout: APP_QUERY_TIMEOUT_MS,
    // Startup parameters of the connection, not SET statements.
    statement_timeout: APP_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: APP_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  };
}

// Every pool of this process comes from one registry (S-1F-a, DAN-783),
// over process.env as it is at each first use. Each pool is named in its
// application_name, so an operator sees which pool holds a connection.
const registry: Registry = createRegistry(process.env, {
  settings: (connectionString, name) => ({
    ...appPoolConfig(connectionString),
    application_name: `ductura-${name}`,
  }),
});

// APP_DATABASE_URL is the login of the web process: a member of ductus_app,
// provisioned per environment (docs/BACKEND.md 3, rule 2). There is no
// default, so a process without it has no database access at all.
function connect(pool: pg.Pool): WithActor {
  // The session token is a bind parameter: no transaction runs on a database
  // that would write it to its log (log-settings.ts).
  return withLogCheck(() => assertNoParameterLogging(pool), createWithActor(pool));
}

/**
 * The single way to the database for application code (docs/BACKEND.md 4.3).
 * The pool is not exported and ESLint keeps the driver inside this directory.
 */
export const withActor: WithActor = async (token, fn) => {
  // Asked on every call, so that after closePools nothing reaches the pool.
  const pool = registry.pool("main");
  appWithActor ??= connect(pool);
  return appWithActor(token, fn);
};

/**
 * Reads the actor of a session token over the application withActor, in
 * camelCase; server/session receives it as a port (docs/server-map.md 2).
 * Nothing connects until the first call, as with withActor.
 */
export const actorReader: ActorReader = createActorReader(withActor);

/** The device label stored on a session (KONZ-UREDJAJ-TRAJNI-SRV), over the application withActor. */
export const deviceLabelReader: DeviceLabelReader = createDeviceLabelReader(withActor);

/** Opens the student's work over the application withActor (evidence/open, DAN-811). */
export const workOpener: WorkOpener = createWorkOpener(withActor);

/** The student's own access log over the application withActor, main database only (DAN-859-1). */
export const myAccessLogReader: MyAccessLogReader = createMyAccessLogReader(withActor);

// AUTH_DATABASE_URL is the login of the login callback and of the
// back-channel logout route: a member of ductus_auth and nothing else
// (docs/BACKEND.md 4.3; ductus_auth_local in the local stack). Both are rare
// and each is one statement, so they share one small pool. Without the
// variable no session can be opened or closed this way.

/** Opens a session for a verified login; only the login callback calls it. */
export const openSession: OpenSession = async (input) => {
  const pool = registry.pool("auth");
  authOpenSession ??= createOpenSession(pool);
  return authOpenSession(input);
};

/** Completes a verified assertion; the ordinary app role cannot confirm MFA. */
export const confirmWebAuthnSession: ConfirmWebAuthnSession = async (...input) => {
  const pool = registry.pool("auth");
  authConfirmWebAuthnSession ??= createConfirmWebAuthnSession(pool);
  return authConfirmWebAuthnSession(...input);
};

/** TOTP writes of IDE-2FA-SRV; the ordinary app role cannot confirm a factor. */
function totpPort(): TotpAuth {
  // Asked on every call, so that after closePools nothing reaches the pool.
  const pool = registry.pool("auth");
  authTotp ??= createTotpAuth(pool);
  return authTotp;
}
export const totpAuth: TotpAuth = {
  begin: async (...input) => totpPort().begin(...input),
  secret: async (...input) => totpPort().secret(...input),
  confirm: async (...input) => totpPort().confirm(...input),
  fail: async (...input) => totpPort().fail(...input),
  recover: async (...input) => totpPort().recover(...input),
  replaceCodes: async (...input) => totpPort().replaceCodes(...input),
};

/**
 * Records the study status of the login whose session was just opened
 * (SRV-MENTOR-PRAVO); only the login callback calls it, after openSession.
 */
export const recordLoginStudyStatus: RecordLoginStudyStatus = async (input) => {
  const pool = registry.pool("auth");
  authRecordStudyStatus ??= createRecordLoginStudyStatus(pool);
  return authRecordStudyStatus(input);
};

/**
 * Closes the sessions a verified logout token names (DAN-474); only the
 * back-channel logout route calls it.
 */
export const backchannelLogout: BackchannelLogout = async (input) => {
  const pool = registry.pool("auth");
  authBackchannelLogout ??= createBackchannelLogout(pool);
  return authBackchannelLogout(input);
};

/**
 * Provisioning of an institution instance (Ductus#2028 c.6993786629 §2) over
 * the same ductus_auth login: only the internal routes, called server to
 * server by Aplication_server, use it.
 */
function provisioningPort(): InstitutionProvisioning {
  // Asked on every call, so that after closePools nothing reaches the pool.
  const pool = registry.pool("auth");
  authInstitutionProvisioning ??= createInstitutionProvisioning(pool);
  return authInstitutionProvisioning;
}
export const institutionProvisioning: InstitutionProvisioning = {
  provision: async (input) => provisioningPort().provision(input),
  read: async (slug) => provisioningPort().read(slug),
};

/**
 * The one-time code of an operator's sign-in to Aplication_server (ARH-S7c):
 * issued over the application withActor, redeemed only over the ductus_auth
 * login, server to server. The pool is asked on every redemption, so that
 * after closePools nothing reaches it.
 */
export const operatorApsCodes: OperatorApsCodes = createOperatorApsCodes(withActor, () =>
  registry.pool("auth"),
);

/**
 * The pool of the worker process (WORKER_DATABASE_URL, a login of ductus_worker
 * and nothing else; F4-PM2-R01B, D-71, D-102): only server/worker-main.ts
 * reaches it, through the worker composition. The web process never calls it,
 * so it never opens this pool. Asked on every call, so that after closePools
 * nothing reaches the pool.
 */
export function workerDatabase(): Pick<pg.Pool, "query"> {
  return registry.pool("worker");
}

/**
 * The pool of the retention login (RETENTION_DATABASE_URL, a member of
 * ductus_retention only; PIL-PRIJAVA-PROBLEMA-SRV): only the worker
 * composition reaches it, and only when the variable is set. Asked on every
 * call, so that after closePools nothing reaches the pool.
 */
export function retentionDatabase(): RetentionPool {
  return registry.pool("retention");
}
export {
  createProblemReportRetention,
  ProblemReportRetentionError,
  PURGE_PROBLEM_REPORTS_SQL,
  type ProblemReportRetention,
  type ProblemReportRetentionCode,
  type RetentionPool,
} from "./problem-report-retention.ts";
export { createRequestKeyRetention, PURGE_REQUEST_KEYS_SQL } from "./request-key-retention.ts";

/**
 * The metric_sample port of the metrics collector over the logs database
 * (LOGS_DATABASE_URL, a login of ductus_logs_writer; DAN-834-5a). The pool
 * opens on the first write; without the variable, or after closePools, the
 * write rejects and the collector skips the round as write_failed.
 */
export const metricSampleStore = Object.freeze({
  // async, so a missing variable or a closed registry rejects, never throws.
  query: async (text: string, values: unknown[]): Promise<unknown> =>
    registry.pool("logs").query(text, values),
});

/**
 * ARH-D3: the legal database (LEGAL_DATABASE_URL), for the institution's legal
 * addendum. The pool opens on first use; without the variable, or after
 * closePools, the query rejects and the route answers 503.
 */
export const legalQuery: LegalQuery = async (text, values) =>
  registry.pool("legal").query(text, values);

/**
 * How long one read of the stored limits may take. Short: the next refresh
 * repeats a failed read, and shutdown waits for one still running.
 */
const RATE_LIMIT_READ_TIMEOUT_MS = 2_500;

/**
 * The stored request limits (ARH-S5g): settings.rate_limits() as ductus_app,
 * without a session. Without APP_DATABASE_URL, or after closePools, it rejects.
 */
export const rateLimitSettings: RateLimitSettingsReader = createRateLimitSettingsReader(
  // async, so a missing variable or a closed registry rejects, never throws.
  async (text) => {
    const read = { text, query_timeout: RATE_LIMIT_READ_TIMEOUT_MS };
    return registry.pool("main").query(read);
  },
);

/**
 * The operator's read of the logs database (DAN-843-2): public.operator_log
 * over LOGS_READER_DATABASE_URL, a login of ductus_logs_reader, never over the
 * writer's LOGS_DATABASE_URL. Without the variable, or after closePools, the
 * read rejects and the route answers 503.
 */
export const operatorLogReader: OperatorLogReader = createOperatorLogReader(
  // async, so a missing variable or a closed registry rejects, never throws.
  async (text, values) => registry.pool("logsReader").query(text, [...values]),
);

/**
 * KONZ-CITANJE-SRV: the scoped reads of the action record
 * (public.scoped_action_records) on the same reader pool, never the writer's.
 */
export const actionLogQuery: ActionLogQuery = async (text, values) =>
  registry.pool("logsReader").query(text, [...values]);

/**
 * The nightly chain check's read of the logs database (EVID-ULOGE-BAZE) over
 * LOGS_READER_DATABASE_URL, a login of ductus_logs_reader. Without the
 * variable, or after closePools, the check answers database_error.
 */
export const logsChainCheck = createLogsChainCheck(
  Object.freeze({
    // async, so a missing variable or a closed registry rejects, never throws.
    query: async (text: string, values: unknown[]): Promise<unknown> =>
      registry.pool("logsReader").query(text, values),
  }),
);

/**
 * The state of each database (main, logs, legal), checked apart and at the
 * same time, in the words of CapabilityStatus; the input of readiness (S-1M-a).
 * A database without its variable is `nije_konfigurirano` and is not dialled.
 */
export function databaseHealth(): Promise<HealthReport> {
  return registry.health();
}

/**
 * Ends the pools this process opened, on shutdown (S-1B-c, DAN-778), after
 * every request is done, all of them even when one fails. A pool never opened
 * is not opened now, and no pool opens afterwards: withActor, openSession and
 * backchannelLogout then refuse.
 */
export async function closePools(): Promise<void> {
  await registry.close();
}
export {
  createCommentDelay,
  type CommentDelay,
  type CommentKind,
  type CommentDelayRefusal,
  type CommentDelayResult,
  type CommentDraft,
  type WorkReviewState,
} from "./comment-delay/index.ts";
export {
  createCommentsPublishOnWorks,
  type CommentsPublishOnWorks,
} from "./comment-delay/index.ts";
export {
  createVoiceComments,
  type VoiceCommentAudio,
  type VoiceCommentList,
  type VoiceCommentRecord,
  type VoiceCommentRecording,
  type VoiceCommentRefusal,
  type VoiceComments,
} from "./voice-comments/index.ts";
export {
  createWorkMessages,
  type WorkMessage,
  type WorkMessageCreated,
  type WorkMessageList,
  type WorkMessageRefusal,
  type WorkMessages,
} from "./work-messages/index.ts";
export {
  createMentorshipFollow,
  SEEN_READ_LIMIT,
  type FollowRefusal,
  type MentorshipFollow,
  type MentorStudent,
  type SeenKind,
  type SeenMark,
  type SelfNoteState,
  type WorkPlace,
} from "./mentorship-follow/index.ts";
export {
  createWorkPlanStore,
  type PlanPurpose,
  type PlanTerm,
  type VersionedWorkPlan,
  type VersionedWorkPlanAnswer,
  type WorkPlan,
  type WorkPlanAnswer,
  type WorkPlanInput,
  type WorkPlanRefusal,
  type WorkPlanStore,
} from "./work-plan/index.ts";
export {
  createSelfNoteSealed,
  type SealedNote,
  type SealedRefusal,
  type SelfNoteKeyWrite,
  type SelfNoteSealed,
} from "./self-note-sealed/index.ts";
export {
  createNotifications,
  type InstitutionAnnouncementDraft,
  type InstitutionAnnouncementPosted,
  type MutedKindsAnswer,
  type NotificationState,
  type NotificationStateChange,
} from "./notifications/index.ts";
export {
  ASSISTANT_REQUEST_STATES,
  createAssistantRequests,
  sweepAndSettle,
  type AssistantFailReason,
  type AssistantMessage,
  type AssistantRefusal,
  type AssistantRejectReason,
  type AssistantRequestState,
  type AssistantRequests,
  type BeginRequestInput,
  type BegunRequest,
  type CostConfigInput,
  type WorkerQuery,
} from "./assistant/index.ts";
export * from "./assistant-tools/index.ts";
export { SWEEP_DUE_MAX, sweepDue, type SweepDue } from "./assistant/index.ts";
export {
  createPracticeFeedbackPort,
  createPracticeFeedbackSwitchPort,
  type PracticeFeedbackAvailability,
  type PracticeFeedbackPort,
  type PracticeFeedbackSwitch,
  type PracticeFeedbackSwitchPort,
} from "./assistant/index.ts";

export {
  checkExternalAttachmentBytes,
  createStatementPort,
  incompleteFields,
  isDeclarationQuestion,
  isExternalFormat,
  parseDeclarationFormFile,
  parseDeclarationMismatchExplanation,
  parseDeclarationPutBody,
  parseDeclarationQuestionAnswer,
  type FormReader,
  type StatementOperation,
  type StatementPort,
  type StatementRefusal,
} from "./statement/index.ts";
export {
  createDirectEdits,
  type DirectEditEntry,
  type DirectEditMode,
  type DirectEditRefusal,
  type DirectEdits,
  type DirectEditSet,
  type DirectEditState,
  type TeacherEditOutcome,
} from "./direct-edit/index.ts";
export {
  applySuggestionToLive,
  isSuggestionAnchorAt,
  createSuggestions,
  type SuggestionAnchorInput,
  type SuggestionOriginRange,
  type SuggestionRefusal,
  type SuggestionRow,
  type Suggestions,
  type SuggestionState,
  type SuggestionToApply,
} from "./suggestions/index.ts";
export {
  createImports,
  type ImportConfirmed,
  type ImportConfirmRejection,
  type ImportGate,
  type ImportPrepared,
  type ImportRefusal,
  type Imports,
  type PrepareImportInput,
} from "./import/index.ts";
export {
  createImportSizeContextReader,
  type ImportSizeContext,
  type ImportSizeContextReader,
} from "./import/index.ts";
export {
  createMilestoneVersions,
  type MilestoneVersions,
  type MilestoneVersionRefusal,
} from "./milestone-versions/index.ts";
export {
  createMilestoneFileFacts,
  type MilestoneFileFacts,
  type MilestoneFileFactsRefusal,
  type MilestoneFileFactsRow,
} from "./milestone-file-facts/index.ts";
export {
  createMilestoneCloudSources,
  type CloudMilestoneVersionInput,
  type KeptCloudMilestoneVersion,
  type MilestoneCloudSources,
  type MilestoneCloudSourceRefusal,
} from "./milestone-cloud-sources/index.ts";
export { createCourseAggregateReader } from "./course-aggregate/index.ts";
export {
  createReviewFlagsReader,
  type ReviewFlagFacts,
  type ReviewFlagsRead,
  type ReviewFlagsReader,
} from "./review-flags/index.ts";
export { createStudentDeadlineHistoryReader } from "./student-deadline-history.ts";
export {
  createPilotMetricsReader,
  createUsageMetricsReader,
  type PilotMetricsResult,
  type UsageMetricsResult,
} from "./pilot-metrics/index.ts";
export { createMentorWorkloadReader, type MentorWorkloadResult } from "./mentor-workload/index.ts";
export {
  createInstitutionReportReader,
  type InstitutionReportQuery,
  type InstitutionReportReader,
  type InstitutionReportResult,
  type InstitutionReportRows,
} from "./institution-reports/index.ts";
export {
  createInstitutionUsageReader,
  type InstitutionUsageReadResult,
} from "./institution-usage/index.ts";
export {
  createOperatorProblemReportInbox,
  createProblemReportInbox,
  type OperatorProblemReportInbox,
  type ProblemReportInbox,
  type ProblemReportStatus,
  type RoutedProblemReportRow,
} from "./problem-report-inbox/index.ts";
export {
  createAdminActionLog,
  ADMIN_ACTION_LOG_KINDS_SECOND,
  type AdminActionFilter,
  type AdminActionSecondFilter,
  type AdminActionLog,
  type AdminActionRow,
} from "./admin-action-log/index.ts";
export {
  createNetworkToolTrail,
  type NetworkToolActorRole,
  type NetworkToolId,
  type NetworkToolOutcome,
  type NetworkToolRunRow,
  type NetworkToolTrail,
} from "./network-tools/index.ts";
export {
  createAppAdminReader,
  type AppAdminAnswer,
  type AppAdminReader,
} from "./app-admin/index.ts";
export {
  createFeedbackSnippets,
  type FeedbackSnippet,
  type FeedbackSnippetInput,
  type FeedbackSnippets,
} from "./feedback-snippets/index.ts";
export {
  createLektaFacultyRequests,
  type LektaFacultyRequestGroup,
  type LektaFacultyRequestInput,
  type LektaFacultyRequests,
} from "./lekta-faculty-requests/index.ts";
export {
  createLektaEditorRepair,
  type LektaEditorRepair,
  type LektaEditorRepairFaculty,
  type LektaEditorRepairState,
} from "./lekta-editor-repair/index.ts";
export {
  createInfrastructurePermissions,
  type InfrastructureEventRow,
  type InfrastructureGrantRow,
  type InfrastructurePermissionAction,
  type InfrastructurePermissions,
} from "./infrastructure-permission/index.ts";
// PRAVO-IZVOZ-USTANOVA: the state of an institution's exit and the operator's reader.
export {
  createInstitutionExitStore,
  INSTITUTION_EXIT_PAGE_ROWS,
  type InstitutionExitDataRow,
  type InstitutionExitFailure,
  type InstitutionExitRow,
  type InstitutionExitSource,
  type InstitutionExitState,
  type InstitutionExitStore,
} from "./institution-exit/index.ts";
// NF-O-ALARMI-SRV: the operator's board of alarms and incidents and the notices of an institution.
export {
  createOpsAlarmBoard,
  OPS_BOARD_LIMIT,
  type OpsAlarmBoard,
  type OpsBoardRefusal,
} from "./ops-alarm-board/index.ts";
// NF-O-DNEVNIK-SRV: the log of the operator's actions across every institution.
export {
  createOperatorActionLog,
  OPERATOR_ACTION_KINDS,
  OPERATOR_ACTION_KINDS_SECOND,
  OPERATOR_ACTION_RESULTS,
  OPERATOR_ACTION_LOG_LIMIT,
  type OperatorActionRow,
  type OperatorActionLog,
  type OperatorActionLogRefusal,
} from "./operator-log/index.ts";
export {
  createLiveSessionsReader,
  LIVE_SESSION_ROLES,
  LIVE_SESSIONS_PAGE,
  type LiveSessionCount,
  type LiveSessionRole,
  type LiveSessionRow,
  type LiveSessionScope,
  type LiveSessionsCursor,
  type LiveSessionsRead,
  type LiveSessionsReader,
} from "./sessions-live/index.ts";
export {
  createOwnSessionsPort,
  createSessionDeviceNote,
  OWN_SESSION_BROWSERS,
  OWN_SESSION_PLATFORMS,
  OWN_SESSIONS_LIMIT,
  type OwnSessionActor,
  type OwnSessionActorRole,
  type OwnSessionClose,
  type OwnSessionDevice,
  type OwnSessionRow,
  type OwnSessionsCloseOthers,
  type OwnSessionsPort,
  type OwnSessionsRead,
  type SessionDeviceNote,
} from "./profile-sessions/index.ts";
export {
  APP_STATE_LOG_LIMIT,
  APP_STATE_VALUES,
  createAppStateStore,
  type AppStateLogResult,
  type AppStateLogRow,
  type AppStateRead,
  type AppStateStore,
  type AppStateSwitchResult,
} from "./stanje-app/index.ts";
export {
  classesAwaitingDecision,
  createRetentionDryRunReader,
  retentionPeriodStatus,
  withPeriodStatus,
  type RetentionClassEntry,
  type RetentionDryRunResult,
  type RetentionPeriodStatus,
} from "./retention-dry-run/index.ts";
export {
  createWorkAccessReader,
  createWorkAccessTrail,
  NOT_A_PERSON_READ,
  WORK_READ_PATHS,
  type WorkAccessPage,
  type WorkAccessReader,
  type WorkAccessTrail,
  type WorkAccessTrailFilter,
  type WorkAccessTrailResult,
} from "./access-log/index.ts";
// PRISTUP-POPIS-SRV: the access list of the institution, for server/http/access-list.
export {
  ACCESS_LIST_ROLE_ORDER,
  accessListRowOf,
  compareAccessListRows,
  createAccessListReader,
  type AccessListName,
  type AccessListPerson,
  type AccessListReader,
  type AccessListResult,
  type AccessListRow,
} from "./access-list/index.ts";
// ADM-KOR-1-SRV: a page of the users of the institution, for server/http/institution-users.
export {
  createInstitutionUsersReader,
  type InstitutionUserFoundRow,
  type InstitutionUserRow,
  type InstitutionUsersQuery,
  type InstitutionUsersReader,
  type InstitutionUsersResult,
  type InstitutionUsersSearchQuery,
  type InstitutionUsersSearchResult,
} from "./institution-users/index.ts";
// LEKTA-PRAVILA-PRI-PREDAJI: the Lekta rules by profile and release, for the HTTP adapter (http may
// not import domain).
export {
  LEKTA_CATALOG,
  LEKTA_FIRST_RELEASE,
  LEKTA_RELEASE,
  lektaRulesFrom,
  type LektaCatalog,
  type LektaPackage,
  type LektaRulesOf,
} from "../domain/index.ts";
// SRV-V15-HTTP: the pure, stateless analysis of val 15, for the HTTP adapter (http may not import domain).
export {
  ANALYSIS_IDS as ANALYSIS_DOMAIN_IDS,
  analysisSpecOf,
  DATASET_LIMITS,
  runAnalysis,
  type AnalysisRunOutcome,
} from "../domain/index.ts";
// SRV-LEKTA-REFERENCA-RUTA: the pure reference verdict, for the HTTP adapter (http may not import domain).
export { referenceQuery, verdictFromCandidates, type ReferenceToCheck } from "../domain/index.ts";
// SRV-GDOCS: the pure rules of the export to Google Docs, for the HTTP adapter (http may not import domain).
export {
  GDOCS_ENABLED,
  GDOCS_UPLOAD_URL,
  gdocsExportName,
  gdocsUploadBody,
  gdocsUploadOutcome,
  MAX_GDOCS_UPLOAD_BYTES,
  type GdocsUploadOutcome,
} from "../domain/index.ts";
// IDE-F3-SRV-PREDAJA-BLOK: the pure word-range rule, for the HTTP adapter (http may not import domain).
export { unmetWordRange, type UnmetWordRule } from "../domain/index.ts";
export { createStudioImports } from "./import/index.ts";

// DAN-1684: the worker's nightly count of submissions without a known print version.
export {
  createUnknownPrintVersionsCount,
  type UnknownPrintVersionsCount,
} from "./worker-print-versions/index.ts";
// TEH-150: the files the attachment storage has to hold, for the worker's weekly check.
export {
  createStoredFiles,
  STORED_FILES_PAGE,
  type StoredFile,
  type StoredFiles,
} from "./worker-stored-files/index.ts";
export { withStoredFilesAt } from "./stored-files-at.ts";
export {
  createSourceChecks,
  type SourceCheckOutcome,
  type SourceCheckRecord,
  type SourceChecks,
  type SourceRetraction,
} from "./source-checks/index.ts";
