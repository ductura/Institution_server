// Copy of the route inventory the server takes over: Ductus
// docs/backend/server-route-inventory.md at main d52a92c (DAN-714, 38 route.ts).
// A contract route outside this list, or a file here with neither a contract nor
// a place in PENDING, fails server/contracts/contracts.test.ts.
import type { Method } from "./schema/index.ts";

export const INVENTORY_SOURCE =
  "danielrisavi77-create/Ductus@d52a92c:docs/backend/server-route-inventory.md";

export const INVENTORY: Readonly<Record<string, readonly Method[]>> = {
  "app/api/[...path]/route.ts": ["GET", "POST", "PUT", "PATCH", "DELETE"],
  "app/api/auth/backchannel-logout/route.ts": ["POST"],
  "app/api/auth/callback/route.ts": ["GET"],
  "app/api/auth/login/route.ts": ["GET"],
  "app/api/auth/logout-all/route.ts": ["POST"],
  "app/api/auth/logout/route.ts": ["POST"],
  "app/api/comments/[action]/route.ts": ["POST"],
  "app/api/evidence/commit/route.ts": ["POST"],
  "app/api/evidence/open/route.ts": ["POST"],
  "app/api/evidence/replay/route.ts": ["POST"],
  "app/api/health/route.ts": ["GET"],
  "app/api/institution/assignments/[assignmentId]/acknowledgment/route.ts": ["POST"],
  "app/api/institution/assignments/[assignmentId]/students/[studentId]/work-language/route.ts": [
    "POST",
  ],
  "app/api/institution/assignments/[assignmentId]/versions/route.ts": ["POST"],
  "app/api/institution/assignments/[assignmentId]/work-language/route.ts": ["POST"],
  "app/api/institution/assignments/[assignmentId]/works/[documentId]/work-language/route.ts": [
    "GET",
    "POST",
  ],
  "app/api/institution/courses/[courseId]/assignments/route.ts": ["POST"],
  "app/api/institution/courses/[courseId]/enrollment-code/revocation/route.ts": ["POST"],
  "app/api/institution/courses/[courseId]/enrollment-code/route.ts": ["POST"],
  "app/api/institution/courses/[courseId]/students/[studentId]/removal/route.ts": ["POST"],
  "app/api/institution/courses/[courseId]/students/[studentId]/return-permission/route.ts": [
    "POST",
  ],
  "app/api/institution/courses/route.ts": ["POST"],
  "app/api/institution/enrollments/route.ts": ["POST"],
  "app/api/institution/teachers/[teacherId]/role-confirmation/route.ts": ["POST"],
  "app/api/institution/teachers/[teacherId]/role-revocation/route.ts": ["POST"],
  "app/api/live/[documentId]/route.ts": ["GET", "PUT"],
  "app/api/process-summary/route.ts": ["POST"],
  "app/api/profile/interface-locale/route.ts": ["GET", "POST"],
  "app/api/ready/route.ts": ["GET"],
  "app/api/revision-requests/[action]/route.ts": ["POST"],
  "app/api/status/route.ts": ["GET"],
  "app/api/submission/route.ts": ["POST"],
  "app/api/support/problem-report/route.ts": ["POST"],
  "app/api/teacher/assignments/[assignmentId]/submissions/route.ts": ["GET"],
  "app/api/teacher/courses/route.ts": ["GET"],
  "app/api/teacher/fast-path/route.ts": ["POST"],
  "app/api/teacher/mentorships/[mentorshipId]/route.ts": ["GET"],
  "app/api/teacher/mentorships/route.ts": ["GET"],
};

/**
 * Routes born on the server (DAN-803, Ductus#1836 c.6905207008 t. 0.2): Ductus
 * serves the data from a file that is not a route.ts, so the route has no row
 * in INVENTORY, which stays a copy of the 38 files. The key is the route.ts it
 * would be (pathOf gives its path), `source` the Ductus file of its shape.
 */
const WEBAUTHN_SOURCE = "danielrisavi77-create/Ductus@b36c82b:docs/DECISIONS.md#D-297";

const STUDENT_SUBMISSION_SOURCE = "danielrisavi77-create/Ductus#2028:issuecomment-7009405737";

export const SERVER_SOURCES: Readonly<
  Record<string, { readonly methods: readonly Method[]; readonly source: string }>
> = {
  // SRV-MENTOR-1 (NF-6, MK-7, MK-3, MK-10, MK-5): opening, slot details and moves, agreed tasks.
  "app/api/mentorships/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/student/mentorships/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/notifications/messages-and-slots/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7196660869",
  },
  // SRV-DS-OBAVIJESTI (Ductus#2063): a questionnaire of the course opened; Ductus has no such route.
  "app/api/notifications/questionnaires/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7282722667",
  },
  // NF-N-OBAV-SRV (Ductus#2064): teachers told of submissions, revisions and mentorship requests.
  "app/api/notifications/work-events/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584920471",
  },
  "app/api/notifications/muted-kinds/all/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584920471",
  },
  "app/api/notifications/mentorship-opened/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-slot-details/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-slot-requests/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-slots/[slotId]/close/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-tasks/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-records/[recordId]/tasks/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/works/[documentId]/consultation-tasks/[taskId]/mark/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116183714",
  },
  "app/api/problem-reports/route.ts": {
    methods: ["POST", "GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064518328",
  },
  "app/api/teacher/assignments/[assignmentId]/grade/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064534090",
  },
  "app/api/courses/[id]/team/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063989130",
  },
  // SRV-V19-GRUPA-UGOVOR (Ductus#2055, val 19): work teams on an assignment; Ductus has no such route.
  "app/api/institution/assignments/[assignmentId]/team-setting/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  "app/api/student/assignments/[assignmentId]/team/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  "app/api/student/assignments/[assignmentId]/team/contribution/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  "app/api/teacher/assignments/[assignmentId]/teams/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  "app/api/teacher/assignments/[assignmentId]/teams-v2/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7952305638 (ARH-S9b)",
  },
  "app/api/teacher/assignments/[assignmentId]/teams/[teamId]/members/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  "app/api/teacher/assignments/[assignmentId]/teams/[teamId]/contribution/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147669559",
  },
  // NF-S-TIM-DOK-SRV-2: the record of a team's shared document.
  "app/api/student/assignments/[assignmentId]/team/document/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7660234914",
  },
  // IP-6: the changes of a team's shared document since a revision.
  "app/api/evidence/team-changes/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8047052966",
  },
  // IP-13: the replay of a work with the person who sent each segment.
  "app/api/evidence/replay-authors/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2109",
  },
  "app/api/teacher/assignments/[assignmentId]/teams/[teamId]/document/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7660234914",
  },
  "app/api/courses/[id]/team/view/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7076689558",
  },
  // DEMO-POP-4-SRV (Ductus#2058): candidates for the assistant roster; Ductus has no such route.
  "app/api/courses/[id]/team/candidates/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7179269005",
  },
  "app/api/courses/[id]/groups/[groupId]/members/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063989130",
  },
  "app/api/mentorships/[id]/notes/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064009405",
  },
  "app/api/mentorships/[id]/key-dates/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064828009",
  },
  // ARH-S9a: the mentor reads the current version of the mentorship's assignment.
  "app/api/mentorship-assignments/[assignmentId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7949094351",
  },
  // SRV-1412 (Plan M2.1 to M2.3): the student starts the own work and reads the own works.
  "app/api/assignments/[assignmentId]/start/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066995409",
  },
  "app/api/student/works/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066995409",
  },
  // SRV-1414 (Plan M2, D-204): the student's side of mentorship.
  "app/api/student/mentorship-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066242474",
  },
  "app/api/student/mentor-candidates/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066242474",
  },
  // SRV-1407 (Plan M2, D-204): the moves of one mentorship request.
  "app/api/mentorship-requests/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063357354",
  },
  "app/api/mentorship-requests/[requestId]/approve/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063357354",
  },
  "app/api/mentorship-requests/[requestId]/decline/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063357354",
  },
  "app/api/mentorship-requests/[requestId]/withdraw/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063357354",
  },
  "app/api/works/[id]/sources/[sourceId]/notes/route.ts": {
    methods: ["GET", "POST", "PATCH", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063426191",
  },
  // SRV-PDF-CITAC (graditelj c.7627669847, nalog c.7627894403): the student's
  // annotations on the PDF of a source; no Ductus route.
  "app/api/works/[id]/sources/[sourceId]/annotations/route.ts": {
    methods: ["GET", "POST", "PATCH", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  "app/api/notifications/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063562265",
  },
  // SRV-1607 (Ductus#2052): notifications of work returned for revision, a list of its own.
  "app/api/notifications/returned-for-revision/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7082147227",
  },
  "app/api/notifications/[id]/read/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063562265",
  },
  // SRV-OBAV-ARHIVA (Ductus#2063): archive, snooze and muted kinds per account; Ductus has no such route.
  "app/api/notifications/[id]/archive/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393847587",
  },
  "app/api/notifications/[id]/restore/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393847587",
  },
  "app/api/notifications/[id]/snooze/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393847587",
  },
  "app/api/notifications/muted-kinds/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393847587",
  },
  // ED-POB-106: the exports whose literature also lists uncited sources; Ductus has no such routes.
  "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/with-uncited/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-51-SRV: the DOCX with the list of abbreviations; Ductus has no such route.
  "app/api/works/[documentId]/export/with-abbreviations/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-53-SRV: the DOCX of one chapter; Ductus has no such route.
  "app/api/works/[documentId]/export/chapter/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-129-SRV: the DOCX or ODT with the lists of captions; Ductus has no such route.
  "app/api/works/[documentId]/export/with-all-lists/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/works/[documentId]/export/with-lists/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/works/[documentId]/export/with-uncited/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-115: the exports with the student's choices; Ductus has no such routes.
  "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/choice/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-161: the PDF for printing; Ductus has no such route.
  "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/print/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/works/[documentId]/export/choice/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-POB-58: the export with the comments; Ductus has no such route.
  "app/api/works/[documentId]/export/comments/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063084126",
  },
  "app/api/student/assistant/requests/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7056107180",
  },
  "app/api/student/assistant/conversations/[conversationId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7056107180",
  },
  "app/api/works/[documentId]/consultation-slots/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7044073682",
  },
  "app/api/works/[documentId]/consultation-slots/[slotId]/route.ts": {
    methods: ["PATCH"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7044073682",
  },
  "app/api/works/[documentId]/interview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/questions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/questions/[questionId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // OC-55: closing one question of the interview; Ductus has no such route.
  "app/api/works/[documentId]/interview/questions/[questionId]/close/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // OC-54: linking one question of the interview to a rubric criterion; Ductus has no such route.
  "app/api/works/[documentId]/interview/questions/[questionId]/criterion/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // PROC-RAZGOVOR-SRV (Ductus#2064 c.7529236184; Daniel 8. 12. 2026.): suggested questions for the conversation; Ductus has no such route.
  "app/api/works/[documentId]/interview/question-suggestions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529236184",
  },
  "app/api/works/[documentId]/interview/invite/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/appointment/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/held/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/explanations/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/interview/notes/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7088640732",
  },
  "app/api/works/[documentId]/interview/pdf/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/process-summary/details/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7041269693",
  },
  "app/api/student/assignments/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@078c780:src/components/student/my-assignments-read.ts",
  },
  // DAN-806 (c.6906291102): Ductus has no settings route; the shape is D-298.
  "app/api/settings/catalogue/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@078c780:docs/DECISIONS.md#D-298",
  },
  // DAN-846: Ductus has no client context route; the shape is D-300.
  "app/api/client-context/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus@333e163:docs/DECISIONS.md#D-300",
  },
  // DAN-1568: Ductus has no client error route; the shape is the ticket's.
  "app/api/client-error/route.ts": {
    methods: ["POST"],
    source: "linear:DAN-1568",
  },
  // SIG-OTPORNOST-SRV: Ductus has no CSP report route; the paths are the ones
  // the web's policy names (DUCTURA_CSP_REPORT_PATH).
  "app/api/csp-reports/route.ts": {
    methods: ["POST"],
    source: "SIG-OTPORNOST-SRV",
  },
  "app/api/csp-report-uri/route.ts": {
    methods: ["POST"],
    source: "SIG-OTPORNOST-SRV",
  },
  // DAN-840: Ductus has no WebAuthn route; the network engineer signs in with
  // AAI@EduHr and FIDO2 (D-297), the second factor of an AAI@EduHr session.
  "app/api/auth/webauthn/challenge/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/webauthn/registration/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/webauthn/assertion/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  // IDE-2FA-SRV: TOTP, the second factor of teachers and administrators of an
  // AAI@EduHr session (D-297); Ductus has no such route.
  "app/api/auth/second-factor/route.ts": { methods: ["GET"], source: WEBAUTHN_SOURCE },
  // IDE-2FA-SRV-NASTAVNIK: the institution setting that asks teachers for two-step sign-in.
  "app/api/institution/teacher-two-step/route.ts": {
    methods: ["GET", "PUT"],
    source: WEBAUTHN_SOURCE,
  },
  "app/api/auth/totp/enrolment/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/totp/enrolment/confirm/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/totp/verify/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/totp/recovery/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  "app/api/auth/totp/recovery-codes/route.ts": { methods: ["POST"], source: WEBAUTHN_SOURCE },
  // DAN-903-1: Ductus reads it in its teacher page, not in a route.
  "app/api/teacher/assignment-submissions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus@4eaa776:src/server/evidence/assignment-submissions.ts",
  },
  "app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063450904",
  },
  // DAN-903-2: Ductus reads it in its teacher pages, not in a route.
  "app/api/teacher/access/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@4eaa776:src/components/teacher/teacher-access.ts",
  },
  // DAN-904: Ductus reads it in its page app/rad/[assignmentId]/dnevnik-pristupa;
  // the route names the work by documentId, as the port server/database/my-access-log.ts.
  "app/api/student/works/[documentId]/access-log/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@4eaa776:src/server/privacy/my-access-log-pages.ts",
  },
  // DAN-989-1: Ductus has no work state per assignment; the set of
  // assignments is that of my-assignments-read.ts.
  "app/api/student/assignment-work/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@9c45857:src/components/student/my-assignments-read.ts",
  },
  "app/api/student/assignment-progress/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7411124023",
  },
  // NF-S-ARHIVA-SRV: Ductus has no archive of own works; the set is that of
  // institution.student_archive() (20261223210000).
  "app/api/student/archive/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641822794",
  },
  "app/api/student/my-assignments/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7288216741",
  },
  // INT-31 (Ductus#2055): Ductus has no mentored-work list; the set is that
  // of app.lock_student_assignment's mentorship branch.
  "app/api/student/mentored-assignments/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7140530208",
  },
  // SRV-NF1-PREDANO (Ductus#2055 c.7145546227, NF-1 P-6): when each own submission was
  // confirmed, for the same set of assignments; Ductus has no such route.
  "app/api/student/assignment-submissions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7145546227",
  },
  // SRV-KOD-POTVRDE (Ductus#2059 c.7214951129, S-08): the confirmation code of the own
  // submission; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/submission/confirmation-code/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7214951129",
  },
  // R-203: the receipt of a submission whose record was not confirmed; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/submission/unconfirmed-receipt/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/submission-receipt-v4.md",
  },
  // Dizajn 27. 11., 1.1 (Ductus#2059 c.7217617528): the confirmation code of a student's
  // submission for its reader; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission/confirmation-code/route.ts":
    {
      methods: ["GET"],
      source: "danielrisavi77-create/Ductus#2059:issuecomment-7217617528",
    },
  // DAN-931: Ductus has no download route; the place is D-306 t. 1.
  "app/api/downloads/manifest/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus@9c45857:docs/DECISIONS.md#D-306",
  },
  "app/api/student/assignments/[assignmentId]/submission/pdf/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7041269693",
  },
  "app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/pdf/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7041269693",
  },
  // Ductus#2028 c.6993786629 §3.3: Ductus reads the account in its pages; the
  // front of the institution asks for it after the AAI@EduHr login.
  "app/api/me/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-6993786629",
  },
  // SRV-ME-PINS: the signed-in person's pinned places, the account's own; Ductus has no such route.
  "app/api/me/pins/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063",
  },
  // SRV-SLIKA: the signed-in person's own profile photo, the account's own; Ductus has no such route.
  "app/api/me/profile-photo/route.ts": {
    methods: ["GET", "PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592503811",
  },
  "app/api/me/profile-photo/[hash]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592503811",
  },
  // SRV-STANJE: the presence of the signed-in person; Ductus has no such route.
  "app/api/profile/presence/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2064",
  },
  "app/api/profile/appearance/route.ts": {
    methods: ["GET", "PUT"],
    source: "Ductura: versioned personal appearance backup",
  },
  // POST-SRV-ODSUTNOST: the away period of the signed-in person; Ductus has no such route.
  "app/api/profile/away/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2074 (POST-SRV-ODSUTNOST, Daniel 12 Dec 2026)",
  },
  // SRV-1403 (M1.3, DAN-304): the caller's own staff affiliation; Ductus has no such route.
  "app/api/me/staff-affiliation/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7062876936",
  },
  // SRV-DS-ISVU-SINK: the caller's own last ISVU sync and whether ISVU did not recognise them; Ductus has no such route.
  "app/api/me/isvu-sync/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7282722667",
  },
  // SRV-02 (Ductus#2028 c.7008147932, A-2): the outcomes of enrolment told apart;
  // GET is SRV-STUDENT-KOLEGIJI (Ductus#2063 c.7381206205), the own enrolments.
  "app/api/student/enrollments/route.ts": {
    methods: ["POST", "GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7008147932",
  },
  // SRV-02 (Ductus#2028 c.7008147932, PO-7): Ductus has no record of reading a notice.
  "app/api/student/assignments/[assignmentId]/notice-read/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7008147932",
  },
  "app/api/student/assignments/[assignmentId]/submission/route.ts": {
    methods: ["GET"],
    source: STUDENT_SUBMISSION_SOURCE,
  },
  "app/api/student/assignments/[assignmentId]/requirements/route.ts": {
    methods: ["GET"],
    source: STUDENT_SUBMISSION_SOURCE,
  },
  "app/api/student/assignments/[assignmentId]/submission-notes/route.ts": {
    methods: ["GET"],
    source: STUDENT_SUBMISSION_SOURCE,
  },
  "app/api/student/submission-notes/route.ts": {
    methods: ["POST"],
    source: STUDENT_SUBMISSION_SOURCE,
  },
  // R-146: a source left out, reported after the submission.
  "app/api/student/source-self-reports/route.ts": {
    methods: ["POST"],
    source: "ductura/.github plan R-146 (3-R08, 3-R28)",
  },
  // ED-POB-26-SRV (document-schema-v5.md 2.12): the same list with the records of v5; Ductus has no such routes.
  "app/api/student/assignments/[assignmentId]/source-records/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/student/assignments/[assignmentId]/source-records/[sourceId]/route.ts": {
    methods: ["PUT"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/student/assignments/[assignmentId]/bibliography-records/route.ts": {
    methods: ["POST"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/teacher/works/[documentId]/source-guidance-records/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // ED-FAK-04-SRV, ED-FAK-05-SRV (document-schema-v5.md 2.12.1): the list with every type of v5; Ductus has no such routes.
  "app/api/student/assignments/[assignmentId]/source-entries/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/student/assignments/[assignmentId]/source-entries/[sourceId]/route.ts": {
    methods: ["PUT"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/student/assignments/[assignmentId]/bibliography-entries/route.ts": {
    methods: ["POST"],
    source: "docs/contracts/document-schema-v5.md",
  },
  "app/api/teacher/works/[documentId]/source-guidance-entries/route.ts": {
    methods: ["GET"],
    source: "docs/contracts/document-schema-v5.md",
  },
  // SRV-7C (Ductus#2028, wave 7): the work's source list; Ductus has no such routes.
  "app/api/student/assignments/[assignmentId]/sources/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7037456743",
  },
  "app/api/student/assignments/[assignmentId]/bibliography/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627839409",
  },
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/check/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598044548",
  },
  // SRV-LEKTA-REFERENCA-RUTA: a source without DOI or ISBN, searched by title, names and year.
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/existence/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627244190",
  },
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7037456743",
  },
  // SRV-1102 (Ductus#2051, Val 11, E§3.4 proofs, B-8): excerpts attached to a source; Ductus has no such routes.
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7047672399",
  },
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/[proofId]/image/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7047672399",
  },
  // SRV-ED-IZVOR-POTVRDA-UKLONI (ED-CIJELI, C-40): removing one proof of a source; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/[proofId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7379938328",
  },
  // SRV-1101 (Val 11, C-12): the text checks and Lekta profile of the institution; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/text-check-config/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7043116568",
  },
  // SRV-2003 (Ductus#2028 c.7024185874): the teacher's read of one work by its document id; Ductus has no such route.
  "app/api/teacher/works/[documentId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7024185874",
  },
  // ARH-E5: the name of the citation style that holds for a work; Ductus has no such route.
  "app/api/teacher/works/[documentId]/citation-style/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7951461045",
  },
  // ARH-E5 (D-332): the same name, for a submitted work as it was at the submission; Ductus has no such route.
  "app/api/teacher/works/[documentId]/citation-style/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7964256927",
  },
  // ARH-E5 (D-332): the same name for every submission of the work; Ductus has no such route.
  "app/api/teacher/works/[documentId]/submissions/citation-styles/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7964256927",
  },
  // F4-NAS-R20-SRV (Ductus#2059 c.7213112541, owner decision 27. 11. 2026): the course teacher's read of the submitted revision of a work; work.version.get stays owner_or_mentor.
  "app/api/teacher/works/[documentId]/submitted-versions/[revision]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7213112541",
  },
  // R-94: whether a file is the submitted work, by its SHA-256; Ductus has no such route.
  "app/api/works/[documentId]/submitted-files/[fileHash]/route.ts": {
    methods: ["GET"],
    source: "ductura/.github:docs/plan/reprodukcija-i-editor/RED.jsonl#R-94",
  },
  // SRV-1605 (Ductus#2052 c.7081590679, WEB-2133): the guidance of a teacher on sources (recommendations, required literature, proof requests, the literature mark, the proofs); Ductus has no such route.
  "app/api/teacher/works/[documentId]/source-guidance/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/works/[documentId]/source-recommendations/[sourceId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/works/[documentId]/sources/[sourceId]/proof-request/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/works/[documentId]/literature-seen/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/works/[documentId]/sources/[sourceId]/proofs/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/works/[documentId]/sources/[sourceId]/proofs/[proofId]/image/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/courses/[courseId]/required-literature/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/teacher/courses/[courseId]/required-literature/[sourceId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/student/courses/[courseId]/required-literature/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  "app/api/student/assignments/[assignmentId]/source-proof-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081590679",
  },
  // SRV-1230 (Ductus#2052 c.7079306579, P-1, rule 13): the match of a segment with the answers of the assistant; Ductus has no such route.
  "app/api/works/[documentId]/assistant-match/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // SRV-1809 (Ductus#2059 c.7208831876, evidence-segment-v4 step 3): the record of a transfer from an answer of the assistant; Ductus has no such route.
  "app/api/works/[documentId]/ai-transfers/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7208831876",
  },
  // PIL-P1-PODUDARANJE-OBJASNJENJE-SRV (Ductus#2052 c.7092390512, P-1, rule 13): the student's explanation of a finding; Ductus has no such route.
  // PROC-DODATAK-SRV (Ustav v1.13 C-14, C-45): the add-in for Word and LibreOffice; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/addin-link/route.ts": {
    methods: ["GET", "POST", "DELETE"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529435869",
  },
  "app/api/student/assignments/[assignmentId]/addin-records/[recordId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529435869",
  },
  "app/api/addin/pair/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529435869",
  },
  "app/api/addin/records/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529435869",
  },
  // SRV-V19-DNEVNIK-UGOVOR (Ductus#2055 c.7146962118, val 19): the practice journal beside a mentorship; Ductus has no such route.
  "app/api/practice/placements/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146962118",
  },
  "app/api/practice/placements/[placementId]/entries/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146962118",
  },
  "app/api/practice/placements/[placementId]/signoffs/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146962118",
  },
  // SRV-V18-KODIRANJE-SIFRARNIK (Ductus#2058 c.7173077456, val 18): the codebook of a student's own qualitative coding; Ductus has no such route.
  "app/api/student/qual/codes/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173077456",
  },
  "app/api/student/qual/codes/[id]/route.ts": {
    methods: ["PATCH", "DELETE"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173077456",
  },
  // SRV-V19-RECENZIJA-UGOVOR (Ductus#2055 c.7149250861, val 19): anonymous peer review among students; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/peer-review/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/allocations/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/overview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/withdrawal/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/tasks/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/student/peer-review/tasks/[taskId]/work/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/student/peer-review/tasks/[taskId]/review/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/received/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149250861",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/moderation/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/reviews/[reviewId]/response/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/calibration-samples/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/teacher/assignments/[assignmentId]/peer-review/calibration/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/calibration/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/calibration/[sampleId]/rating/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/peer-review.ts",
  },
  "app/api/student/assignments/[assignmentId]/peer-review/reviews/[reviewId]/usefulness/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/peer-review.ts",
  },
  // SRV-V15-UGOVOR (Ductus#2055 c.7163756092, val 15): a small calculation in the request, no stored dataset; Ductus has no such route.
  "app/api/analysis/catalogue/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7163756092",
  },
  "app/api/analysis/runs/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7163756092",
  },
  // SRV-MENTOR-2 (NF-6, MK-12 and MK-14): thesis forms, mentor consent, stage after submission.
  "app/api/institution/thesis-forms/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  "app/api/institution/thesis-settings/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  "app/api/works/[documentId]/thesis-forms/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  "app/api/works/[documentId]/thesis-forms/[code]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  "app/api/works/[documentId]/submission-acceptance/route.ts": {
    methods: ["GET", "PUT"],
    source: "Ductura: final decision on a specific submission",
  },
  "app/api/works/[documentId]/mentor-consent/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  "app/api/works/[documentId]/thesis-stage/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116184562",
  },
  // SRV-V16-TEMA-PRIJEDLOG (val16-razlika): the topic of a thesis, proposed by the student and decided by the mentor.
  "app/api/works/[documentId]/thesis-topic/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173074345",
  },
  "app/api/works/[documentId]/thesis-topic/decision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173074345",
  },
  // ED-NOV-02-SRV: what a student adds to a thesis for the repository.
  "app/api/works/[documentId]/repository-details/route.ts": {
    methods: ["GET", "PUT"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // SRV-V16-POVJERENSTVO-ZAPIS (val16-razlika): the committee of a thesis as a list kept with the work.
  "app/api/works/[documentId]/thesis-committee/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173852373",
  },
  // NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository, read only.
  "app/api/works/[documentId]/repository-package/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7605992785",
  },
  // ED-NOV-02-SRV: the second version of that package, with the record of the student, read only.
  "app/api/works/[documentId]/repository-package/v2/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // SRV-V16-POPIS-FAKULTET (val16-razlika): the theses of the faculty for the registrar's office, read only.
  "app/api/institution/thesis-overview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7177488643",
  },
  // NF-A-IZVJESCE-DEKANAT-SRV: counts per group for the dean's office, JSON and CSV, read only.
  "app/api/institution/thesis-overview/report/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7605997169",
  },
  "app/api/institution/thesis-overview/report/csv/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7605997169",
  },
  // SRV-IZVJESCA-USTANOVE-DODATAK (Studio II, owner 13. 12.): the report by week and study programme, JSON and CSV, and the export of its totals.
  "app/api/institution/thesis-overview/report/filtered/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7822961715",
  },
  "app/api/institution/thesis-overview/report/filtered/csv/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7822961715",
  },
  "app/api/institution/thesis-overview/report/totals/csv/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7822961715",
  },
  "app/api/works/[documentId]/assistant-match/explanation/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7092390512",
  },
  // SRV-1111 (Ductus#2052 c.7079306579, P-1 rule 12): the thresholds of a faculty per kind of origin and the comparison of a work; Ductus has no such route.
  "app/api/institution/origin-thresholds/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // AI-RAZINE-FAKULTET-RUTE-SRV (Daniel 18 Dec 2026): the faculty's own AI levels.
  "app/api/institution/ai-levels/route.ts": {
    methods: ["GET", "POST"],
    source: "AI-RAZINE-FAKULTET-RUTE-SRV",
  },
  "app/api/institution/ai-levels/[key]/route.ts": {
    methods: ["PUT"],
    source: "AI-RAZINE-FAKULTET-RUTE-SRV",
  },
  "app/api/institution/ai-levels/[key]/retire/route.ts": {
    methods: ["POST"],
    source: "AI-RAZINE-FAKULTET-RUTE-SRV",
  },
  "app/api/institution/origin-thresholds/[origin]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/origin-thresholds/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // NF-ORIG-SEDMA-VRSTA (Ductus#2071 c.7664131524, after F4): the second version of the thresholds with the seventh kind unknown_input; Ductus has no such route.
  "app/api/institution/origin-thresholds-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  "app/api/institution/origin-thresholds-v2/[origin]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  "app/api/works/[documentId]/origin-thresholds/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  // PIL-P1-RITAM-SRV (Ductus#2052 c.7086920979, P-1 rule 4): the rhythm of typing and the teacher's switch; Ductus has no such route.
  "app/api/works/[documentId]/input-rhythm/route.ts": {
    methods: ["GET", "POST", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7086920979",
  },
  "app/api/works/[documentId]/input-rhythm/setting/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7086920979",
  },
  "app/api/teacher/assignments/[assignmentId]/input-rhythm/route.ts": {
    methods: ["GET", "PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7086920979",
  },
  // A1-AUTOTIPKAC-ZASTAVICA (owner's decision C14, 30. 11. 2026.): the autotyper flag of a work; Ductus has no such route.
  "app/api/works/[documentId]/autotyper-flag/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7287000652",
  },
  // IDE-F3-SRV-ZASTAVICE-PRAGOVI (Daniel 17. 12. 2026.): review flags against the institution's thresholds.
  "app/api/works/[documentId]/review-flags/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7817683731",
  },
  // RAZ-4-ULOGE-UGOVOR-SRV: the role of each sentence of a submitted work; Ductus has no such route.
  "app/api/works/[documentId]/sentence-roles/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7926643672",
  },
  // SRV-ASIST-PREKIDAC (Ductus#2055 c.7162920212): the assistant switch per course and
  // the availability of the assistant for a student of an assignment.
  "app/api/teacher/courses/[courseId]/assistant/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7162920212",
  },
  "app/api/student/assignments/[assignmentId]/assistant/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7162920212",
  },
  // SRV-ASIST-BROJAC (Ductus#2055 c.7162920212 T2): the daily request count of a student.
  "app/api/student/assignments/[assignmentId]/assistant/requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7162920212",
  },
  // FUN-ASISTENT-POVRATNA-SRV (Ductus#2063): feedback of the assistant on a practice assignment; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/practice-feedback/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261696907",
  },
  // FUN-ASISTENT-POVRATNA-SRV2 (Ductus#2063): the teacher's switch of that feedback; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/practice-feedback/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7291278147",
  },
  // FUN-ROKOVI-LJUSKA-SRV (Ductus#2063): the caller's nearest deadlines for the shell; Ductus has no such route.
  "app/api/me/upcoming-deadlines/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7262447496",
  },
  // POST-SRV-MOJE-SESIJE (Ductus#2071): the own sessions of the signed-in person; Ductus has no such route.
  "app/api/profile/sessions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7659196208",
  },
  "app/api/profile/sessions/[sessionId]/close/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7659196208",
  },
  "app/api/profile/sessions/close-others/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7659196208",
  },
  // STU-KALENDAR-VEZA (Ductus#2071): the permanent calendar link of a student; Ductus has no such route.
  "app/api/student/calendar-feed/route.ts": {
    methods: ["GET", "POST", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630015676",
  },
  // STE-KAL-1-SRV: the same link for chosen courses only; Ductus has no such route.
  "app/api/student/calendar-feed/courses/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8084580025",
  },
  // STU-KALENDAR-VEZA (Ductus#2071): the public ICS feed behind that link; Ductus has no such route.
  "app/api/public/calendar/[token]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630015676",
  },
  // NF-N-KAL-SRV (Ductus#2064): the deadline calendar of a teacher and mentor; Ductus has no such route.
  "app/api/teacher/deadline-calendar/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584923330",
  },
  // NTE-PLO-1-SRV (Ductus#2077): what waits for a teacher ("Što danas"); Ductus has no such route.
  "app/api/teacher/pending-summary/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7927634492",
  },
  // ARH-S8c: the same list, with the works whose names are withheld.
  "app/api/teacher/pending-summary-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  // EVID-KLIJENT-PROVJERA-SRV (Ductus#2063 c.7426274361): inclusion and consistency proofs of the
  // evidence log (RFC 9162) and the public signing keys; Ductus has no such routes.
  "app/api/evidence/log/inclusion/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7426274361",
  },
  "app/api/evidence/log/consistency/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7426274361",
  },
  "app/api/evidence/log/keys/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7426274361",
  },
  // SRV-V18-KODIRANJE-GRADIVO (Ductus#2055, val 18): the student's material for qualitative coding.
  "app/api/student/qual/materials/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173076650",
  },
  "app/api/student/qual/materials/[id]/route.ts": {
    methods: ["GET", "DELETE"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173076650",
  },
  // SRV-V18-KODIRANJE-OZNAKE (Ductus#2058, val 18): the passages a student marks in their own material and the export of the coding.
  "app/api/student/qual/materials/[id]/segments/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173853108",
  },
  "app/api/student/qual/segments/[id]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173853108",
  },
  "app/api/student/qual/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173853108",
  },
  // SRV-ASIST-LIMIT-ADMIN (Ductus#2055 T2, approved 25. 11.): the administrator's request limit.
  "app/api/institution/assistant/request-limit/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7162920212",
  },
  // SRV-V18-UPITNIK-ISPUNJAVANJE (Ductus#2058; val 18, V18-1): a student answers an open questionnaire once; a teacher enters a sheet by hand.
  "app/api/student/questionnaires/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075839",
  },
  "app/api/student/questionnaires/[id]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075839",
  },
  "app/api/student/questionnaires/[id]/responses/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075839",
  },
  "app/api/teacher/questionnaires/[id]/responses/manual/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075839",
  },
  // NF-N-IZVOZ-SRV (Ductus#2064 c.7585083409, NAS-R20): the teacher's export of the submission state.
  "app/api/teacher/assignments/[assignmentId]/status-export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7585083409",
  },
  "app/api/teacher/courses/[courseId]/status-export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7585083409",
  },
  // SRV-V18-UPITNIK-IZVOZ (Ductus#2058; val 18, V18-4): the author reads the answers as questionnaire-export-v1.
  "app/api/teacher/questionnaires/[id]/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173573927",
  },
  // STE-UPI-1-SRV: a teacher publishes the results of a questionnaire, its students read the totals; Ductus has no such route.
  "app/api/teacher/questionnaires/[id]/results/route.ts": {
    methods: ["GET", "POST", "DELETE"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8084580025",
  },
  "app/api/student/questionnaire-results/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8084580025",
  },
  "app/api/student/questionnaires/[id]/results/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8084580025",
  },
  // R-122: a teacher narrows which kinds of origin the works of the course are compared for; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/origin-threshold-kinds/route.ts": {
    methods: ["GET", "PUT"],
    source: "R-122",
  },
  // PIL-P1-RITAM-PREDMET-SRV (Ductus#2052 c.7091841764): the switch of the rhythm per course; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/input-rhythm/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7091841764",
  },
  // EF-217: which analytics of a course are shown.
  "app/api/teacher/courses/[courseId]/analytics/route.ts": {
    methods: ["GET", "PUT"],
    source: "ductura/.github plan EF-217",
  },
  "app/api/student/assignments/[assignmentId]/analytics/route.ts": {
    methods: ["GET"],
    source: "ductura/.github plan EF-217",
  },
  // PIL-K-IZJAVA-SRV (Ductus#2052 c.7090494988, owner decision of 23. 11. 2026): the teacher's
  // required declaration and the second major of the submission (409 declaration_required).
  "app/api/teacher/assignments/[assignmentId]/declaration-required/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7090494988",
  },
  // F4-PM2-R08-SRV (M2.9, D-50): the student reads and sets the accommodation
  // mark of their own work; the holder of the work reads it.
  "app/api/student/assignments/[assignmentId]/accommodation/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7205801182",
  },
  // NF-PRAVEDNOST (Ductus#2064): the student sets the kinds of the accommodation of their own work.
  "app/api/student/assignments/[assignmentId]/accommodation/kinds/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598047430",
  },
  // SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063 c.7391293641): the extra editor tools of an
  // assignment's profile, set by its teacher and read by its student; Ductus has no such routes.
  "app/api/teacher/assignments/[assignmentId]/profile-tools/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7391293641",
  },
  "app/api/student/assignments/[assignmentId]/profile-tools/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7391293641",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/accommodation/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7205801182",
  },
  // SRV-NF4-KASNA-POLJE (Ductus#2055, orchestrator decision A): the teacher sets whether a
  // submission after the deadline is allowed, a student of the course reads it.
  "app/api/institution/assignments/[assignmentId]/late-submission/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2055",
  },
  "app/api/student/assignments/[assignmentId]/late-submission/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055",
  },
  // F4-PM2-R01 (Ductus#2059): the student reads the worker's verdict of the own submission.
  "app/api/student/assignments/[assignmentId]/submission-reconstruction/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2059",
  },
  // F4-NAS-R01-SRV (Ductus#2055): the teacher of the assignment reads the value in force.
  "app/api/teacher/assignments/[assignmentId]/late-submission/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055",
  },
  // ED-NOV-05-SRV: the places where a work repeats the student's own earlier work, for the student alone.
  "app/api/student/works/[documentId]/own-reuse/[earlierDocumentId]/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/reprodukcija-i-editor/EDITOR.md",
  },
  // ED-NOV-16-SRV: the types of sources an assignment allows, only for a warning.
  "app/api/teacher/assignments/[assignmentId]/source-rule/route.ts": {
    methods: ["GET", "PUT"],
    source: "ductura/.github@main:docs/plan/reprodukcija-i-editor/EDITOR.md",
  },
  "app/api/student/assignments/[assignmentId]/source-rule/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/reprodukcija-i-editor/EDITOR.md",
  },
  // 5-M21-SRV: the rule about a late submission, with the teacher's text and since when it stands.
  "app/api/teacher/assignments/[assignmentId]/late-rule/route.ts": {
    methods: ["GET", "PUT"],
    source: "ductura/.github@main:docs/plan/MASTER-5-OPERATIVNI-RED-ZADATAKA.md",
  },
  "app/api/student/assignments/[assignmentId]/late-rule/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/MASTER-5-OPERATIVNI-RED-ZADATAKA.md",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/late-submissions/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/MASTER-5-OPERATIVNI-RED-ZADATAKA.md",
  },
  "app/api/student/assignments/[assignmentId]/late-submissions/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/MASTER-5-OPERATIVNI-RED-ZADATAKA.md",
  },
  // TEH-54: what each submission was made of, with the version and the hash of each element.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-contents/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  "app/api/student/assignments/[assignmentId]/submission-contents/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // EF-14: a student's reflection on one submission, with the comment threads it answers.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-reflections/route.ts":
    {
      methods: ["GET"],
      source: "ductura/.github@main:docs/plan/PLAN.md",
    },
  "app/api/student/assignments/[assignmentId]/submission-reflections/route.ts": {
    methods: ["GET", "POST"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // SRV-IZJAVA-PITANJE (Ductus#2055 c.7114546002, owner decision of 23. 11. 2026): the
  // teacher's optional question with the declaration.
  "app/api/teacher/assignments/[assignmentId]/declaration-question/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7114546002",
  },
  // ED-D-AITRANSFER-SRV (Ductus#2064 c.7430438526, option A): v4 evidence on its own path; Ductus has no such route.
  "app/api/evidence/commit/v4/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7430438526",
  },
  // PASTE-IZVOR-SRV (Ductus#2074 c.7877834868): the source of a paste on its own path; Ductus has no such route.
  "app/api/evidence/commit/paste/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7877834868",
  },
  "app/api/submission/v2/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7090494988",
  },
  "app/api/submission/v3/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7807481355",
  },
  // ED-OGL-6-SRV: the fourth major, with the student's message to the mentor.
  "app/api/submission/v4/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7825274188",
  },
  // SRV-0910 (Ductus#2052 c.7079306579, P-1): the composition of a work by the kind of origin; Ductus has no such route.
  "app/api/works/[documentId]/origin-composition/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // SRV-KARTA-RASPON (Ductus#2055 c.7140935386, NF-5 PG-2): the ranges of origin of a revision of a work; Ductus has no such route.
  // SRV-KARTA-RASPON-RUTA (Ductus#2055, variant A): POST, the owner records the ranges of a revision once.
  "app/api/works/[documentId]/origin-segments/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7140935386",
  },
  // NF-ORIG-SEDMA-VRSTA (Ductus#2071 c.7664131524, after F4): the composition of seven kinds and the writers of SRV-0910 over HTTP; Ductus has no such route.
  "app/api/works/[documentId]/origin-composition/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  // ORIG-UPIS (attack plan Ductus#2106, OU-1a): the shares of origin from the ranges of a revision; Ductus has no such route.
  "app/api/works/[documentId]/origin-shares/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2106",
  },
  "app/api/works/[documentId]/origin-changes/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  "app/api/works/[documentId]/origin-changes/explanation/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7664131524",
  },
  // STUDIO-07-SRV (Ductura Studio 60, functions 11, 12, 19; orchestrator order of 17. 12. 2026,
  // Ductus#2074 c.7817858162): the teacher's own linked passages and reasoned examples per
  // criterion of a work; Ductus has no such route.
  "app/api/teacher/works/[documentId]/rubric-aids/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7817858162",
  },
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7817858162",
  },
  // ARH-C1: the same action, bound to the submission the teacher saw.
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-rubric-aid.ts",
  },
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/version/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-rubric-aid.ts",
  },
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7817858162",
  },
  // ARH-C1: the same action, bound to the submission the teacher saw.
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/submission/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-rubric-aid.ts",
  },
  // SRV-1107 (Ductus#2051 c.7048423903, wave 11, B-9): the teacher's private working criteria; Ductus has no such route.
  "app/api/teacher/works/[documentId]/working-criteria/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7048423903",
  },
  "app/api/teacher/works/[documentId]/working-criteria/[criterionId]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7048423903",
  },
  // ARH-C1: the same action, bound to the submission the teacher saw.
  "app/api/teacher/works/[documentId]/working-criteria/[criterionId]/submission/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/teacher-working-criteria.ts",
  },
  // SRV-ED35-KRITERIJI-STUDENT (Daniel 26. 11. 2026, replacing B-9): the owner
  // student reads each teacher's working criteria; no Ductus route.
  // F4-MEN-R09-SRV (orchestrator decision of 26. 11. 2026): the mentor's own
  // "Kako mentor radi" text and the read of it by the mentor's student; no
  // Ductus route.
  "app/api/teacher/mentor-working-style/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7196658858",
  },
  "app/api/student/mentors/[teacherId]/working-style/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7196658858",
  },
  "app/api/student/works/[documentId]/working-criteria/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7192734757",
  },
  // SRV-PREDANO-1 (LAB-EDITOR c.7667121802, approved by the orchestrator
  // 13. 12. 2026): the mentor's private notes beside a paragraph; no Ductus route.
  "app/api/teacher/works/[documentId]/private-notes/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  "app/api/works/[documentId]/studio-exchange/[lane]/route.ts": {
    methods: ["GET", "POST"],
    source: "server/contracts/routes/studio-exchange.ts",
  },
  // STUDIO-09-SRV (Ductura Studio 60, functions 23, 37 and 38; Ductus#2074 c.7817859423).
  "app/api/works/[documentId]/studio-assessments/route.ts": {
    methods: ["GET", "POST"],
    source: "server/contracts/routes/studio-assessment.ts",
  },
  "app/api/teacher/works/[documentId]/studio/route.ts": {
    methods: ["GET", "PUT"],
    source: "server/contracts/routes/teacher-studio.ts",
  },
  // R-8 (docs/contracts/source-checks-v1.md): the recorded checks of the sources of a work.
  "app/api/works/[documentId]/sources/[sourceId]/checks/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/source-checks.ts",
  },
  "app/api/works/[documentId]/source-checks/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/source-checks.ts",
  },
  // STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md): the student's private notebook.
  "app/api/works/[documentId]/studio/route.ts": {
    methods: ["GET", "PUT"],
    source: "server/contracts/routes/student-studio.ts",
  },
  // R-13-SRV (docs/contracts/replay-moments-v1.md): places of comments and declarations in the replay.
  "app/api/works/[documentId]/replay-moments/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/replay-moments.ts",
  },
  // R-203: whether the record of a work could be confirmed; Ductus has no such route.
  "app/api/works/[documentId]/record-state/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/work-record-state.ts",
  },
  // R-155 (docs/contracts/work-rules-at-start-v1.md): the rules and the profile a work started under.
  "app/api/works/[documentId]/rules-at-start/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/work-rules-at-start.ts",
  },
  // ED-POB-10.a (docs/contracts/editing-place-v1.md): where the student last edited the work.
  "app/api/works/[documentId]/editing-place/route.ts": {
    methods: ["GET", "PUT"],
    source: "server/contracts/routes/editing-place.ts",
  },
  // ED-POB-54-SRV (docs/contracts/version-note-v1.md): the student's notes on named versions.
  "app/api/works/[documentId]/version-notes/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/version-notes.ts",
  },
  "app/api/works/[documentId]/checkpoints/[revision]/note/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/version-notes.ts",
  },
  // OC-60 (docs/contracts/change-criteria-v1.md): the teacher's links of changes to criteria.
  "app/api/teacher/works/[documentId]/change-criteria/route.ts": {
    methods: ["GET", "PUT"],
    source: "server/contracts/routes/change-criteria.ts",
  },
  // STUDIO-15-SRV (Ductura Studio 60 functions 55-57, LAB-EDITOR c.7663626718): the
  // live defence of a work; Ductus has no such route.
  "app/api/works/[documentId]/defence/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/works/[documentId]/defence/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/student/works/[documentId]/defence/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  // STUDIO-13-SRV (Ductura Studio 60 functions 20, 25, 39, 40 and 42 "Mentorstvo", LAB-EDITOR
  // c.7663626718): preparation for a review, two mentors, reading notes, agreements and guides
  // for a group; Ductus has no such route.
  "app/api/works/[documentId]/prep/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/works/[documentId]/prep/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/student/works/[documentId]/prep/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/works/[documentId]/two-mentors/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/works/[documentId]/reading-notes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/works/[documentId]/reading-notes/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/works/[documentId]/agreements/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/works/[documentId]/agreements/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/student/works/[documentId]/agreements/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/teacher/assignments/[assignmentId]/group-guides/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/student/assignments/[assignmentId]/group-guides/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  "app/api/student/assignments/[assignmentId]/group-guides/[guideId]/steps/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7663626718",
  },
  // SRV-PREDANO-5 (LAB-EDITOR c.7667436658, approved by the orchestrator
  // 13. 12. 2026): notes beside a passage of a submitted revision; no Ductus route.
  "app/api/teacher/works/[documentId]/revisions/[revision]/text-notes/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/text-notes/[noteId]/route.ts": {
    methods: ["PATCH", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/student/works/[documentId]/revisions/[revision]/text-notes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  // F4-NAS-R16-SRV (NAS-R16, Ductus#2058): the revision due date of a work; no Ductus route.
  "app/api/works/[documentId]/revision-due/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7196662679",
  },
  "app/api/works/[documentId]/retention/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2084",
  },
  // SRV-1304 (plan M10.2, M10.7): the administrator's retention dry run; no Ductus route.
  "app/api/institution/retention/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069035579",
  },
  // SRV-ADMIN-1 (NF-7 OA-7, OA-3; owner decision 23. 11. 2026.): the state of a
  // routed problem report and the action log; no Ductus route.
  "app/api/problem-reports/[reference]/status/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116133441",
  },
  "app/api/institution/admin-actions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116133441",
  },
  // NF-A-DNEVNIK-IMENA-SRV (orchestrator 6. 12. 2026.): the log by pages, with
  // who acted; no Ductus route.
  "app/api/institution/admin-actions/page/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584924250",
  },
  // ARH-S9d: the second version of the two logs, with every kind the database
  // records; no Ductus route.
  "app/api/institution/admin-actions-v2/page/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7950966133",
  },
  // MI-ALATI-SRV (Daniel 10. 12. 2026.): the network engineer's tools and their
  // trail; no Ductus route.
  "app/api/network-tools/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7569271017",
  },
  "app/api/network-tools/[tool]/runs/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7569271017",
  },
  // SRV-DOPUSTENJE-INFRA (Daniel 10. 12. 2026.): the permission infrastructure,
  // granted and revoked by the operator, and the holder's check; no Ductus route.
  "app/api/ops/infrastructure-permissions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592497954",
  },
  "app/api/ops/infrastructure-permissions/revocations/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592497954",
  },
  "app/api/infrastructure/permission/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592497954",
  },
  // PRAVO-IZVOZ-USTANOVA (Daniel 12. 12. 2026.): the operator's exit of an
  // institution, M10.6-P02; no Ductus route.
  "app/api/ops/institution-exits/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641121757",
  },
  "app/api/ops/institution-exits/runs/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641121757",
  },
  // APP-ADMIN-PRIJAVA (Daniel 10. and 12. 12. 2026.): the application
  // administrator's own check; no Ductus route.
  "app/api/app-admin/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // POST-SRV-PREDLOSCI-KOMENTARA (Daniel 12. 12. 2026.): a teacher's feedback
  // snippets; no Ductus route.
  "app/api/teacher/feedback-snippets/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/teacher/feedback-snippets/[snippetId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // SRV-LEKTA-ZAHTJEV-USTANOVE (Ductus#2071, c.7636772975): Lekta's waiting
  // list, "ask for your faculty"; no Ductus route.
  "app/api/lekta/faculty-requests/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/app-admin/lekta-faculty-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026., settings and sounds): the
  // caller's personal settings, read and written together; no Ductus route.
  "app/api/settings/personal/route.ts": {
    methods: ["GET", "PATCH"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // NF-O-ALARMI-SRV (orchestrator 6. 12. 2026.): the operator's board of alarms
  // and incidents and the institutions' public messages; no Ductus route.
  "app/api/ops/alarms/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602925766",
  },
  "app/api/ops/alarms/acknowledgments/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602925766",
  },
  "app/api/ops/incidents/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602925766",
  },
  "app/api/ops/incidents/updates/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602925766",
  },
  // NF-O-PRIJAVE-SRV (orchestrator 6. 12. 2026.): the operator's inbox of problem
  // reports, the institution's escalation and the reporter's own reports; no Ductus route.
  "app/api/ops/problem-reports/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667526326",
  },
  "app/api/ops/problem-reports/updates/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667526326",
  },
  "app/api/problem-reports/escalations/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667526326",
  },
  "app/api/me/problem-reports/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667526326",
  },
  "app/api/service-notices/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602925766",
  },
  // NF-O-DNEVNIK-SRV (orchestrator 6. 12. 2026.): the log of the operator's
  // actions, for the operator and the institution's administrator; no Ductus route.
  "app/api/ops/operator-actions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736910",
  },
  "app/api/institution/operator-actions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736910",
  },
  // ARH-S9d: the second version of the same log; no Ductus route.
  "app/api/ops/operator-actions-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7950966133",
  },
  "app/api/institution/operator-actions-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7950966133",
  },
  // SRV-INFRA-METRIKE (Daniel 10. 12. 2026.): the infrastructure view behind
  // the permission infrastructure; no Ductus route.
  "app/api/infrastructure/metrics/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602496949",
  },
  // SRV-1906 (plan P-D6): the operator's pilot numbers; no Ductus route.
  "app/api/ops/pilot-metrics/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064713035",
  },
  // PIL-KORISTENJE-SRV (owner 11. 12. 2026.): the administrator's usage
  // numbers of the pilot; no Ductus route.
  "app/api/institution/usage-metrics/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7621833759",
  },
  // SRV-MENTOR-OPTEREC (owner 11. 12. 2026.): the mentor workload for the
  // administrator; no Ductus route.
  "app/api/institution/mentor-workload/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7628078878",
  },
  // SRV-IZVJESCA-USTANOVE-CSV (owner 12. and 13. 12. 2026.): the aggregate
  // reports of the institution as CSV; no Ductus route.
  "app/api/institution/reports/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7668250882",
  },
  // NF-O-POTROSNJA-SRV (orchestrator 6. 12. 2026.): the usage of one
  // institution per month for the operator; no Ductus route.
  "app/api/ops/institutions/[institutionSlug]/usage/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7606101670",
  },
  // SRV-OP-SESIJE-UZIVO (owner 3. 12. 2026.): the live sessions for the
  // operator and for the institution's administrator; no Ductus route.
  "app/api/ops/sessions/live/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7380363203",
  },
  "app/api/institution/sessions/live/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7380363203",
  },
  // KONZ-CITANJE-SRV (Ductus#2064): the reads of the action record of the
  // operator console, one per reader; no Ductus route.
  "app/api/ops/action-log/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602262170",
  },
  "app/api/institution/action-log/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602262170",
  },
  "app/api/teacher/courses/[courseId]/action-log/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602262170",
  },
  "app/api/student/action-log/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7602262170",
  },
  // PRAVO-ZAPISNIK-IZVADAK (Ductus#2071): the administrator's extract of the
  // action record as a CSV file; no Ductus route.
  "app/api/institution/action-log/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641070994",
  },
  // NF-A-TRAG-PRISTUPA-SRV (Ductus#2071): the administrator's trail of the
  // openings of works over audit.access_log; no Ductus route.
  "app/api/institution/work-access/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641737697",
  },
  // ADM-KOR-1-SRV: the list of all users of the institution for its administrator; no Ductus route.
  "app/api/institution/users/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074 (ADM-KOR-1-SRV)",
  },
  // D1 (Ductus#2077): the search of those users by name; no Ductus route.
  "app/api/institution/users/search/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (D1)",
  },
  // PRISTUP-POPIS-SRV: the administrator's monthly review of who holds which access
  // role in the institution, as a list and as a CSV extract; no Ductus route.
  "app/api/institution/access-list/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // IZVJ-UKLONI-IZVOR-SRV: a teacher's exclusions of items of a work's report; Ductus has no such route.
  "app/api/works/[documentId]/report-exclusions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/works/[documentId]/report-exclusions/[exclusionId]/restore/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // PODUDARNOST-SRV (D-260): the similarity check by the separate service; Ductus has no such route.
  "app/api/works/[documentId]/similarity/route.ts": {
    methods: ["GET", "POST"],
    source: "ductura/.github@main:docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md",
  },
  "app/api/works/[documentId]/similarity/sources/[sourceId]/route.ts": {
    methods: ["GET"],
    source: "ductura/.github@main:docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md",
  },
  "app/api/teacher/assignments/[assignmentId]/similarity-settings/route.ts": {
    methods: ["GET", "PUT"],
    source: "ductura/.github@main:docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md",
  },
  "app/api/works/[documentId]/similarity/exclusions/route.ts": {
    methods: ["POST"],
    source: "ductura/.github@main:docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md",
  },
  "app/api/works/[documentId]/similarity/exclusions/[exclusionId]/restore/route.ts": {
    methods: ["POST"],
    source: "ductura/.github@main:docs/plan/PROVJERA-PODUDARNOSTI-ISTR.md",
  },
  // LTI13-SRV: the LTI 1.3 tool for Merlin and Moodle; Ductus has no such route.
  "app/api/lti/initiation/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/launch/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/jwks/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/launch/claim/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/launches/[launchId]/resource-link/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/launches/[launchId]/deep-link/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/assignments/[assignmentId]/scores/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  "app/api/lti/assignments/[assignmentId]/members/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  // LM-POPRAVI-SRV: Lekta's repair in the editor, per faculty; Ductus has no such route.
  "app/api/app-admin/lekta-editor-repair/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/app-admin/lekta-editor-repair/[slug]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/lekta/editor-repair/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/institution/access-list/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064): the application
  // switch, read by anyone and switched by an operator; no Ductus route.
  "app/api/app-state/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592320079",
  },
  "app/api/ops/app-state/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592320079",
  },
  // NF-O-VERZIJA-SRV (Ductus#2064): the operator's read of the build and its
  // release; no Ductus route.
  "app/api/ops/status/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584925065",
  },
  // NF-O-KOPIJE-SRV (Ductus#2071): the operator's read of the backups; no
  // Ductus route.
  "app/api/ops/backups/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7628079958",
  },
  // ARH-S7c (plan ARHITEKTURA-ULOGA): the operator's sign-in to
  // Aplication_server; no Ductus route.
  "app/api/ops/aps-prijava/route.ts": {
    methods: ["GET"],
    source: "ductura/.github#232",
  },
  // OPR-CER-1-SRV (Ductus#2077): the operator's read of certificates and mail
  // records; no Ductus route.
  "app/api/ops/certificates/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7926355950",
  },
  // SRV-1406: the versioned rules of the institution; no Ductus route.
  "app/api/institution/config/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066464126",
  },
  "app/api/institution/config/versions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7066464126",
  },
  // SRV-USTANOVA-ZNAK: the display mark of the institution; no Ductus route.
  "app/api/institution/branding/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7380586175",
  },
  "app/api/institution/branding/logo/[hash]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7380586175",
  },
  // NF-O-USTANOVE-SRV (orchestrator 6. 12. 2026.): the operator brings a new
  // institution in, and its administrator reads the log; no Ductus route.
  "app/api/ops/institutions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736146",
  },
  "app/api/ops/institutions/[slug]/administrators/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736146",
  },
  "app/api/ops/institutions/[slug]/branding/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736146",
  },
  "app/api/institution/onboarding/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641736146",
  },
  // SRV-1706 (plan M10.4): the student's access log in days; no Ductus route.
  "app/api/works/[documentId]/access/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069036189",
  },
  "app/api/courses/[id]/aggregate/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063562264",
  },
  // SRV-03 (Ductus#2028 c.7008147932, wave 4): Ductus has no administrator's
  // course and no group routes; the shapes are the plan's (A-7, C-7).
  // LOK-SRV-2: the administrator's reads of the courses (GET here), the
  // academic years and the teacher roles; Ductus read them in its pages
  // (DAN-313, DAN-581), the contracts are on #1091.
  "app/api/institution/admin/courses/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7008147932",
  },
  "app/api/institution/admin/academic-years/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#1091:issuecomment-6692590206",
  },
  "app/api/institution/teachers/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#1091:issuecomment-6674850230",
  },
  "app/api/institution/courses/[courseId]/groups/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7008147932",
  },
  "app/api/institution/groups/[groupId]/teachers/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7008147932",
  },
  // UGOVORI-API (Ductus#2028 c.7019543739, SRV-NG c.7019668458): Ductus reads
  // the notice in its page (readNotice), not in a route.
  "app/api/student/assignments/[assignmentId]/notice/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7019668458",
  },
  // SRV-ASIST-CITANJE (Ductus#2055 c.7142266537): Ductus has no list of the
  // student's assistant conversations.
  "app/api/student/assignments/[assignmentId]/assistant-conversations/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7142266537",
  },
  // UGOVORI-API (Ductus#2028 c.7020597404, SRV-AV): Ductus reads the current
  // version in its teacher page, not in a route.
  "app/api/institution/assignments/[assignmentId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7020597404",
  },
  // UGOVORI-API (Ductus#2028 c.7019844365): Ductus has no read of the code's state.
  "app/api/institution/courses/[courseId]/enrollment-code/state/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7019844365",
  },
  "app/api/settings/values/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus@078c780:docs/DECISIONS.md#D-298",
  },
  // SRV-CITAT-PROVJERA (WEB-LEKTA-PAKET, Ductus#2071 c.7628081365): Crossref proxy for Lekta's existence check and enrichment; Ductus has no such routes.
  "app/api/citations/verify-existence/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7628081365",
  },
  "app/api/citations/enrich/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7628081365",
  },
  "app/api/sources/lookup/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7036755565",
  },
  // ED-FAK-06-SRV (Ductus#2077 c.7926348255): the DOI or ISBN written in a web address; Ductus has no such route.
  "app/api/sources/lookup-url/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7926348255",
  },
  // SRV-ED-IZVORI-PRETRAGA (ED-CIJELI stavka 14, C-48, N-10, Ductus#2063 c.7379913976): free-text search beside the lookup; Ductus has no such route.
  "app/api/sources/search/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7379913976",
  },
  // HR-1 (D-340; ductura/.github docs/plan/HRCAK-PRETRAGA.md): search of Ductura's own list of Hrcak articles; Ductus has no such route.
  "app/api/sources/hrcak/search/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2085",
  },
  // SRV-9B (✓ C-6): Ductus has no public check of a receipt.
  "app/api/public/verification/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7041664094",
  },
  // DIZAJN-27-11 1.1 (3, Ductus#2059 c.7217617528): the same check by the confirmation code; Ductus has no such route.
  "app/api/public/verification/code/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7217617528",
  },
  // TEH-135 (ductura/.github docs/plan/PLAN.md): the check of a printed drawing by its QR; Ductus has no such route.
  "app/api/public/verification/drawing/route.ts": {
    methods: ["POST"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // SRV-9A (Ductus#2028 c.7041078855, wave 9): the versions of a work; Ductus has no such route.
  "app/api/works/[documentId]/versions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7041078855",
  },
  // ARH-S8c: the same page with a form for a submission whose minute is left out.
  "app/api/works/[documentId]/versions-v2/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server",
  },
  // INT-21 C (red.json INT-21; database ductura/Institution_server#645): the owner records a restore; Ductus has no such route.
  "app/api/works/[documentId]/restores/route.ts": {
    methods: ["POST"],
    source: "ductura/Institution_server#645",
  },
  // R-205 (docs/contracts/paragraph-restores-v1.md): the restored paragraphs; Ductus has no such route.
  "app/api/works/[documentId]/paragraph-restores/route.ts": {
    methods: ["GET", "POST"],
    source: "server/contracts/routes/paragraph-restores.ts",
  },
  // SRV-ED-VERZIJA-TOCKA (ED-CIJELI B74 "Spremi točku", Ductus#2063 c.7379940132): the owner names a saved point; Ductus has no such route.
  "app/api/works/[documentId]/checkpoints/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7379940132",
  },
  // SRV-1310 (plan M8.4, Ductus#2052 c.7063253708): the DOCX of a saved version of a work; Ductus has no such route.
  "app/api/works/[documentId]/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7063253708",
  },
  // SRV-V14-SHEET-CSV (val 14, docs/nalazi/val14-razlika.md decision 6): the CSV of one sheet of a spreadsheet work; Ductus has no such route.
  "app/api/works/[documentId]/export/csv/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173654054",
  },
  // SRV-V14-SHEET-XLSX (val 14 decision 6, Ductus#2058 c.7173654855): the .xlsx of a saved version of a spreadsheet work; Ductus has no such route.
  "app/api/works/[documentId]/export/xlsx/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173654855",
  },
  // OS-3: the same export of one named revision with a separate digest of the workbook bytes.
  "app/api/works/[documentId]/export/xlsx/verified/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173654855",
  },
  // IZVOZ-ODT-SRV (Ductus#2074 c.7843751534): the ODT of a saved version of a work; Ductus has no such route.
  "app/api/works/[documentId]/export/odt/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7843751534",
  },
  // LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089): the exact saved text of a version; Ductus has no such route.
  "app/api/works/[documentId]/export/text/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2089:issuecomment-8040350697",
  },
  // LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089, addition 2): whether the rules of a version are known; Ductus has no such route.
  "app/api/works/[documentId]/export/rules/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8041038377",
  },
  // REPRO-OBLIK-LISTA: the page of the export for the sheet of the replay; Ductus has no such route.
  "app/api/works/[documentId]/page-shape/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8053547479",
  },
  // FAK-4-SRV (ED-FAK-02): the citation style of a work from its faculty; Ductus has no such route.
  "app/api/works/[documentId]/citation-style/route.ts": {
    methods: ["GET", "PUT"],
    source: "docs/plan/PLAN.md: FAK-4-SRV",
  },
  // SRV-V13-RUTA-IZVOZ (val 13, Ductus#2058 c.7183811220): the .pptx or the PDF of a saved version of a slides work; Ductus has no such route.
  "app/api/works/[documentId]/export-slides/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7183811220",
  },
  // SRV-1312 (plan M7.10, Ductus#2052 c.7069253604): the portable record of a submission; Ductus has no such route.
  "app/api/student/submissions/[submissionId]/portable-record/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069253604",
  },
  // R-25 (plan R): the same record with a signed list of files; Ductus has no such route.
  "app/api/student/submissions/[submissionId]/portable-record/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069253604",
  },
  // NF-S-EVID-IZVOZ-SRV (Ductus#2064 c.7600737949): the student's own evidence up to the last confirmed revision, any time; Ductus has no such route.
  "app/api/student/works/[documentId]/evidence-export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7600737949",
  },
  // OC-83: the record of the published grade of the student's own work; Ductus has no such route.
  "app/api/student/works/[documentId]/grade-record/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/portable-record.ts",
  },
  // NF-PORTFELJ (Ductus#2074 c.7876560133): the student's process portfolio across the whole study; Ductus has no such route.
  "app/api/student/process-portfolio/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876560133",
  },
  // SRV-1807 (plan M8.6, Ductus#2052 c.7069763588): the 24 hour link to the export package and the confirmation for the registrar; Ductus has no such route.
  "app/api/student/submissions/[submissionId]/package-link/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069763588",
  },
  "app/api/student/submissions/[submissionId]/package/[kind]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069763588",
  },
  // SRV-1902 (plan P-D2, Ductus#2052 c.7069957833): the link to the ZIP of all submissions of an assignment and its download; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/submissions-bulk-link/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069957833",
  },
  "app/api/teacher/assignments/[assignmentId]/submissions-bulk/[format]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7069957833",
  },
  "app/api/works/[documentId]/versions/[revision]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7062949322",
  },
  // SRV-1106 (Val 11, Ductus#2051 c.7048423523; E§3.5 mentor2, PO-22): the messages of a work; Ductus has no such route.
  "app/api/works/[documentId]/messages/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7048423523",
  },
  // DIKTAT-GOVOR-SRV (Ductus#2077): dictation into a work, recognised on our own servers; Ductus has no such route.
  "app/api/works/[documentId]/dictation/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7930777982",
  },
  // GLASOVNI-KOMENTAR-SRV (Ductus#2074, N-04): a teacher's spoken comment on a paragraph of a work; Ductus has no such route.
  "app/api/works/[documentId]/voice-comments/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876683662",
  },
  "app/api/works/[documentId]/voice-comments/[voiceCommentId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876683662",
  },
  "app/api/works/[documentId]/voice-comments/[voiceCommentId]/audio/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876683662",
  },
  // SRV-MENTOR-3 (Ductus#2055 c.7116185492; NF-6 MK-8, MK-9, MK-11, NF-5 PG-9): note to self, reading place, seen marks and the mentor's overview; Ductus has no such routes.
  "app/api/works/[documentId]/self-note/route.ts": {
    methods: ["GET", "PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116185492",
  },
  // SRV-NF6-SIFRA (Ductus#2055 c.7120208960; owner decision B2 of 24 Nov 2026): the sealed note to self and the wrapped note key; Ductus has no such routes.
  "app/api/works/[documentId]/sealed-self-note/route.ts": {
    methods: ["GET", "PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7120208960",
  },
  // IDE-R1: the student's sealed notes at the holes of a work, on every device; Ductus has no such routes.
  "app/api/works/[documentId]/sealed-hole-notes/route.ts": {
    methods: ["GET"],
    source: "ductura/.github:docs/plan/PLAN.md#IDE-R1",
  },
  "app/api/works/[documentId]/sealed-hole-notes/[noteId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "ductura/.github:docs/plan/PLAN.md#IDE-R1",
  },
  "app/api/me/self-note-key/route.ts": {
    methods: ["GET", "PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7120208960",
  },
  // SRV-NF6-SIFRA-2 (Ductus#2055 c.7122106659; review of SRV #676, S2): starting over under the key named; Ductus has no such route.
  "app/api/me/self-note-key/[keyId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7122106659",
  },
  "app/api/works/[documentId]/reading-place/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116185492",
  },
  // SRV-F4-PM2-R15 (Ductus#2059, F4-PM2-R15-SRV; plan M5.14b, D-234): the plan of a work behind the panel Struktura; Ductus has no such route.
  "app/api/works/[documentId]/plan/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7199153557",
  },
  // SRV-PLAN-VERZIJA (DAN-622, Ductus#2063): the plan of a work with its version, written only at the version read; Ductus has no such route.
  "app/api/works/[documentId]/plan-state/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7281102757",
  },
  "app/api/works/[documentId]/seen/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116185492",
  },
  "app/api/works/[documentId]/seen-by-student/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116185492",
  },
  "app/api/teacher/mentorship-overview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116185492",
  },
  // SRV-1703 (M6.7, Ductus#2052 c.7060877557; D-51, N-03, N-05): delayed comments, the comment bank and the changes since the last review; Ductus has no such routes.
  "app/api/works/[documentId]/comment-drafts/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/works/[documentId]/comment-drafts/v2/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058 (F4-EDI-R20-SRV, EDI-R20, Q-6)",
  },
  // ED-CIJELI-SRV-PRIVATNE-BILJESKE (Ductus#2063 c.7424165640; D-130): the mentor's own notes on a work; Ductus has no such routes.
  "app/api/works/[documentId]/teacher-notes/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7424165640",
  },
  "app/api/teacher-notes/[noteId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7424165640",
  },
  // KOL-SRV-MODEL (Ductus#2064 c.7464086463; Daniel 6 Dec 2026): the course page of a student; Ductus has no such route.
  "app/api/student/courses/[courseId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7464086463",
  },
  // KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026): the teacher reads and enters the rules of the course page; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/passing-rules/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7464877770",
  },
  // KOL-SILABUS-SRV (Ductus#2064, order "NALOG wnfkol-silabus-srv"): the syllabus of a course; Ductus has no such route.
  "app/api/student/courses/[courseId]/syllabus/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592506718",
  },
  "app/api/teacher/courses/[courseId]/syllabus/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592506718",
  },
  // NF-KOL-TJEDNI-SRV (Ductus#2064 c.7592495000; Daniel 7 Dec 2026): the weekly plan of a course; Ductus has no such routes.
  "app/api/teacher/courses/[courseId]/weekly-plan/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  "app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  "app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/materials/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  "app/api/teacher/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  "app/api/student/courses/[courseId]/weekly-plan/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  "app/api/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7592495000",
  },
  // SRV-STU-GRADIVO-SVE (Ductus#2071): the materials of the student's courses; Ductus has no such route.
  "app/api/student/materials/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7635445702",
  },
  // NF-N-OBJAVA-SRV (Ductus#2064): announcements of a teacher to a course or a seminar group; Ductus has no such routes.
  "app/api/teacher/courses/[courseId]/announcements/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2064 (NF-N-OBJAVA-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/student/courses/[courseId]/announcements/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064 (NF-N-OBJAVA-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/notifications/course-announcements/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064 (NF-N-OBJAVA-SRV, orchestrator 6 Dec 2026)",
  },
  // PORUKE-SRV (Ductus#2071): conversations between the users of one institution; Ductus has no such routes.
  "app/api/conversations/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071 (PORUKE-SRV, Daniel 12 Dec 2026)",
  },
  "app/api/conversations/[conversationId]/messages/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071 (PORUKE-SRV, Daniel 12 Dec 2026)",
  },
  "app/api/conversations/[conversationId]/read/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071 (PORUKE-SRV, Daniel 12 Dec 2026)",
  },
  // POST-SRV-PORUKE-UTISAJ: a member's own mute and archive of a conversation; Ductus has no such routes.
  "app/api/conversations/[conversationId]/mute/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071 (POST-SRV-PORUKE-UTISAJ, Daniel 12 Dec 2026)",
  },
  "app/api/conversations/[conversationId]/archive/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071 (POST-SRV-PORUKE-UTISAJ, Daniel 12 Dec 2026)",
  },
  "app/api/notifications/conversation-messages/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (PORUKE-SRV, Daniel 12 Dec 2026)",
  },
  // NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's work and the student's notice;
  // no Ductus route.
  "app/api/institution/teachers/[teacherId]/mentorship-transfer/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641738577",
  },
  "app/api/notifications/mentor-changes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7641738577",
  },
  // NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute and the student's notice; no Ductus route.
  "app/api/mentorships/[mentorshipId]/substitutions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667522350",
  },
  "app/api/mentor-substitutions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667522350",
  },
  "app/api/institution/mentor-substitutions/[substitutionId]/decision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667522350",
  },
  "app/api/mentor-substitutions/[substitutionId]/end/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667522350",
  },
  "app/api/notifications/mentor-substitutes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667522350",
  },
  "app/api/comment-drafts/[commentId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/works/[documentId]/comments/publish/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/works/[documentId]/comments/publish-selected/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/teacher/comment-bank/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/teacher/comment-bank/[entryId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/works/[documentId]/review/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  // ARH-C1: the review that names the seen revision; Ductus has no such route.
  "app/api/works/[documentId]/review/v2/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7948626939",
  },
  "app/api/works/[documentId]/changes-since-review/structured/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7318020170",
  },
  "app/api/works/[documentId]/changes-since-review/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060877557",
  },
  "app/api/works/[documentId]/submitted-round/route.ts": {
    methods: ["GET"],
    source: "V11-RUNDA-PREDANE-SRV-STUDENT",
  },
  // SRV-2004 (Faza 3; Ductus#2052 c.7074315040): the comparison of two revisions of a work; Ductus has no such route.
  "app/api/works/[documentId]/compare/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7074315040",
  },
  // SRV-1702 (M6.4, DAN-420; D-21, D-34, D-244; Ductus#2052 c.7060411190): the direct-edit setting of a work; Ductus has no such route.
  "app/api/works/[documentId]/direct-edit/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060411190",
  },
  // SRV-1803 (M8.2, DAN-396; D-282, D-290 to D-292; Ductus#2052 c.7062877544): a DOCX import and its confirmation; Ductus has no such route.
  // SRV-F4-PM2-R14-SRV (Ductus#2059 c.7202802486): GET, the list of the imports of a work.
  "app/api/works/[documentId]/imports/studio/route.ts": {
    methods: ["POST"],
    source: "ductura/.github#222 (Studio V12 package 3)",
  },
  "app/api/works/[documentId]/imports/studio/blocks/[blockId]/route.ts": {
    methods: ["GET"],
    source: "ductura/.github#222 (Studio V12 package 3)",
  },
  "app/api/works/[documentId]/imports/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7062877544",
  },
  "app/api/works/[documentId]/imports/[importId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7062877544",
  },
  // UVOZ-DOCX-FUSNOTE-SRV (Daniel's decision, Ductus#2063 c.7294209616): a DOCX read as document v4 for review, nothing stored; Ductus has no such route.
  "app/api/works/[documentId]/imports/preview/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7294209616",
  },
  // UVOZ-SLIKA-SRV (Daniel 18. 12. 2026., Ductus#2074): the preview with the pictures of the DOCX stored as attachments; Ductus has no such route.
  "app/api/works/[documentId]/imports/preview-images/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-120-SRV: the preview as document v5 with the lists of the DOCX; Ductus has no such route.
  "app/api/works/[documentId]/imports/preview-lists/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // UVOZ-PREGLED-BEZ-SLIKA-SRV: the preview with lists that stores no picture; Ductus has no such route.
  "app/api/works/[documentId]/imports/review/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-120-SRV: the previews with the whole form of the text in document v5; Ductus has no such routes.
  "app/api/works/[documentId]/imports/review-full/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/works/[documentId]/imports/preview-full/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-34-SRV: the same with the citations of Zotero and Mendeley; Ductus has no such routes.
  "app/api/works/[documentId]/imports/review-cited/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/works/[documentId]/imports/preview-cited/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-101-SRV, ED-POB-121-SRV: the same with line breaks, tab stops and horizontal rules; Ductus has no such routes.
  "app/api/works/[documentId]/imports/review-file/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  "app/api/works/[documentId]/imports/preview-file/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-114-SRV, 116, 117: an ODT as document v5; Ductus has no such route.
  "app/api/works/[documentId]/imports/review-odt/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ED-POB-62-SRV: a DOCX as document v5 prepared for confirmation; Ductus has no such route.
  "app/api/works/[documentId]/imports/file/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // PROC-KT-SRV kontrolne-tocke-uvoz-verzije (Daniel 8. 12. 2026., Ductus#2064 c.7529235211): versions of a work written outside Ductura against its milestones; Ductus has no such route.
  "app/api/works/[documentId]/milestones/[milestoneId]/versions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529235211",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529235211",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/share/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529235211",
  },
  "app/api/works/[documentId]/milestone-versions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529235211",
  },
  "app/api/works/[documentId]/milestone-versions/compare/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7529235211",
  },
  // PROC-META-SRV cinjenice-metapodataka-uvoza (Daniel 8. 12. 2026., Ductus#2064 c.7588747530): the facts an uploaded version states about itself; Ductus has no such route.
  "app/api/works/[documentId]/milestone-versions/[versionId]/file-facts/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7588747530",
  },
  // F4-PM2-R21-SRV (M8.11, D-198 t. 1; Ductus#2063 c.7261317666): the providers of a cloud import and whether each is on; Ductus has no such route.
  "app/api/cloud-imports/providers/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261317666",
  },
  // F4-PM2-R21-SRV (M8.11, D-198 t. 1; Ductus#2063 c.7261317666): start delegated read access to a cloud provider for a work; Ductus has no such route.
  "app/api/works/[documentId]/cloud-imports/[provider]/connect/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261317666",
  },
  // F4-PM2-R21-SRV (M8.11, D-198 t. 1; Ductus#2063 c.7261317666): the return from the provider's consent page; Ductus has no such route.
  "app/api/cloud-imports/[provider]/callback/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261317666",
  },
  // F4-PM2-R21-SRV (M8.11, D-198 t. 1; Ductus#2063 c.7261317666): list and import the saved versions of one cloud file; Ductus has no such route.
  "app/api/works/[documentId]/cloud-imports/[provider]/versions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261317666",
  },
  // F4-PM2-R21-SRV (M8.11, D-198 t. 1; Ductus#2063 c.7261317666): withdraw the delegated access to a cloud provider; Ductus has no such route.
  "app/api/cloud-imports/[provider]/disconnect/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261317666",
  },
  // PROC-DRIVE-SRV (Ustav C-14 izvor 2; Ductus#2064 c.7589215915): the chosen versions of one cloud file become milestone versions; Ductus has no such route.
  "app/api/works/[documentId]/cloud-imports/[provider]/milestones/[milestoneId]/versions/route.ts":
    {
      methods: ["POST"],
      source: "danielrisavi77-create/Ductus#2064:issuecomment-7589215915",
    },
  // PROC-DRIVE-SRV (Ductus#2064 c.7589215915): the provider and its time beside an imported milestone version; Ductus has no such route.
  "app/api/works/[documentId]/milestone-versions/[versionId]/cloud-source/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7589215915",
  },
  "app/api/student/assignments/[assignmentId]/attachments/route.ts": {
    methods: ["POST"],
    source: "ductura/Institution_server#471",
  },
  "app/api/work-attachments/[attachmentId]/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server#471",
  },
  // SLIKA-SVG-SRV (Daniel 18. 12. 2026.): a sanitized SVG image of a work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/attachments/svg/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7843749752",
  },
  "app/api/work-attachments/[attachmentId]/svg/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7843749752",
  },
  // SL-1 (Daniel 27. 12. 2026.): how much of the image bound of a work is used; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/attachments/usage/route.ts": {
    methods: ["GET"],
    source: "ductura/.github#314",
  },
  // ED-POB-142-SRV: the blurred copies a student marks among their own pictures; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/attachments/blurs/route.ts": {
    methods: ["GET", "POST"],
    source: "server/contracts/routes/attachments.ts",
  },
  // TEH-88: what the files of a student's own pictures said about themselves; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/attachments/origins/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/attachments.ts",
  },
  // SRV-PRILOZI-ISTR (Ductus#2071): the research attachments of a work (data set, questionnaire, code), their description, reference and submission package; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/research-attachments/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/student/research-attachments/[attachmentId]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/research-attachments/[attachmentId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/research-attachments/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074): the drawings of a work as versioned attachments (DWG, DXF, SVG, PDF, PNG) with the image shown for each version; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/drawings/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7861970585",
  },
  "app/api/student/drawings/[drawingId]/versions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7861970585",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/drawings/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7861970585",
  },
  "app/api/work-drawing-versions/[versionId]/preview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7861970585",
  },
  "app/api/work-drawing-versions/[versionId]/file/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7861970585",
  },
  // R-11: the versions of the drawings with their places in the replay; Ductus has no such route.
  "app/api/works/[documentId]/replay-drawing-versions/route.ts": {
    methods: ["GET"],
    source: "ductura/.github#383:issuecomment-8262324640",
  },
  // SRV-1105 (Ductus#2051, wave 11): the shared record of a consultation and its additions; Ductus has no such route.
  "app/api/works/[documentId]/milestones/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7044073172",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/route.ts": {
    methods: ["PATCH", "DELETE"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7044073172",
  },
  // SRV-1520 (Ductus#2052, N-15 etape): the state of a milestone of one work; Ductus has no such route.
  "app/api/works/[documentId]/milestone-states/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/details/route.ts": {
    methods: ["PATCH"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/submit/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/request-revision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestones/[milestoneId]/approve/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // SRV-V17-RUBRIC-DEF (Ductus#2055, val 17): the rubric of an assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/rubric/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146991992",
  },
  "app/api/student/assignments/[assignmentId]/rubric/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146991992",
  },
  // OC-4: the points and weights a teacher may put beside the levels; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/rubric/scale/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/assignment-rubric.ts",
  },
  "app/api/student/assignments/[assignmentId]/rubric/scale/route.ts": {
    methods: ["GET"],
    source: "server/contracts/routes/assignment-rubric.ts",
  },
  // RUBRIKA-STATISTIKA-SRV (Ductus#2074): counts per criterion and the record of rubric changes; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/rubric/stats/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876680164 (RUBRIKA-STATISTIKA-SRV)",
  },
  "app/api/teacher/assignments/[assignmentId]/rubric/changes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876680164 (RUBRIKA-STATISTIKA-SRV)",
  },
  "app/api/student/assignments/[assignmentId]/rubric/changes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876680164 (RUBRIKA-STATISTIKA-SRV)",
  },
  "app/api/notifications/rubric-changes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7876680164 (RUBRIKA-STATISTIKA-SRV)",
  },
  // OC-28 and OC-16 (Ductus#2094): a published and a changed grade; Ductus has no such route.
  "app/api/notifications/grades/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2094 (OC-28, OC-16)",
  },
  // SRV-TEMPO-PISANJA-RUTA (Ductus#2071): the caller's writing pace on an assignment; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/writing-pace/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7628436781",
  },
  // SRV-STU-PLAN (stu-plan-srv): the caller's own plan of steps for an assignment and an automatic plan
  // worked backwards from the deadline; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/plan/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7859272411",
  },
  "app/api/student/assignments/[assignmentId]/plan/suggestion/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7859272411",
  },
  // FUN-PLANER-SRV (Ductus#2063): the milestones of a course assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/milestones/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7261319349",
  },
  // SRV-V21-KOD-TESTOVI-RUTA (Ductus#2058, val 21): the code tests of an assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/code-tests/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7168911312",
  },
  "app/api/student/assignments/[assignmentId]/code-tests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7168911312",
  },
  // SRV-V18-UPITNIK-AUTOR (Ductus#2058, val 18): the questionnaires of a course for its teacher; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/questionnaires/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075140",
  },
  "app/api/teacher/questionnaires/[id]/route.ts": {
    methods: ["GET", "PATCH"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075140",
  },
  "app/api/teacher/questionnaires/[id]/state/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7173075140",
  },
  // SRV-V17-RUBRIC-LEVEL (Ductus#2055, val 17): the teacher's mark of a level per rubric criterion on a work; Ductus has no such route.
  "app/api/teacher/works/[documentId]/rubric/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7153958168",
  },
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7153958168",
  },
  // ARH-C1: the same mark, bound to the submission the teacher saw.
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/submission/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-rubric.ts",
  },
  "app/api/teacher/works/[documentId]/rubric/[criterionId]/draft/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-rubric.ts",
  },
  "app/api/teacher/works/[documentId]/rubric-publication/route.ts": {
    methods: ["PUT"],
    source: "FUN-VJEZBA-RUBRIKA-OBJAVA-SRV",
  },
  "app/api/teacher/works/[documentId]/rubric-publication/definition/route.ts": {
    methods: ["GET"],
    source: "FUN-VJEZBA-RUBRIKA-DEF-SRV",
  },
  "app/api/works/[documentId]/rubric-publication/route.ts": {
    methods: ["GET"],
    source: "FUN-VJEZBA-RUBRIKA-OBJAVA-SRV",
  },
  "app/api/teacher/works/[documentId]/assessment-publication/route.ts": {
    methods: ["POST"],
    source: "NF-N-OBRAZ-SRV",
  },
  "app/api/teacher/assignments/[assignmentId]/assessment-publications/route.ts": {
    methods: ["POST"],
    source: "NF-N-OBRAZ-SRV",
  },
  "app/api/works/[documentId]/assessment-publication/route.ts": {
    methods: ["GET"],
    source: "NF-N-OBRAZ-SRV",
  },
  "app/api/teacher/works/[documentId]/grade/route.ts": {
    methods: ["GET", "PUT"],
    source: "NF-N-OCJENA-SRV",
  },
  "app/api/works/[documentId]/grade/route.ts": {
    methods: ["GET"],
    source: "NF-N-OCJENA-SRV",
  },
  // SRV-OCJENE-KOLEGIJ-POPIS: the working grades of one course for its teacher; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/work-grades/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7926353977",
  },
  // SRV-1521 (Ductus#2052, N-15 etape): the template of milestones and the plan of one work; Ductus has no such route.
  "app/api/institution/milestone-template/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestone-plan/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestone-plan/milestones/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  "app/api/works/[documentId]/milestone-plan/apply-template/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7079306579",
  },
  // SRV-V17-TEMPLATE-ADMIN (val 17): the work template of the institution per work type; Ductus has no such route.
  "app/api/institution/work-templates/[workType]/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7146993897",
  },
  // ARH-E5: the same template with the citation style it chose; Ductus has no such route.
  "app/api/institution/work-templates/[workType]/v2/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7951461045",
  },
  // SRV-V17-TEMPLATE-ASSIGN (val 17): the work template frozen on an assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/template/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147483503",
  },
  "app/api/student/assignments/[assignmentId]/template/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7147483503",
  },
  "app/api/student/assignments/[assignmentId]/template/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7951461045",
  },
  // ED-POCETNI-PAPIR-SRV: the title page of the student's own work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/title-page/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ANON-OCJENJIVANJE-SRV: anonymous grading of an assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/anonymous-grading/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // ARH-S8c: the same state with whether work has started.
  "app/api/teacher/assignments/[assignmentId]/anonymous-grading-v2/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server",
  },
  "app/api/teacher/assignments/[assignmentId]/anonymous-grading/reveal/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // SRV-V17-FORMAT-RULES (val 17): the format rules of an assignment for the check before submission; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/format-rules/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7149374472",
  },
  // ARH-E5: the same rules with the citation style that holds for the work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/format-rules/v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7951461045",
  },
  // ARH-E5 (D-332): the same rules, for a submitted work with the style of the submission; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/format-rules/v3/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7964256927",
  },
  // ARH-E5 (D-332): the same name for every submission of the student's own work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/submissions/citation-styles/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7964256927",
  },
  // SRV-PRAVILA-FAKULTETA (ED-PRAVILA-FAKULTETA): the student's choice of rules for the own work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/work-rules/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7655612767",
  },
  // RAD-PROFIL (ED-OGL-2): the data and profile of the student's own work; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/work-profile/route.ts": {
    methods: ["GET", "PATCH"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7821926002",
  },
  // RAD-PROFIL (ED-OGL-2): a reader of the work reads its profile; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/work-profile/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7821926002",
  },
  // SRV-1606 (Ductus#2052, WEB-2155): the teacher returns the whole submitted work for revision.
  "app/api/works/[documentId]/return-for-revision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7081618556",
  },
  // SRV-ED43-DORADA-POSALJI (Ductus#2058, BLOK ED-43): the student owner sends the revision for review.
  "app/api/revision-send/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7178648513",
  },
  // SRV-ED-KOM-POTVRDA (Ductus#2063, ED-CIJELI D47): the teacher confirms or sends back a must comment.
  "app/api/comment-confirmation/[action]/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7384025394",
  },
  // SRV-ED-KOM-VISE-MJESTA (Ductus#2063, ED-CIJELI D56): the teacher adds a further place to a comment.
  "app/api/comment-places/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7386231250",
  },
  // OC-22 (ductura/.github docs/plan/PLAN.md): a teacher links a comment thread to a criterion of the rubric.
  "app/api/comment-criteria/route.ts": {
    methods: ["POST"],
    source: "ductura/.github@main:docs/plan/PLAN.md",
  },
  // ED-OGL-18-MJESTO-SRV (Ductus#2077): the teacher's comment on the title or on a whole node.
  "app/api/placed-comments/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077:issuecomment-7944254284",
  },
  // SRV-ED42-PRIJEDLOZI (Ductus#2058, PITANJE ED-42): a teacher's text suggestions; the student owner accepts or rejects.
  "app/api/suggestions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7182025130",
  },
  "app/api/suggestions/list/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7182025130",
  },
  "app/api/suggestions/list-with-reasons/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2083:issuecomment-8256574764",
  },
  "app/api/suggestions/accept/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7182025130",
  },
  "app/api/suggestions/reject/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7182025130",
  },
  // NAS-PROTO-PODRIJETLO-SRV (Ductus#2071): the ranges of accepted suggestions bound to one revision.
  "app/api/suggestions/origins/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7655751212",
  },
  "app/api/works/[documentId]/consultation-records/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7047671233",
  },
  "app/api/works/[documentId]/consultation-records/[recordId]/additions/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7047671233",
  },
  "app/api/works/[documentId]/consultation-records/[recordId]/confirmation/route.ts": {
    methods: ["POST"],
    source: "SRV-ED-ZAPISNIK-POTVRDA",
  },
  // SRV-1315 (Ductus#2052; plan M7.8): amendments and disputes of process summary events; Ductus has no such route.
  "app/api/works/[documentId]/event-disputes/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7070817702",
  },
  // NF-STUDENT-OBJASNJENJE (Ductus#2064 c.7598045933): the student's context to any timeline event or checkpoint, append-only with a trail; Ductus has no such route.
  "app/api/works/[documentId]/event-explanations/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598045933",
  },
  // SRV-2001 (Ductus#2052; phase 3 web-server alignment): the faculty rules of an institution, read and published by its administrator; Ductus has no such route.
  "app/api/institution/faculty-rules/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7074314666",
  },
  // SRV-ED-PRAVA-STUDENT (Ductus#2063 c.7381651517; NAS-R20): the same faculty rules, read only by a student of the institution; Ductus has no such route.
  "app/api/institution/faculty-rules/student/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7381651517",
  },
  // SRV-ED-ROK-FAKULTETA (Ductus#2063 c.7393848661): the faculty's exam terms, entered and withdrawn by the administrator of the institution; Ductus has no such route.
  "app/api/institution/faculty-exam-terms/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393848661",
  },
  "app/api/institution/faculty-exam-terms/[termId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7393848661",
  },
  // SRV-PIL-UVODJENJE-PO-KOLEGIJIMA (Ductus#2074 c.7826641994): the day from which a course's submission goes through Ductura, set per course by the administrator. Ductus has no such route.
  "app/api/institution/course-rollouts/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7826641994",
  },
  "app/api/institution/course-rollouts/[courseId]/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7826641994",
  },
  // SRV-ROK-V2 (Ductus#2063 c.7396688421): exam terms v2, periods with an end and written windows; the student's view. Ductus has no such route.
  "app/api/institution/faculty-exam-terms-v2/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7396688421",
  },
  "app/api/institution/faculty-exam-terms-v2/student/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7396688421",
  },
  // SRV-ROK-PRIJEDLOZI (Ductus#2063 c.7397338662): exam term proposals loaded from a calendar document, confirmed or rejected. Ductus has no such route.
  "app/api/institution/faculty-exam-term-proposals/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7397338662",
  },
  "app/api/institution/faculty-exam-term-proposals/[proposalId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7397338662",
  },
  "app/api/institution/faculty-exam-term-proposals/[proposalId]/reject/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7397338662",
  },
  // SRV-ADMIN-3 (Ductus#2055 c.7116134498; NF-7 OA-9, OC-1): the faculty's assistant setting, read only by its administrator; Ductus has no such route.
  "app/api/institution/assistant-setting/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116134498",
  },
  // SRV-27 (Ductus#2028 c.7009405737, wave 5): teacher reads of students, overview, receipt and mentorship requests.
  "app/api/teacher/courses/[courseId]/students/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  "app/api/teacher/assignments/[assignmentId]/overview/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  // SRV-NF4-POTVRDE-DORADE (Ductus#2055): notice and revision follow-up beside the overview; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/follow-up/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  "app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/detail-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/submissions-v3/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/merlin/roster-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/overview-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/follow-up-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignment-submissions-v2/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051",
  },
  // F4-NAS-R04-SRV (D-41): Ductus has no teacher read of the attached conversations.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration/conversations/[conversationId]/route.ts":
    {
      methods: ["GET"],
      source: "danielrisavi77-create/Ductus#2058:issuecomment-7196020811",
    },
  // SRV-F4-NAS-R11 (Ductus#2058, NAS-51, C-4): the notes a student kept beside a submission, read by its teacher; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-notes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058",
  },
  "app/api/teacher/mentorship-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  "app/api/teacher/mentorship-requests/decision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  // SRV-1108 (Val 11, N-13, C-15): deadline extensions; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/deadline-extensions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2028:issuecomment-7009405737",
  },
  "app/api/student/assignments/[assignmentId]/deadline-extensions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  // SRV-NF4-IZNIMKA-ZAPIS (Ductus#2055, plan NF-4, NZ-5 B): the late-submission exception of one student; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/late-submission-exceptions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7153957738",
  },
  "app/api/student/assignments/[assignmentId]/late-submission-exceptions/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7153957738",
  },
  // TIM-ROK-IZNIMKA-SRV (Ductus#2074): a work team's extension or late exception; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/team-deadline-grants/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2074",
  },
  // NF-S-PRODULJ-SRV (Ductus#2064): a student's request for a longer deadline or a late submission; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/deadline-requests/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584921421",
  },
  "app/api/student/assignments/[assignmentId]/deadline-requests/[requestId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584921421",
  },
  "app/api/teacher/assignments/[assignmentId]/deadline-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584921421",
  },
  "app/api/teacher/assignments/[assignmentId]/deadline-requests/[requestId]/decision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7584921421",
  },
  // STU-PRODUZENJE-ZAHTJEV (Ductus#2071): a student's request for a longer deadline with a reason of N-13; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/extension-requests/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  // ARH-E1b: both kinds with the kind; the published lists keep their shape.
  "app/api/student/assignments/[assignmentId]/extension-requests-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  "app/api/teacher/assignments/[assignmentId]/extension-requests-v2/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  // ARH-E1b: the student withdraws an own open request of either kind; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/extension-requests/[requestId]/route.ts": {
    methods: ["DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  "app/api/teacher/assignments/[assignmentId]/extension-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  "app/api/teacher/assignments/[assignmentId]/extension-requests/[requestId]/decision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7630360698",
  },
  // NF-N-SKUPNO-SRV (Ductus#2064): the teacher's actions on hand-picked students or works of one
  // assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/deadline-extensions/some/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598043037",
  },
  "app/api/teacher/assignments/[assignmentId]/submission-ids/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/return-for-revision.ts",
  },
  "app/api/teacher/assignments/[assignmentId]/returns-for-revision/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598043037",
  },
  "app/api/teacher/assignments/[assignmentId]/comments-publish/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2064:issuecomment-7598043037",
  },
  // SRV-1306 (plan M10.3): legal holds of the institution; Ductus has no such route.
  "app/api/institution/legal-holds/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  "app/api/institution/legal-holds/[holdId]/release/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  // R-152: the withheld items of a legal hold; Ductus has no such route.
  "app/api/institution/legal-holds/[holdId]/withheld-items/route.ts": {
    methods: ["GET", "POST"],
    source: "ductura/.github:docs/plan/reprodukcija-i-editor/RED.jsonl#R-152",
  },
  // ARH-D2 (D-299): trash of drafts and deletion requests; Ductus has no such route.
  "app/api/student/works/[documentId]/trash/route.ts": {
    methods: ["POST"],
    source: "ductura/institution_server#1871",
  },
  "app/api/student/works/[documentId]/restore/route.ts": {
    methods: ["POST"],
    source: "ductura/institution_server#1871",
  },
  "app/api/student/trash/route.ts": {
    methods: ["GET"],
    source: "ductura/institution_server#1871",
  },
  "app/api/student/works/[documentId]/deletion-requests/route.ts": {
    methods: ["POST"],
    source: "ductura/institution_server#1871",
  },
  "app/api/student/deletion-requests/route.ts": {
    methods: ["GET"],
    source: "ductura/institution_server#1871",
  },
  "app/api/institution/deletion-requests/route.ts": {
    methods: ["GET"],
    source: "ductura/institution_server#1871",
  },
  "app/api/institution/deletion-requests/[requestId]/approve/route.ts": {
    methods: ["POST"],
    source: "ductura/institution_server#1871",
  },
  "app/api/institution/deletion-requests/[requestId]/reject/route.ts": {
    methods: ["POST"],
    source: "ductura/institution_server#1871",
  },
  // SRV-1308 (plan M10.5): the student data export through the registry office; Ductus has no such route.
  "app/api/institution/student-data-exports/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  // SRV-NF7-IZVOZ-STUDENT (Ductus#2055): the person and state of each export beside the list; Ductus has no such route.
  "app/api/institution/student-data-export-students/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2055",
  },
  "app/api/institution/student-data-exports/[exportId]/approve/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  // NF-S-IZVOZ-SVE-SRV: the person's own package of all their works; Ductus has no such route.
  "app/api/student/data-exports/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/student/data-export/[token]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052",
  },
  // POST-SRV-MOJI-PODACI (Daniel 12. 12. 2026., settings and sounds): the download of the caller's
  // own data for every role; Ductus has no such route.
  "app/api/profile/my-data-exports/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  "app/api/profile/my-data-export/[token]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071",
  },
  // SRV-1903 (P-D3): withdrawal of a submission and the history; Ductus has no such route.
  "app/api/student/assignments/[assignmentId]/submission/withdrawal/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
  },
  "app/api/student/assignments/[assignmentId]/submission/history/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history-v2/route.ts":
    {
      methods: ["GET"],
      source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
    },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history-v3/route.ts":
    {
      methods: ["GET"],
      source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
    },
  "app/api/teacher/assignments/[assignmentId]/submission-withdrawal/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064494920",
  },
  // SRV-1904 (P-D4): copying an assignment; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/copy/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7064495167",
  },
  // FUN-KOPIJA-SRV: copying the assignments of a course; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/assignments-copy/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7277908663",
  },
  // NAS-KOLEGIJ-SRV: a teacher opens a course as a fallback; the administrator keeps or merges it.
  "app/api/teacher/course-openings/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7293943910",
  },
  "app/api/institution/admin/course-openings/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7293943910",
  },
  "app/api/institution/admin/course-openings/[courseId]/resolution/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2063:issuecomment-7293943910",
  },
  // NF-A-NOVA-GODINA-SRV: the opening of an academic year, previewed and confirmed.
  "app/api/institution/admin/year-openings/preview/route.ts": {
    methods: ["POST"],
    source: "NF-A-NOVA-GODINA-SRV",
  },
  "app/api/institution/admin/year-openings/route.ts": {
    methods: ["POST"],
    source: "NF-A-NOVA-GODINA-SRV",
  },
  // ARH-D4 (plan ARHITEKTURA-ULOGA, O8): an administrator hands a course to another teacher.
  "app/api/institution/admin/courses/[courseId]/handover/route.ts": {
    methods: ["POST"],
    source: "ductura/.github#232",
  },
  // FAK-15-SRV: an administrator reads and sets which faculty (unit) runs a course.
  "app/api/institution/admin/course-units/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2080",
  },
  "app/api/institution/admin/courses/[courseId]/unit/route.ts": {
    methods: ["PUT"],
    source: "danielrisavi77-create/Ductus#2080",
  },
  // RITAM-ROK-SRV: an administrator switches the rhythm of typing per faculty (unit).
  "app/api/institution/admin/input-rhythm/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2077",
  },
  // FAK-10-SRV: an administrator publishes what each faculty (unit) writes about AI.
  "app/api/institution/admin/ai-records/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2086",
  },
  "app/api/institution/admin/ai-records/check/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2086",
  },
  // SRV-1109 (Val 11, N-18, C-16, D-286): the Merlin roster and its CSV; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/merlin/roster/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7048729191",
  },
  "app/api/teacher/assignments/[assignmentId]/merlin/csv/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7048729191",
  },
  // SRV-1110 (Val 11, N-18, C-16, D4): the Merlin package and its download; Ductus has no such route.
  "app/api/teacher/assignments/[assignmentId]/merlin/packages/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7049370945",
  },
  "app/api/teacher/assignments/[assignmentId]/merlin/packages/[packageId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7049370945",
  },
  "app/api/student/assignments/[assignmentId]/declaration/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060488877",
  },
  "app/api/student/assignments/[assignmentId]/declaration-attachments/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2052:issuecomment-7060488877",
  },
  "app/api/student/assignments/[assignmentId]/declaration-conversations/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7196164922",
  },
  "app/api/student/assignments/[assignmentId]/declaration-v2/route.ts": {
    methods: ["GET", "PUT"],
    source:
      "danielrisavi77-create/Ductus#2059:issuecomment-7205790506 (F4-PRE-R02-SRV, F4-PRE-R06-SRV)",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v2/route.ts": {
    methods: ["GET"],
    source:
      "danielrisavi77-create/Ductus#2059:issuecomment-7205790506 (F4-PRE-R02-SRV, F4-PRE-R06-SRV)",
  },
  "app/api/student/assignments/[assignmentId]/declaration-v3/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7214299921 (AI-RECORDED-5000)",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v3/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2059:issuecomment-7214299921 (AI-RECORDED-5000)",
  },
  "app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v4/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2077 (ARH-S8c)",
  },
  "app/api/teacher/assignments/[assignmentId]/merlin/packages/[packageId]/download/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2051:issuecomment-7049370945",
  },
  // SRV-ADMIN-2 (NF-7 OA-10): the administrator's import of a course's students; Ductus has no such route.
  "app/api/institution/admin/courses/[courseId]/roster-imports/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116133893",
  },
  "app/api/institution/admin/roster-imports/[importId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2055:issuecomment-7116133893",
  },
  // NF-A-UVOZ-NASTAVNIKA-SRV: the administrator's import of the institution's teachers; Ductus has no such route.
  "app/api/institution/admin/teacher-imports/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667523589",
  },
  "app/api/institution/admin/teacher-imports/[importId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667523589",
  },
  "app/api/institution/admin/teacher-imports/[importId]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667523589",
  },
  // SRV-V22-ISVU-POPIS (val 22): the trial ISVU source's courses and the preview of a course's students; Ductus has no such route.
  "app/api/institution/admin/isvu/courses/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7183812139",
  },
  "app/api/institution/admin/courses/[courseId]/isvu-roster-imports/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2058:issuecomment-7183812139",
  },
  // NF-N-ISVU-OCJ-SRV: a course teacher's grade export to the trial ISVU source; Ductus has no such route.
  "app/api/teacher/courses/[courseId]/isvu-grades/preview/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7640875013",
  },
  "app/api/teacher/courses/[courseId]/isvu-grades/[exportId]/confirm/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7640875013",
  },
  // DAN-843-1: Ductus has no operator route; the rows are those of the
  // function public.operator_log of this repository (S-1K.5-a, DAN-835-1).
  "app/api/ops/events/route.ts": {
    methods: ["GET"],
    source: "ductura/server@ae3bf3c:db/logs/migrations/20261116190000_operator_log.sql",
  },
  // SRV-GDOCS (Graditelj, Ductus#2071 c.7627669847): whether import from and export to Google Docs is on; Ductus has no such route.
  "app/api/gdocs/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // SRV-GDOCS (Ductus#2071 c.7627669847): start the delegated access to Google Drive not bound to one work; Ductus has no such route.
  "app/api/gdocs/connect/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // SRV-GDOCS (Ductus#2071 c.7627669847): save a version of a work as a Google document; Ductus has no such route.
  "app/api/works/[documentId]/gdocs-export/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // SRV-PREDANO-4 (LAB-EDITOR, Ductus#2071 c.7667121802): the mentor's closing review of a
  // submitted work, its draft and its publication; Ductus has no such route.
  "app/api/teacher/works/[documentId]/conclusion/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  // ARH-C1: the same action, bound to the submission the teacher saw.
  "app/api/teacher/works/[documentId]/conclusion/submission/route.ts": {
    methods: ["PUT"],
    source: "server/contracts/routes/work-conclusion.ts",
  },
  "app/api/teacher/works/[documentId]/conclusion/publish/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  "app/api/teacher/works/[documentId]/conclusion/publish/submission/route.ts": {
    methods: ["POST"],
    source: "server/contracts/routes/work-conclusion.ts",
  },
  "app/api/works/[documentId]/conclusion/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  // SRV-PREDANO-6 (LAB-EDITOR, Ductus#2071 c.7667436658): the same review with a locked draft,
  // an idempotent publication of an immutable package and an export of the published fields.
  "app/api/teacher/works/[documentId]/conclusion/draft/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/conclusion/packages/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/conclusion/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/works/[documentId]/conclusion/export/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  // SRV-PUSH (Graditelj, Ductus#2071 c.7627669847): whether Web Push is on and the key to subscribe with; Ductus has no such route.
  "app/api/push/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // SRV-PUSH (Ductus#2071 c.7627669847): add, renew or drop the caller's push subscription of a browser; Ductus has no such route.
  "app/api/push/subscription/route.ts": {
    methods: ["PUT", "DELETE"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // SRV-PUSH (Ductus#2071 c.7627669847): the caller's three push switches; Ductus has no such route.
  "app/api/push/preferences/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7627669847",
  },
  // NF-N-PRIGOVOR-SRV (Ductus#2071): the student's objection to a published assessment, the
  // teacher's answer, their notifications and the administrator's trail; Ductus has no such route.
  "app/api/works/[documentId]/assessment-objections/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071 (NF-N-PRIGOVOR-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/teacher/assignments/[assignmentId]/assessment-objections/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (NF-N-PRIGOVOR-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/teacher/assignments/[assignmentId]/assessment-objections/[objectionId]/answer/route.ts":
    {
      methods: ["POST"],
      source: "danielrisavi77-create/Ductus#2071 (NF-N-PRIGOVOR-SRV, orchestrator 6 Dec 2026)",
    },
  "app/api/notifications/assessment-objections/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (NF-N-PRIGOVOR-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/institution/assessment-objection-trail/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (NF-N-PRIGOVOR-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/notifications/retention-warnings/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (NF-S-ROK-BRISANJA-SRV, orchestrator 12 Dec 2026)",
  },
  "app/api/notifications/deadline-requests/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074:issuecomment-7670227762 (NF-S-PRODULJ-OBAV)",
  }, // SRV-PREDANO-3 (LAB-EDITOR proposal, orchestrator 13 Dec 2026): the mentor's reading
  // progress on a work; no Ductus route.
  "app/api/teacher/works/[documentId]/reading-progress/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  // SRV-PREDANO-7 (LAB-EDITOR proposal, orchestrator 13 Dec 2026): an earlier submitted version
  // and the teacher's reading progress per version; no Ductus route.
  "app/api/teacher/works/[documentId]/submission-versions/[revision]/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/submission-versions/[revision]/reading-progress/route.ts": {
    methods: ["GET", "PUT"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  // SRV-PREDANO-8 (LAB-EDITOR c.7667436658 item 4, NAST-1; Ductus#2074): the teacher's
  // confirmation of a consultation record and the download of the confirmed minutes.
  "app/api/teacher/works/[documentId]/consultation-records/[recordId]/confirmation/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/consultation-record-confirmations/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/teacher/works/[documentId]/consultation-records/[recordId]/minutes/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667436658",
  },
  "app/api/notifications/institution-announcements/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071 (NF-A-OBAVIJEST-SRV, orchestrator 6 Dec 2026)",
  },
  "app/api/institution/admin/announcements/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071 (NF-A-OBAVIJEST-SRV, orchestrator 6 Dec 2026)",
  },
  // POST-SRV-SAZETAK (Daniel 12 Dec 2026, settings and sounds): the digest of the caller's
  // notifications; no Ductus route.
  "app/api/notifications/digest/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2074 (POST-SRV-SAZETAK, Daniel 12 Dec 2026)",
  },
  // SRV-ED-1 (Ductus#2071 c.7666470362): the teacher editor's server state; Ductus has no such routes.
  "app/api/teacher/comment-bank-usage/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7666470362",
  },
  "app/api/teacher/comment-bank/[entryId]/uses/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7666470362",
  },
  "app/api/works/[documentId]/revision-plans/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7666470362",
  },
  "app/api/works/[documentId]/revision-plans/[planId]/items/[itemId]/steps/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7666470362",
  },
  // SRV-PREDANO-2 (LAB-EDITOR c.7667121802, orchestrator 13 Dec 2026): the mentor's own questions for the defence; Ductus has no such route.
  "app/api/teacher/works/[documentId]/defence-questions/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7667121802",
  },
  // SRV-PLAN-DORADE (Lab-editor proposal c.7660784257 B.8, NALOG c.7669314098): the revision plan
  // with marked comments and the student's review request; Ductus has no such routes.
  "app/api/works/[documentId]/marked-revision-plans/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7669314098",
  },
  "app/api/works/[documentId]/revision-plan-marks/route.ts": {
    methods: ["GET"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7669314098",
  },
  "app/api/works/[documentId]/revision-plans/[planId]/review/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2071:issuecomment-7669314098",
  },
  // PRISTUP-ODLAZAK-SRV: a person leaves the institution; no Ductus route.
  "app/api/institution/admin/people/[userId]/offboarding/route.ts": {
    methods: ["POST"],
    source: "danielrisavi77-create/Ductus#2074 (PRISTUP-ODLAZAK-SRV)",
  },
  // PRISTUP-ROK-SRV: the end date of a role; no Ductus route.
  "app/api/institution/admin/people/[userId]/roles/[role]/expiry/route.ts": {
    methods: ["GET", "POST"],
    source: "danielrisavi77-create/Ductus#2074 (PRISTUP-ROK-SRV)",
  },
  // NAS-ROK-1-SRV: the roles that end soon and the work of people without a role; no Ductus route.
  "app/api/institution/admin/role-expiries/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server (NAS-ROK-1-SRV)",
  },
  "app/api/institution/admin/work-without-role/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server (NAS-ROK-1-SRV)",
  },
  // IDN-1-SRV: the institution confirms a student's study status; no Ductus route.
  "app/api/institution/admin/people/[userId]/study-status/route.ts": {
    methods: ["GET", "POST"],
    source: "ductura/.github#297 (IDN-1-SRV)",
  },
  // FAK-16-SRV: a student's studies at the faculties of one institution; no Ductus route.
  "app/api/institution/admin/people/[userId]/unit-studies/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server (FAK-16-SRV)",
  },
  "app/api/institution/admin/people/[userId]/unit-studies/[unitId]/route.ts": {
    methods: ["PUT"],
    source: "ductura/Institution_server (FAK-16-SRV)",
  },
  "app/api/student/studies/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server (FAK-16-SRV)",
  },
  "app/api/student/studies/[unitId]/mentorship-requests/route.ts": {
    methods: ["POST"],
    source: "ductura/Institution_server (FAK-16-SRV)",
  },
  "app/api/teacher/mentorship-request-units/route.ts": {
    methods: ["GET"],
    source: "ductura/Institution_server (FAK-16-SRV)",
  },
  // ARH-D3 (D-301): the institution's legal addendum; no Ductus route.
  "app/api/institution/legal-addendum/route.ts": {
    methods: ["GET", "POST"],
    source: "ductura/.github#232 (ARH-D3)",
  },
  "app/api/institution/legal-addendum/proposals/route.ts": {
    methods: ["GET"],
    source: "ductura/.github#232 (ARH-D3)",
  },
  "app/api/institution/legal-addendum/[id]/decision/route.ts": {
    methods: ["POST"],
    source: "ductura/.github#232 (ARH-D3)",
  },
  // ARH-D1: the administrator appoints administrators and network engineers (D-297); no Ductus route.
  "app/api/institution/admin/appointments/route.ts": { methods: ["GET"], source: WEBAUTHN_SOURCE },
  "app/api/institution/admin/people/[userId]/admin-appointment/route.ts": {
    methods: ["POST"],
    source: WEBAUTHN_SOURCE,
  },
  "app/api/institution/admin/people/[userId]/network-engineer-appointment/route.ts": {
    methods: ["POST"],
    source: WEBAUTHN_SOURCE,
  },
  "app/api/institution/admin/people/[userId]/network-engineer-revocation/route.ts": {
    methods: ["POST"],
    source: WEBAUTHN_SOURCE,
  },
};

/**
 * Routes with a contract and no handler on this server yet ("ugovoreno, nije
 * implementirano"; DAN-803, c.6905207008 t. 0.1): clients build against the
 * fake server. This list may only shrink: an id leaves it when its handler is
 * mounted (tests/contracts/contract-only.test.ts). Every contract route that
 * server/server.ts does not mount must be here (tests/contracts/ops-events-step-8.test.ts).
 */
export const CONTRACT_ONLY: readonly string[] = [
  // RAD-PROFIL (ED-OGL-2): institution.work_profile is in the database, no handler reads it yet.
  "student.work-profile.get",
  "student.work-profile.patch",
  "teacher.work-profile.get",
  // RAZ-4-ULOGE-UGOVOR-SRV: the handler follows with RAZ-4-ULOGE-SRV.
  "work.sentence-roles.get",
  // HR-1: the handler follows with HR-4, switched off until the DPIA is done.
  "sources.hrcak-search.post",
  // ED-POB-161-SRV: the contract alone; the handler follows with the export for printing.
  "work.export-pdf-print.get",
];

/**
 * Inventory files whose contracts follow in the next PR (DAN-736, part 2). This
 * list may only shrink: a file moves out of it when its contract lands.
 */
export const PENDING: readonly string[] = [];
