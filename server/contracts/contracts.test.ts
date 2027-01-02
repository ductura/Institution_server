import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { generate, OUT_DIR, toPosix } from "../../scripts/index.ts";
import { checkInventory, checkRoute, pathOf } from "./check.ts";
import { createClient, validateInput } from "./generated/index.ts";
import { FALLBACK, ROUTES, defineRoute, error, type RouteContract } from "./index.ts";
import { INVENTORY, PENDING, SERVER_SOURCES } from "./inventory.ts";

// An import or export specifier. Not a quoted key or a word inside one: a
// property named "from" (a minute span) is data, not an import.
const IMPORT_RE = /(?<![\w"'.$])(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
const CONTRACTS_DIR = dirname(fileURLToPath(import.meta.url));
// Fixed here, not read from the contract, so the fallback cannot be moved to hide a route.
const FALLBACK_FILE = "app/api/[...path]/route.ts";

describe("generated = committed", () => {
  it("every generated file matches a fresh run, byte for byte, with no extra files", () => {
    const files = generate();
    const onDisk = readdirSync(OUT_DIR, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => toPosix(relative(OUT_DIR, join(entry.parentPath, entry.name))));
    expect(onDisk.sort()).toEqual(Object.keys(files).sort());
    for (const [name, content] of Object.entries(files)) {
      expect(readFileSync(join(OUT_DIR, name), "utf8"), name).toBe(content);
    }
  });

  it("is deterministic", () => {
    expect(generate()).toEqual(generate());
  });
});

describe("route inventory", () => {
  it("covers all 38 inventory files: contract, fallback or pending, never two of them", () => {
    expect(Object.keys(INVENTORY)).toHaveLength(38);
    expect(checkInventory(ROUTES, INVENTORY, PENDING, FALLBACK_FILE, SERVER_SOURCES)).toEqual([]);
  });

  it("the fallback is the catch-all file", () => {
    expect(FALLBACK.inventory).toBe(FALLBACK_FILE);
  });

  it("pending only shrinks: 28 files are left for part 2", () => {
    expect(PENDING.length).toBeLessThanOrEqual(28);
  });

  const extra = defineRoute({
    id: "made-up.route.get",
    method: "GET",
    path: "/api/v1/made-up/route",
    inventory: "app/api/made-up/route/route.ts",
    access: "anyone",
    summary: "not in the inventory",
    request: {},
    responses: [{ status: 200, description: "ok" }],
    errors: [],
  });

  it("a route outside the inventory fails", () => {
    expect(
      checkInventory([...ROUTES, extra], INVENTORY, PENDING, FALLBACK_FILE, SERVER_SOURCES),
    ).toEqual(["made-up.route.get: app/api/made-up/route/route.ts is not in the inventory"]);
  });

  it("a missing method, a contracted pending file and an unknown pending file fail", () => {
    const withoutHealth = ROUTES.filter((r) => r.id !== "platform.health.get");
    expect(
      checkInventory(withoutHealth, INVENTORY, PENDING, FALLBACK_FILE, SERVER_SOURCES),
    ).toEqual(["app/api/health/route.ts: methods none, inventory GET"]);
    const pending = [...PENDING, "app/api/health/route.ts", "app/api/nope/route.ts"];
    expect(checkInventory(ROUTES, INVENTORY, pending, FALLBACK_FILE, SERVER_SOURCES)).toEqual([
      "platform.health.get: app/api/health/route.ts is also pending",
      "app/api/nope/route.ts: pending but not in the inventory",
    ]);
  });

  it("a server source counts as a file: its methods must match, and it is not an inventory file", () => {
    const withoutStudent = ROUTES.filter((r) => r.id !== "student.assignments.get");
    expect(
      checkInventory(withoutStudent, INVENTORY, PENDING, FALLBACK_FILE, SERVER_SOURCES),
    ).toEqual(["app/api/student/assignments/route.ts: methods none, inventory GET"]);
    expect(checkInventory(ROUTES, INVENTORY, PENDING, FALLBACK_FILE)).toEqual([
      "ops.status.get: app/api/ops/status/route.ts is not in the inventory",
      "ops.backups.get: app/api/ops/backups/route.ts is not in the inventory",
      "ops.aps-sign-in.get: app/api/ops/aps-prijava/route.ts is not in the inventory",
      "ops.certificates.get: app/api/ops/certificates/route.ts is not in the inventory",
      "client.context.post: app/api/client-context/route.ts is not in the inventory",
      "client.error.post: app/api/client-error/route.ts is not in the inventory",
      "csp.reports.post: app/api/csp-reports/route.ts is not in the inventory",
      "csp.report-uri.post: app/api/csp-report-uri/route.ts is not in the inventory",
      "auth.webauthn-challenge.post: app/api/auth/webauthn/challenge/route.ts is not in the inventory",
      "auth.webauthn-registration.post: app/api/auth/webauthn/registration/route.ts is not in the inventory",
      "auth.webauthn-assertion.post: app/api/auth/webauthn/assertion/route.ts is not in the inventory",
      "auth.second-factor.get: app/api/auth/second-factor/route.ts is not in the inventory",
      "auth.totp-enrolment.post: app/api/auth/totp/enrolment/route.ts is not in the inventory",
      "auth.totp-enrolment-confirm.post: app/api/auth/totp/enrolment/confirm/route.ts is not in the inventory",
      "auth.totp-verify.post: app/api/auth/totp/verify/route.ts is not in the inventory",
      "auth.totp-recovery.post: app/api/auth/totp/recovery/route.ts is not in the inventory",
      "auth.totp-recovery-codes.post: app/api/auth/totp/recovery-codes/route.ts is not in the inventory",
      "profile.me.get: app/api/me/route.ts is not in the inventory",
      "me.pins.get: app/api/me/pins/route.ts is not in the inventory",
      "me.pins.put: app/api/me/pins/route.ts is not in the inventory",
      "me.profile-photo.get: app/api/me/profile-photo/route.ts is not in the inventory",
      "me.profile-photo-image.get: app/api/me/profile-photo/[hash]/route.ts is not in the inventory",
      "me.profile-photo.put: app/api/me/profile-photo/route.ts is not in the inventory",
      "me.profile-photo.delete: app/api/me/profile-photo/route.ts is not in the inventory",
      "profile.presence.get: app/api/profile/presence/route.ts is not in the inventory",
      "profile.presence.put: app/api/profile/presence/route.ts is not in the inventory",
      "profile.appearance.get: app/api/profile/appearance/route.ts is not in the inventory",
      "profile.appearance.put: app/api/profile/appearance/route.ts is not in the inventory",
      "profile.away.get: app/api/profile/away/route.ts is not in the inventory",
      "profile.away.put: app/api/profile/away/route.ts is not in the inventory",
      "profile.sessions.get: app/api/profile/sessions/route.ts is not in the inventory",
      "profile.session-close.post: app/api/profile/sessions/[sessionId]/close/route.ts is not in the inventory",
      "profile.sessions-close-others.post: app/api/profile/sessions/close-others/route.ts is not in the inventory",
      "profile.staff-affiliation.get: app/api/me/staff-affiliation/route.ts is not in the inventory",
      "profile.isvu-sync.get: app/api/me/isvu-sync/route.ts is not in the inventory",
      "evidence.commit-four.post: app/api/evidence/commit/v4/route.ts is not in the inventory",
      "evidence.commit-paste.post: app/api/evidence/commit/paste/route.ts is not in the inventory",
      "submission.submit-second.post: app/api/submission/v2/route.ts is not in the inventory",
      "submission.submit-third.post: app/api/submission/v3/route.ts is not in the inventory",
      "submission.submit-fourth.post: app/api/submission/v4/route.ts is not in the inventory",
      "evidence.replay-authors.post: app/api/evidence/replay-authors/route.ts is not in the inventory",
      "evidence.team-changes.post: app/api/evidence/team-changes/route.ts is not in the inventory",
      "student.assignments.get: app/api/student/assignments/route.ts is not in the inventory",
      "student.access-log.get: app/api/student/works/[documentId]/access-log/route.ts is not in the inventory",
      "student.assignment-work.get: app/api/student/assignment-work/route.ts is not in the inventory",
      "student.my-assignments.get: app/api/student/my-assignments/route.ts is not in the inventory",
      "student.assignment-progress.get: app/api/student/assignment-progress/route.ts is not in the inventory",
      "student.mentored-assignments.get: app/api/student/mentored-assignments/route.ts is not in the inventory",
      "student.notice-read.post: app/api/student/assignments/[assignmentId]/notice-read/route.ts is not in the inventory",
      "student.notice.get: app/api/student/assignments/[assignmentId]/notice/route.ts is not in the inventory",
      "student.submission.get: app/api/student/assignments/[assignmentId]/submission/route.ts is not in the inventory",
      "student.assignment-requirements.get: app/api/student/assignments/[assignmentId]/requirements/route.ts is not in the inventory",
      "student.assignment-profile-tools.get: app/api/student/assignments/[assignmentId]/profile-tools/route.ts is not in the inventory",
      "student.assignment-submissions.get: app/api/student/assignment-submissions/route.ts is not in the inventory",
      "student.submission-confirmation-code.get: app/api/student/assignments/[assignmentId]/submission/confirmation-code/route.ts is not in the inventory",
      "student.submission-unconfirmed-receipt.get: app/api/student/assignments/[assignmentId]/submission/unconfirmed-receipt/route.ts is not in the inventory",
      "student.submission-notes.get: app/api/student/assignments/[assignmentId]/submission-notes/route.ts is not in the inventory",
      "student.submission-notes.post: app/api/student/submission-notes/route.ts is not in the inventory",
      "student.source-self-reports.post: app/api/student/source-self-reports/route.ts is not in the inventory",
      "student.archive.get: app/api/student/archive/route.ts is not in the inventory",
      "student.work-sources.get: app/api/student/assignments/[assignmentId]/sources/route.ts is not in the inventory",
      "student.work-sources.put: app/api/student/assignments/[assignmentId]/sources/[sourceId]/route.ts is not in the inventory",
      "student.work-sources.delete: app/api/student/assignments/[assignmentId]/sources/[sourceId]/route.ts is not in the inventory",
      "student.work-source-records.get: app/api/student/assignments/[assignmentId]/source-records/route.ts is not in the inventory",
      "student.work-source-records.put: app/api/student/assignments/[assignmentId]/source-records/[sourceId]/route.ts is not in the inventory",
      "student.work-sources.check.post: app/api/student/assignments/[assignmentId]/sources/[sourceId]/check/route.ts is not in the inventory",
      "student.work-sources.existence.post: app/api/student/assignments/[assignmentId]/sources/[sourceId]/existence/route.ts is not in the inventory",
      "student.work-sources.import.post: app/api/student/assignments/[assignmentId]/bibliography/route.ts is not in the inventory",
      "student.work-source-records.import.post: app/api/student/assignments/[assignmentId]/bibliography-records/route.ts is not in the inventory",
      "student.work-sources.export.get: app/api/student/assignments/[assignmentId]/bibliography/route.ts is not in the inventory",
      "student.work-source-entries.get: app/api/student/assignments/[assignmentId]/source-entries/route.ts is not in the inventory",
      "student.work-source-entries.put: app/api/student/assignments/[assignmentId]/source-entries/[sourceId]/route.ts is not in the inventory",
      "student.work-source-entries.import.post: app/api/student/assignments/[assignmentId]/bibliography-entries/route.ts is not in the inventory",
      "work.source-notes.get: app/api/works/[id]/sources/[sourceId]/notes/route.ts is not in the inventory",
      "work.source-notes.post: app/api/works/[id]/sources/[sourceId]/notes/route.ts is not in the inventory",
      "work.source-notes.patch: app/api/works/[id]/sources/[sourceId]/notes/route.ts is not in the inventory",
      "work.source-notes.delete: app/api/works/[id]/sources/[sourceId]/notes/route.ts is not in the inventory",
      "work.source-checks.post: app/api/works/[documentId]/sources/[sourceId]/checks/route.ts is not in the inventory",
      "work.source-checks.get: app/api/works/[documentId]/source-checks/route.ts is not in the inventory",
      "work.source-annotations.get: app/api/works/[id]/sources/[sourceId]/annotations/route.ts is not in the inventory",
      "work.source-annotations.post: app/api/works/[id]/sources/[sourceId]/annotations/route.ts is not in the inventory",
      "work.source-annotations.patch: app/api/works/[id]/sources/[sourceId]/annotations/route.ts is not in the inventory",
      "work.source-annotations.delete: app/api/works/[id]/sources/[sourceId]/annotations/route.ts is not in the inventory",
      "work.attachments.post: app/api/student/assignments/[assignmentId]/attachments/route.ts is not in the inventory",
      "work.attachments.get: app/api/work-attachments/[attachmentId]/route.ts is not in the inventory",
      "work.attachments-svg.post: app/api/student/assignments/[assignmentId]/attachments/svg/route.ts is not in the inventory",
      "work.attachments-svg.get: app/api/work-attachments/[attachmentId]/svg/route.ts is not in the inventory",
      "work.attachments-usage.get: app/api/student/assignments/[assignmentId]/attachments/usage/route.ts is not in the inventory",
      "work.attachments-blurs.post: app/api/student/assignments/[assignmentId]/attachments/blurs/route.ts is not in the inventory",
      "work.attachments-blurs.get: app/api/student/assignments/[assignmentId]/attachments/blurs/route.ts is not in the inventory",
      "work.attachments-origins.get: app/api/student/assignments/[assignmentId]/attachments/origins/route.ts is not in the inventory",
      "student.source-proofs.get: app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/route.ts is not in the inventory",
      "student.source-proofs.post: app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/route.ts is not in the inventory",
      "student.source-proof-image.get: app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/[proofId]/image/route.ts is not in the inventory",
      "student.source-proof.delete: app/api/student/assignments/[assignmentId]/sources/[sourceId]/proofs/[proofId]/route.ts is not in the inventory",
      "student.text-check-config.get: app/api/student/assignments/[assignmentId]/text-check-config/route.ts is not in the inventory",
      "teacher.source-guidance.get: app/api/teacher/works/[documentId]/source-guidance/route.ts is not in the inventory",
      "teacher.source-guidance-records.get: app/api/teacher/works/[documentId]/source-guidance-records/route.ts is not in the inventory",
      "teacher.source-guidance-entries.get: app/api/teacher/works/[documentId]/source-guidance-entries/route.ts is not in the inventory",
      "teacher.source-recommendation.put: app/api/teacher/works/[documentId]/source-recommendations/[sourceId]/route.ts is not in the inventory",
      "teacher.source-recommendation.delete: app/api/teacher/works/[documentId]/source-recommendations/[sourceId]/route.ts is not in the inventory",
      "teacher.source-proof-request.put: app/api/teacher/works/[documentId]/sources/[sourceId]/proof-request/route.ts is not in the inventory",
      "teacher.source-proof-request.delete: app/api/teacher/works/[documentId]/sources/[sourceId]/proof-request/route.ts is not in the inventory",
      "teacher.literature-seen.put: app/api/teacher/works/[documentId]/literature-seen/route.ts is not in the inventory",
      "teacher.source-proofs.get: app/api/teacher/works/[documentId]/sources/[sourceId]/proofs/route.ts is not in the inventory",
      "teacher.source-proof-image.get: app/api/teacher/works/[documentId]/sources/[sourceId]/proofs/[proofId]/image/route.ts is not in the inventory",
      "teacher.course-literature.get: app/api/teacher/courses/[courseId]/required-literature/route.ts is not in the inventory",
      "teacher.course-literature.put: app/api/teacher/courses/[courseId]/required-literature/[sourceId]/route.ts is not in the inventory",
      "teacher.course-literature.delete: app/api/teacher/courses/[courseId]/required-literature/[sourceId]/route.ts is not in the inventory",
      "student.course-literature.get: app/api/student/courses/[courseId]/required-literature/route.ts is not in the inventory",
      "student.source-proof-requests.get: app/api/student/assignments/[assignmentId]/source-proof-requests/route.ts is not in the inventory",
      "teacher.work.get: app/api/teacher/works/[documentId]/route.ts is not in the inventory",
      "teacher.work-citation-style.get: app/api/teacher/works/[documentId]/citation-style/route.ts is not in the inventory",
      "teacher.work-citation-style-second.get: app/api/teacher/works/[documentId]/citation-style/v2/route.ts is not in the inventory",
      "teacher.work-submission-citation-styles.get: app/api/teacher/works/[documentId]/submissions/citation-styles/route.ts is not in the inventory",
      "teacher.work.submitted-version.get: app/api/teacher/works/[documentId]/submitted-versions/[revision]/route.ts is not in the inventory",
      "work.submitted-file.get: app/api/works/[documentId]/submitted-files/[fileHash]/route.ts is not in the inventory",
      "work.origin-composition.get: app/api/works/[documentId]/origin-composition/route.ts is not in the inventory",
      "work.origin-segments.get: app/api/works/[documentId]/origin-segments/route.ts is not in the inventory",
      "work.origin-segments.post: app/api/works/[documentId]/origin-segments/route.ts is not in the inventory",
      "work.origin-composition-second.get: app/api/works/[documentId]/origin-composition/v2/route.ts is not in the inventory",
      "work.origin-shares.get: app/api/works/[documentId]/origin-shares/route.ts is not in the inventory",
      "work.origin-changes.post: app/api/works/[documentId]/origin-changes/route.ts is not in the inventory",
      "work.origin-change-explanation.post: app/api/works/[documentId]/origin-changes/explanation/route.ts is not in the inventory",
      "work.assistant-match.get: app/api/works/[documentId]/assistant-match/route.ts is not in the inventory",
      "work.assistant-match.post: app/api/works/[documentId]/assistant-match/route.ts is not in the inventory",
      "work.assistant-match-explanation.post: app/api/works/[documentId]/assistant-match/explanation/route.ts is not in the inventory",
      "work.ai-transfer.post: app/api/works/[documentId]/ai-transfers/route.ts is not in the inventory",
      "work.ai-transfers.get: app/api/works/[documentId]/ai-transfers/route.ts is not in the inventory",
      "work.input-rhythm.post: app/api/works/[documentId]/input-rhythm/route.ts is not in the inventory",
      "work.input-rhythm.get: app/api/works/[documentId]/input-rhythm/route.ts is not in the inventory",
      "work.input-rhythm.delete: app/api/works/[documentId]/input-rhythm/route.ts is not in the inventory",
      "work.input-rhythm-setting.get: app/api/works/[documentId]/input-rhythm/setting/route.ts is not in the inventory",
      "teacher.input-rhythm.get: app/api/teacher/assignments/[assignmentId]/input-rhythm/route.ts is not in the inventory",
      "teacher.input-rhythm.put: app/api/teacher/assignments/[assignmentId]/input-rhythm/route.ts is not in the inventory",
      "teacher.input-rhythm.delete: app/api/teacher/assignments/[assignmentId]/input-rhythm/route.ts is not in the inventory",
      "teacher.course-input-rhythm.get: app/api/teacher/courses/[courseId]/input-rhythm/route.ts is not in the inventory",
      "teacher.course-input-rhythm.put: app/api/teacher/courses/[courseId]/input-rhythm/route.ts is not in the inventory",
      "teacher.course-analytics.get: app/api/teacher/courses/[courseId]/analytics/route.ts is not in the inventory",
      "teacher.course-analytics.put: app/api/teacher/courses/[courseId]/analytics/route.ts is not in the inventory",
      "student.assignment-analytics.get: app/api/student/assignments/[assignmentId]/analytics/route.ts is not in the inventory",
      "work.autotyper-flag.get: app/api/works/[documentId]/autotyper-flag/route.ts is not in the inventory",
      "work.review-flags.get: app/api/works/[documentId]/review-flags/route.ts is not in the inventory",
      "work.sentence-roles.get: app/api/works/[documentId]/sentence-roles/route.ts is not in the inventory",
      "teacher.declaration-required.get: app/api/teacher/assignments/[assignmentId]/declaration-required/route.ts is not in the inventory",
      "teacher.declaration-required.put: app/api/teacher/assignments/[assignmentId]/declaration-required/route.ts is not in the inventory",
      "teacher.assignment-profile-tools.get: app/api/teacher/assignments/[assignmentId]/profile-tools/route.ts is not in the inventory",
      "teacher.assignment-profile-tools.put: app/api/teacher/assignments/[assignmentId]/profile-tools/route.ts is not in the inventory",
      "teacher.declaration-question.get: app/api/teacher/assignments/[assignmentId]/declaration-question/route.ts is not in the inventory",
      "teacher.declaration-question.put: app/api/teacher/assignments/[assignmentId]/declaration-question/route.ts is not in the inventory",
      "student.accommodation.get: app/api/student/assignments/[assignmentId]/accommodation/route.ts is not in the inventory",
      "student.accommodation.put: app/api/student/assignments/[assignmentId]/accommodation/route.ts is not in the inventory",
      "student.accommodation-kinds.put: app/api/student/assignments/[assignmentId]/accommodation/kinds/route.ts is not in the inventory",
      "teacher.student-accommodation.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/accommodation/route.ts is not in the inventory",
      "institution.origin-thresholds.get: app/api/institution/origin-thresholds/route.ts is not in the inventory",
      "institution.origin-threshold.put: app/api/institution/origin-thresholds/[origin]/route.ts is not in the inventory",
      "institution.origin-threshold.delete: app/api/institution/origin-thresholds/[origin]/route.ts is not in the inventory",
      "work.origin-thresholds.get: app/api/works/[documentId]/origin-thresholds/route.ts is not in the inventory",
      "institution.origin-thresholds-second.get: app/api/institution/origin-thresholds-v2/route.ts is not in the inventory",
      "institution.origin-threshold-second.put: app/api/institution/origin-thresholds-v2/[origin]/route.ts is not in the inventory",
      "institution.origin-threshold-second.delete: app/api/institution/origin-thresholds-v2/[origin]/route.ts is not in the inventory",
      "work.origin-thresholds-second.get: app/api/works/[documentId]/origin-thresholds/v2/route.ts is not in the inventory",
      "teacher.course-origin-threshold-kinds.get: app/api/teacher/courses/[courseId]/origin-threshold-kinds/route.ts is not in the inventory",
      "teacher.course-origin-threshold-kinds.put: app/api/teacher/courses/[courseId]/origin-threshold-kinds/route.ts is not in the inventory",
      "institution.teacher-second-factor.get: app/api/institution/teacher-two-step/route.ts is not in the inventory",
      "institution.teacher-second-factor.put: app/api/institution/teacher-two-step/route.ts is not in the inventory",
      "institution.ai-levels.get: app/api/institution/ai-levels/route.ts is not in the inventory",
      "institution.ai-levels.post: app/api/institution/ai-levels/route.ts is not in the inventory",
      "institution.ai-level.put: app/api/institution/ai-levels/[key]/route.ts is not in the inventory",
      "institution.ai-level-retire.post: app/api/institution/ai-levels/[key]/retire/route.ts is not in the inventory",
      "teacher.working-criteria.get: app/api/teacher/works/[documentId]/working-criteria/route.ts is not in the inventory",
      "teacher.working-criterion.put: app/api/teacher/works/[documentId]/working-criteria/[criterionId]/route.ts is not in the inventory",
      "teacher.working-criterion-for-submission.put: app/api/teacher/works/[documentId]/working-criteria/[criterionId]/submission/route.ts is not in the inventory",
      "student.working-criteria.get: app/api/student/works/[documentId]/working-criteria/route.ts is not in the inventory",
      "teacher.private-notes.get: app/api/teacher/works/[documentId]/private-notes/route.ts is not in the inventory",
      "teacher.private-notes.put: app/api/teacher/works/[documentId]/private-notes/route.ts is not in the inventory",
      "teacher.text-notes.get: app/api/teacher/works/[documentId]/revisions/[revision]/text-notes/route.ts is not in the inventory",
      "teacher.text-notes.post: app/api/teacher/works/[documentId]/revisions/[revision]/text-notes/route.ts is not in the inventory",
      "teacher.text-note.patch: app/api/teacher/works/[documentId]/text-notes/[noteId]/route.ts is not in the inventory",
      "teacher.text-note.delete: app/api/teacher/works/[documentId]/text-notes/[noteId]/route.ts is not in the inventory",
      "student.text-notes.get: app/api/student/works/[documentId]/revisions/[revision]/text-notes/route.ts is not in the inventory",
      "teacher.studio.get: app/api/teacher/works/[documentId]/studio/route.ts is not in the inventory",
      "teacher.studio.put: app/api/teacher/works/[documentId]/studio/route.ts is not in the inventory",
      "student.studio.get: app/api/works/[documentId]/studio/route.ts is not in the inventory",
      "student.studio.put: app/api/works/[documentId]/studio/route.ts is not in the inventory",
      "work.studio-exchange.get: app/api/works/[documentId]/studio-exchange/[lane]/route.ts is not in the inventory",
      "work.studio-exchange.post: app/api/works/[documentId]/studio-exchange/[lane]/route.ts is not in the inventory",
      "work.studio-assessments.get: app/api/works/[documentId]/studio-assessments/route.ts is not in the inventory",
      "work.studio-assessments.post: app/api/works/[documentId]/studio-assessments/route.ts is not in the inventory",
      "work.defence.get: app/api/works/[documentId]/defence/route.ts is not in the inventory",
      "teacher.defence.post: app/api/teacher/works/[documentId]/defence/route.ts is not in the inventory",
      "student.defence.post: app/api/student/works/[documentId]/defence/route.ts is not in the inventory",
      "work.prep.get: app/api/works/[documentId]/prep/route.ts is not in the inventory",
      "teacher.prep.post: app/api/teacher/works/[documentId]/prep/route.ts is not in the inventory",
      "student.prep.post: app/api/student/works/[documentId]/prep/route.ts is not in the inventory",
      "teacher.two-mentors.get: app/api/teacher/works/[documentId]/two-mentors/route.ts is not in the inventory",
      "teacher.two-mentors.post: app/api/teacher/works/[documentId]/two-mentors/route.ts is not in the inventory",
      "work.reading-notes.get: app/api/works/[documentId]/reading-notes/route.ts is not in the inventory",
      "teacher.reading-note.post: app/api/teacher/works/[documentId]/reading-notes/route.ts is not in the inventory",
      "work.agreements.get: app/api/works/[documentId]/agreements/route.ts is not in the inventory",
      "teacher.agreement.post: app/api/teacher/works/[documentId]/agreements/route.ts is not in the inventory",
      "student.agreement.post: app/api/student/works/[documentId]/agreements/route.ts is not in the inventory",
      "teacher.group-guides.get: app/api/teacher/assignments/[assignmentId]/group-guides/route.ts is not in the inventory",
      "teacher.group-guides.post: app/api/teacher/assignments/[assignmentId]/group-guides/route.ts is not in the inventory",
      "student.group-guides.get: app/api/student/assignments/[assignmentId]/group-guides/route.ts is not in the inventory",
      "student.group-guide-step.post: app/api/student/assignments/[assignmentId]/group-guides/[guideId]/steps/route.ts is not in the inventory",
      "teacher.assignment-rubric.get: app/api/teacher/assignments/[assignmentId]/rubric/route.ts is not in the inventory",
      "teacher.assignment-rubric.put: app/api/teacher/assignments/[assignmentId]/rubric/route.ts is not in the inventory",
      "student.assignment-rubric.get: app/api/student/assignments/[assignmentId]/rubric/route.ts is not in the inventory",
      "teacher.assignment-rubric-scale.get: app/api/teacher/assignments/[assignmentId]/rubric/scale/route.ts is not in the inventory",
      "student.assignment-rubric-scale.get: app/api/student/assignments/[assignmentId]/rubric/scale/route.ts is not in the inventory",
      "teacher.assignment-rubric-stats.get: app/api/teacher/assignments/[assignmentId]/rubric/stats/route.ts is not in the inventory",
      "teacher.assignment-rubric-changes.get: app/api/teacher/assignments/[assignmentId]/rubric/changes/route.ts is not in the inventory",
      "student.assignment-rubric-changes.get: app/api/student/assignments/[assignmentId]/rubric/changes/route.ts is not in the inventory",
      "teacher.assignment-rubric-variants.get: app/api/teacher/assignments/[assignmentId]/rubric/variants/route.ts is not in the inventory",
      "teacher.assignment-rubric-language.put: app/api/teacher/assignments/[assignmentId]/rubric/language/route.ts is not in the inventory",
      "teacher.assignment-rubric-variant.put: app/api/teacher/assignments/[assignmentId]/rubric/variants/route.ts is not in the inventory",
      "teacher.assignment-rubric-variant-confirmation.post: app/api/teacher/assignments/[assignmentId]/rubric/variants/confirmation/route.ts is not in the inventory",
      "student.assignment-rubric-variants.get: app/api/student/assignments/[assignmentId]/rubric/variants/route.ts is not in the inventory",
      "student.assignment-writing-pace.get: app/api/student/assignments/[assignmentId]/writing-pace/route.ts is not in the inventory",
      "student.assignment-plan.get: app/api/student/assignments/[assignmentId]/plan/route.ts is not in the inventory",
      "student.assignment-plan.put: app/api/student/assignments/[assignmentId]/plan/route.ts is not in the inventory",
      "student.assignment-plan-suggestion.get: app/api/student/assignments/[assignmentId]/plan/suggestion/route.ts is not in the inventory",
      "teacher.assignment-milestones.get: app/api/teacher/assignments/[assignmentId]/milestones/route.ts is not in the inventory",
      "teacher.assignment-milestones.put: app/api/teacher/assignments/[assignmentId]/milestones/route.ts is not in the inventory",
      "teacher.assignment-code-tests.get: app/api/teacher/assignments/[assignmentId]/code-tests/route.ts is not in the inventory",
      "teacher.assignment-code-tests.put: app/api/teacher/assignments/[assignmentId]/code-tests/route.ts is not in the inventory",
      "student.assignment-code-tests.get: app/api/student/assignments/[assignmentId]/code-tests/route.ts is not in the inventory",
      "teacher.questionnaires.get: app/api/teacher/courses/[courseId]/questionnaires/route.ts is not in the inventory",
      "teacher.questionnaires.post: app/api/teacher/courses/[courseId]/questionnaires/route.ts is not in the inventory",
      "teacher.questionnaire.get: app/api/teacher/questionnaires/[id]/route.ts is not in the inventory",
      "teacher.questionnaire.patch: app/api/teacher/questionnaires/[id]/route.ts is not in the inventory",
      "teacher.questionnaire-state.post: app/api/teacher/questionnaires/[id]/state/route.ts is not in the inventory",
      "work.revision-due.get: app/api/works/[documentId]/revision-due/route.ts is not in the inventory",
      "work.retention.get: app/api/works/[documentId]/retention/route.ts is not in the inventory",
      "teacher.work-rubric.get: app/api/teacher/works/[documentId]/rubric/route.ts is not in the inventory",
      "teacher.work-rubric-mark.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/route.ts is not in the inventory",
      "teacher.work-rubric-mark-for-submission.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/submission/route.ts is not in the inventory",
      "teacher.work-rubric-mark-for-draft.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/draft/route.ts is not in the inventory",
      "teacher.exercise-rubric-publication.put: app/api/teacher/works/[documentId]/rubric-publication/route.ts is not in the inventory",
      "student.exercise-rubric-publication.get: app/api/works/[documentId]/rubric-publication/route.ts is not in the inventory",
      "teacher.exercise-rubric-definition.get: app/api/teacher/works/[documentId]/rubric-publication/definition/route.ts is not in the inventory",
      "teacher.assessment-publication.post: app/api/teacher/works/[documentId]/assessment-publication/route.ts is not in the inventory",
      "teacher.assessment-publications.post: app/api/teacher/assignments/[assignmentId]/assessment-publications/route.ts is not in the inventory",
      "student.assessment-publication.get: app/api/works/[documentId]/assessment-publication/route.ts is not in the inventory",
      "teacher.work-grade.get: app/api/teacher/works/[documentId]/grade/route.ts is not in the inventory",
      "teacher.work-grade.put: app/api/teacher/works/[documentId]/grade/route.ts is not in the inventory",
      "student.work-grade.get: app/api/works/[documentId]/grade/route.ts is not in the inventory",
      "teacher.course-work-grades.get: app/api/teacher/courses/[courseId]/work-grades/route.ts is not in the inventory",
      "teacher.work-rubric-aids.get: app/api/teacher/works/[documentId]/rubric-aids/route.ts is not in the inventory",
      "teacher.work-rubric-passages.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/route.ts is not in the inventory",
      "teacher.work-rubric-passages-for-submission.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/route.ts is not in the inventory",
      "teacher.work-rubric-passages-for-version.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/version/route.ts is not in the inventory",
      "teacher.work-rubric-examples.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/route.ts is not in the inventory",
      "teacher.work-rubric-examples-for-submission.put: app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/submission/route.ts is not in the inventory",
      "teacher.change-criteria.get: app/api/teacher/works/[documentId]/change-criteria/route.ts is not in the inventory",
      "teacher.change-criterion.put: app/api/teacher/works/[documentId]/change-criteria/route.ts is not in the inventory",
      "course.aggregate.get: app/api/courses/[id]/aggregate/route.ts is not in the inventory",
      "ops.pilot-metrics.get: app/api/ops/pilot-metrics/route.ts is not in the inventory",
      "institution.usage-metrics.get: app/api/institution/usage-metrics/route.ts is not in the inventory",
      "institution.mentor-workload.get: app/api/institution/mentor-workload/route.ts is not in the inventory",
      "institution.reports-export.get: app/api/institution/reports/export/route.ts is not in the inventory",
      "ops.institution-usage.get: app/api/ops/institutions/[institutionSlug]/usage/route.ts is not in the inventory",
      "ops.sessions-live.get: app/api/ops/sessions/live/route.ts is not in the inventory",
      "institution.sessions-live.get: app/api/institution/sessions/live/route.ts is not in the inventory",
      "platform.app-state.get: app/api/app-state/route.ts is not in the inventory",
      "ops.app-state.get: app/api/ops/app-state/route.ts is not in the inventory",
      "ops.app-state.put: app/api/ops/app-state/route.ts is not in the inventory",
      "gdocs.status.get: app/api/gdocs/route.ts is not in the inventory",
      "gdocs.connect.post: app/api/gdocs/connect/route.ts is not in the inventory",
      "work.gdocs-export.post: app/api/works/[documentId]/gdocs-export/route.ts is not in the inventory",
      "push.status.get: app/api/push/route.ts is not in the inventory",
      "push.subscription.put: app/api/push/subscription/route.ts is not in the inventory",
      "push.subscription.delete: app/api/push/subscription/route.ts is not in the inventory",
      "push.preferences.get: app/api/push/preferences/route.ts is not in the inventory",
      "push.preferences.put: app/api/push/preferences/route.ts is not in the inventory",
      "teacher.comment-bank-usage.get: app/api/teacher/comment-bank-usage/route.ts is not in the inventory",
      "teacher.comment-bank-use.post: app/api/teacher/comment-bank/[entryId]/uses/route.ts is not in the inventory",
      "work.revision-plans.get: app/api/works/[documentId]/revision-plans/route.ts is not in the inventory",
      "work.revision-plans.post: app/api/works/[documentId]/revision-plans/route.ts is not in the inventory",
      "work.revision-plan-steps.post: app/api/works/[documentId]/revision-plans/[planId]/items/[itemId]/steps/route.ts is not in the inventory",
      // SRV-PREDANO-4: the mentor's closing review of a submitted work.
      "teacher.work-conclusion.get: app/api/teacher/works/[documentId]/conclusion/route.ts is not in the inventory",
      "teacher.work-conclusion.put: app/api/teacher/works/[documentId]/conclusion/route.ts is not in the inventory",
      "teacher.work-conclusion-for-submission.put: app/api/teacher/works/[documentId]/conclusion/submission/route.ts is not in the inventory",
      "teacher.work-conclusion-publish.post: app/api/teacher/works/[documentId]/conclusion/publish/route.ts is not in the inventory",
      "teacher.work-conclusion-publish-for-submission.post: app/api/teacher/works/[documentId]/conclusion/publish/submission/route.ts is not in the inventory",
      "student.work-conclusion.get: app/api/works/[documentId]/conclusion/route.ts is not in the inventory",
      // SRV-PREDANO-6: the locked draft, the package and the export of the published fields.
      "teacher.work-conclusion-draft.get: app/api/teacher/works/[documentId]/conclusion/draft/route.ts is not in the inventory",
      "teacher.work-conclusion-draft.put: app/api/teacher/works/[documentId]/conclusion/draft/route.ts is not in the inventory",
      "teacher.work-conclusion-packages.post: app/api/teacher/works/[documentId]/conclusion/packages/route.ts is not in the inventory",
      "teacher.work-conclusion-export.get: app/api/teacher/works/[documentId]/conclusion/export/route.ts is not in the inventory",
      "student.work-conclusion-export.get: app/api/works/[documentId]/conclusion/export/route.ts is not in the inventory",
      "work.marked-revision-plans.post: app/api/works/[documentId]/marked-revision-plans/route.ts is not in the inventory",
      "work.revision-plan-marks.get: app/api/works/[documentId]/revision-plan-marks/route.ts is not in the inventory",
      "work.revision-plan-review.post: app/api/works/[documentId]/revision-plans/[planId]/review/route.ts is not in the inventory",
      "ops.action-log.get: app/api/ops/action-log/route.ts is not in the inventory",
      "institution.action-log.get: app/api/institution/action-log/route.ts is not in the inventory",
      "teacher.course-action-log.get: app/api/teacher/courses/[courseId]/action-log/route.ts is not in the inventory",
      "student.action-log.get: app/api/student/action-log/route.ts is not in the inventory",
      "institution.action-log-export.get: app/api/institution/action-log/export/route.ts is not in the inventory",
      "institution.retention.get: app/api/institution/retention/route.ts is not in the inventory",
      "institution.config.get: app/api/institution/config/route.ts is not in the inventory",
      "institution.config-versions.post: app/api/institution/config/versions/route.ts is not in the inventory",
      "institution.branding.get: app/api/institution/branding/route.ts is not in the inventory",
      "institution.branding-logo.get: app/api/institution/branding/logo/[hash]/route.ts is not in the inventory",
      "institution.branding.put: app/api/institution/branding/route.ts is not in the inventory",
      "ops.institution-branding.put: app/api/ops/institutions/[slug]/branding/route.ts is not in the inventory",
      "ops.institutions.get: app/api/ops/institutions/route.ts is not in the inventory",
      "ops.institutions.post: app/api/ops/institutions/route.ts is not in the inventory",
      "ops.institution-administrators.post: app/api/ops/institutions/[slug]/administrators/route.ts is not in the inventory",
      "institution.onboarding.get: app/api/institution/onboarding/route.ts is not in the inventory",
      "work.access.get: app/api/works/[documentId]/access/route.ts is not in the inventory",
      "institution.work-access.get: app/api/institution/work-access/route.ts is not in the inventory",
      "institution.access-list.get: app/api/institution/access-list/route.ts is not in the inventory",
      "institution.access-list-export.get: app/api/institution/access-list/export/route.ts is not in the inventory",
      "institution.users.get: app/api/institution/users/route.ts is not in the inventory",
      "institution.users-search.get: app/api/institution/users/search/route.ts is not in the inventory",
      "teacher.deadline-extensions.get: app/api/teacher/assignments/[assignmentId]/deadline-extensions/route.ts is not in the inventory",
      "teacher.deadline-extension.post: app/api/teacher/assignments/[assignmentId]/deadline-extensions/route.ts is not in the inventory",
      "student.deadline-history.get: app/api/student/assignments/[assignmentId]/deadline-extensions/route.ts is not in the inventory",
      "teacher.late-exceptions.get: app/api/teacher/assignments/[assignmentId]/late-submission-exceptions/route.ts is not in the inventory",
      "teacher.late-exception.post: app/api/teacher/assignments/[assignmentId]/late-submission-exceptions/route.ts is not in the inventory",
      "student.late-exceptions.get: app/api/student/assignments/[assignmentId]/late-submission-exceptions/route.ts is not in the inventory",
      "teacher.team-deadline-grants.get: app/api/teacher/assignments/[assignmentId]/team-deadline-grants/route.ts is not in the inventory",
      "teacher.team-deadline-grant.post: app/api/teacher/assignments/[assignmentId]/team-deadline-grants/route.ts is not in the inventory",
      "student.deadline-requests.get: app/api/student/assignments/[assignmentId]/deadline-requests/route.ts is not in the inventory",
      "student.deadline-request.post: app/api/student/assignments/[assignmentId]/deadline-requests/route.ts is not in the inventory",
      "student.deadline-request.delete: app/api/student/assignments/[assignmentId]/deadline-requests/[requestId]/route.ts is not in the inventory",
      "teacher.deadline-requests.get: app/api/teacher/assignments/[assignmentId]/deadline-requests/route.ts is not in the inventory",
      "teacher.deadline-request-decision.post: app/api/teacher/assignments/[assignmentId]/deadline-requests/[requestId]/decision/route.ts is not in the inventory",
      "teacher.deadline-extension-some.post: app/api/teacher/assignments/[assignmentId]/deadline-extensions/some/route.ts is not in the inventory",
      "student.extension-requests.get: app/api/student/assignments/[assignmentId]/extension-requests/route.ts is not in the inventory",
      "student.extension-requests-second.get: app/api/student/assignments/[assignmentId]/extension-requests-v2/route.ts is not in the inventory",
      "student.extension-request.post: app/api/student/assignments/[assignmentId]/extension-requests/route.ts is not in the inventory",
      "student.extension-request.delete: app/api/student/assignments/[assignmentId]/extension-requests/[requestId]/route.ts is not in the inventory",
      "teacher.extension-requests.get: app/api/teacher/assignments/[assignmentId]/extension-requests/route.ts is not in the inventory",
      "teacher.extension-requests-second.get: app/api/teacher/assignments/[assignmentId]/extension-requests-v2/route.ts is not in the inventory",
      "teacher.extension-request-decision.post: app/api/teacher/assignments/[assignmentId]/extension-requests/[requestId]/decision/route.ts is not in the inventory",
      "institution.legal-holds.get: app/api/institution/legal-holds/route.ts is not in the inventory",
      "institution.legal-holds.post: app/api/institution/legal-holds/route.ts is not in the inventory",
      "institution.legal-hold-release.post: app/api/institution/legal-holds/[holdId]/release/route.ts is not in the inventory",
      "institution.withheld-items.get: app/api/institution/legal-holds/[holdId]/withheld-items/route.ts is not in the inventory",
      "institution.withheld-items.post: app/api/institution/legal-holds/[holdId]/withheld-items/route.ts is not in the inventory",
      "student.work-trash.post: app/api/student/works/[documentId]/trash/route.ts is not in the inventory",
      "student.work-restore.post: app/api/student/works/[documentId]/restore/route.ts is not in the inventory",
      "student.trash.get: app/api/student/trash/route.ts is not in the inventory",
      "student.work-deletion-request.post: app/api/student/works/[documentId]/deletion-requests/route.ts is not in the inventory",
      "student.deletion-requests.get: app/api/student/deletion-requests/route.ts is not in the inventory",
      "institution.deletion-requests.get: app/api/institution/deletion-requests/route.ts is not in the inventory",
      "institution.deletion-request-approve.post: app/api/institution/deletion-requests/[requestId]/approve/route.ts is not in the inventory",
      "institution.deletion-request-reject.post: app/api/institution/deletion-requests/[requestId]/reject/route.ts is not in the inventory",
      "institution.legal-addendum.get: app/api/institution/legal-addendum/route.ts is not in the inventory",
      "institution.legal-addendum.post: app/api/institution/legal-addendum/route.ts is not in the inventory",
      "institution.legal-addendum-proposals.get: app/api/institution/legal-addendum/proposals/route.ts is not in the inventory",
      "institution.legal-addendum-decision.post: app/api/institution/legal-addendum/[id]/decision/route.ts is not in the inventory",
      "institution.student-data-exports.get: app/api/institution/student-data-exports/route.ts is not in the inventory",
      "institution.student-data-export-students.get: app/api/institution/student-data-export-students/route.ts is not in the inventory",
      "institution.student-data-exports.post: app/api/institution/student-data-exports/route.ts is not in the inventory",
      "institution.student-data-exports-approve.post: app/api/institution/student-data-exports/[exportId]/approve/route.ts is not in the inventory",
      "student.data-export.get: app/api/student/data-export/[token]/route.ts is not in the inventory",
      "student.data-exports.post: app/api/student/data-exports/route.ts is not in the inventory",
      "profile.my-data-exports.post: app/api/profile/my-data-exports/route.ts is not in the inventory",
      "profile.my-data-export.get: app/api/profile/my-data-export/[token]/route.ts is not in the inventory",
      "student.submission-withdrawal.post: app/api/student/assignments/[assignmentId]/submission/withdrawal/route.ts is not in the inventory",
      "student.submission-withdrawal.get: app/api/student/assignments/[assignmentId]/submission/withdrawal/route.ts is not in the inventory",
      "student.submission-history.get: app/api/student/assignments/[assignmentId]/submission/history/route.ts is not in the inventory",
      "teacher.submission-history.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history/route.ts is not in the inventory",
      "teacher.submission-history-second.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history-v2/route.ts is not in the inventory",
      "teacher.submission-history-third.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-history-v3/route.ts is not in the inventory",
      "teacher.submission-withdrawal.get: app/api/teacher/assignments/[assignmentId]/submission-withdrawal/route.ts is not in the inventory",
      "teacher.submission-withdrawal.post: app/api/teacher/assignments/[assignmentId]/submission-withdrawal/route.ts is not in the inventory",
      "teacher.assignment-copy.post: app/api/teacher/assignments/[assignmentId]/copy/route.ts is not in the inventory",
      "teacher.course-assignments-copy.post: app/api/teacher/courses/[courseId]/assignments-copy/route.ts is not in the inventory",
      "teacher.course-openings.post: app/api/teacher/course-openings/route.ts is not in the inventory",
      "institution.admin-course-openings.get: app/api/institution/admin/course-openings/route.ts is not in the inventory",
      "institution.admin-course-opening-resolution.post: app/api/institution/admin/course-openings/[courseId]/resolution/route.ts is not in the inventory",
      "institution.admin-year-opening-preview.post: app/api/institution/admin/year-openings/preview/route.ts is not in the inventory",
      "institution.admin-year-openings.post: app/api/institution/admin/year-openings/route.ts is not in the inventory",
      "institution.admin-course-handover.post: app/api/institution/admin/courses/[courseId]/handover/route.ts is not in the inventory",
      "institution.admin-course-units.get: app/api/institution/admin/course-units/route.ts is not in the inventory",
      "institution.admin-course-unit.put: app/api/institution/admin/courses/[courseId]/unit/route.ts is not in the inventory",
      "institution.admin-rhythm-units.get: app/api/institution/admin/input-rhythm/route.ts is not in the inventory",
      "institution.admin-rhythm-unit.put: app/api/institution/admin/input-rhythm/route.ts is not in the inventory",
      "institution.admin-ai-records.get: app/api/institution/admin/ai-records/route.ts is not in the inventory",
      "institution.admin-ai-record.put: app/api/institution/admin/ai-records/route.ts is not in the inventory",
      "institution.admin-ai-record-check.post: app/api/institution/admin/ai-records/check/route.ts is not in the inventory",
      "teacher.merlin-roster.get: app/api/teacher/assignments/[assignmentId]/merlin/roster/route.ts is not in the inventory",
      "teacher.merlin-roster-second.get: app/api/teacher/assignments/[assignmentId]/merlin/roster-v2/route.ts is not in the inventory",
      "teacher.merlin-roster-csv.get: app/api/teacher/assignments/[assignmentId]/merlin/csv/route.ts is not in the inventory",
      "institution.roster-imports.post: app/api/institution/admin/courses/[courseId]/roster-imports/route.ts is not in the inventory",
      "institution.roster-import-confirm.post: app/api/institution/admin/roster-imports/[importId]/confirm/route.ts is not in the inventory",
      "institution.isvu-courses.get: app/api/institution/admin/isvu/courses/route.ts is not in the inventory",
      "institution.isvu-roster-imports.post: app/api/institution/admin/courses/[courseId]/isvu-roster-imports/route.ts is not in the inventory",
      "teacher.isvu-grades-preview.post: app/api/teacher/courses/[courseId]/isvu-grades/preview/route.ts is not in the inventory",
      "teacher.isvu-grades-confirm.post: app/api/teacher/courses/[courseId]/isvu-grades/[exportId]/confirm/route.ts is not in the inventory",
      "teacher.merlin-packages.post: app/api/teacher/assignments/[assignmentId]/merlin/packages/route.ts is not in the inventory",
      "teacher.merlin-package.get: app/api/teacher/assignments/[assignmentId]/merlin/packages/[packageId]/route.ts is not in the inventory",
      "teacher.merlin-package-download.get: app/api/teacher/assignments/[assignmentId]/merlin/packages/[packageId]/download/route.ts is not in the inventory",
      "support.problem-reports.post: app/api/problem-reports/route.ts is not in the inventory",
      "support.problem-reports.get: app/api/problem-reports/route.ts is not in the inventory",
      "support.problem-report-status.post: app/api/problem-reports/[reference]/status/route.ts is not in the inventory",
      "ops.problem-reports.get: app/api/ops/problem-reports/route.ts is not in the inventory",
      "ops.problem-report-updates.post: app/api/ops/problem-reports/updates/route.ts is not in the inventory",
      "support.problem-report-escalations.post: app/api/problem-reports/escalations/route.ts is not in the inventory",
      "support.my-problem-reports.get: app/api/me/problem-reports/route.ts is not in the inventory",
      "institution.admin-actions.get: app/api/institution/admin-actions/route.ts is not in the inventory",
      "institution.admin-actions.page.get: app/api/institution/admin-actions/page/route.ts is not in the inventory",
      "institution.admin-actions-second.page.get: app/api/institution/admin-actions-v2/page/route.ts is not in the inventory",
      "projection.process-summary-details.post: app/api/process-summary/details/route.ts is not in the inventory",
      "collaboration.revision-send.post: app/api/revision-send/route.ts is not in the inventory",
      "collaboration.comment-confirmation.post: app/api/comment-confirmation/[action]/route.ts is not in the inventory",
      "collaboration.comment-criterion.post: app/api/comment-criteria/route.ts is not in the inventory",
      "collaboration.comment-place.post: app/api/comment-places/route.ts is not in the inventory",
      "collaboration.placed-comment.post: app/api/placed-comments/route.ts is not in the inventory",
      "teacher.comments-publish.post: app/api/teacher/assignments/[assignmentId]/comments-publish/route.ts is not in the inventory",
      "work.consultation-slots.get: app/api/works/[documentId]/consultation-slots/route.ts is not in the inventory",
      "work.consultation-slots.post: app/api/works/[documentId]/consultation-slots/route.ts is not in the inventory",
      "work.consultation-slots.patch: app/api/works/[documentId]/consultation-slots/[slotId]/route.ts is not in the inventory",
      "work.interview.get: app/api/works/[documentId]/interview/route.ts is not in the inventory",
      "work.interview-questions.post: app/api/works/[documentId]/interview/questions/route.ts is not in the inventory",
      "work.interview-questions.delete: app/api/works/[documentId]/interview/questions/[questionId]/route.ts is not in the inventory",
      "work.interview-question-close.post: app/api/works/[documentId]/interview/questions/[questionId]/close/route.ts is not in the inventory",
      "work.interview-question-criterion.put: app/api/works/[documentId]/interview/questions/[questionId]/criterion/route.ts is not in the inventory",
      "work.interview-invite.post: app/api/works/[documentId]/interview/invite/route.ts is not in the inventory",
      "work.interview-appointment.put: app/api/works/[documentId]/interview/appointment/route.ts is not in the inventory",
      "work.interview-held.post: app/api/works/[documentId]/interview/held/route.ts is not in the inventory",
      "work.interview-explanations.post: app/api/works/[documentId]/interview/explanations/route.ts is not in the inventory",
      "work.interview-notes.post: app/api/works/[documentId]/interview/notes/route.ts is not in the inventory",
      "work.interview-pdf.get: app/api/works/[documentId]/interview/pdf/route.ts is not in the inventory",
      "work.interview-question-suggestions.post: app/api/works/[documentId]/interview/question-suggestions/route.ts is not in the inventory",
      "mentorship.requests.post: app/api/mentorship-requests/route.ts is not in the inventory",
      "mentorship.request-approve.post: app/api/mentorship-requests/[requestId]/approve/route.ts is not in the inventory",
      "mentorship.request-decline.post: app/api/mentorship-requests/[requestId]/decline/route.ts is not in the inventory",
      "mentorship.request-withdraw.post: app/api/mentorship-requests/[requestId]/withdraw/route.ts is not in the inventory",
      "mentorship.transfer-preview.get: app/api/institution/teachers/[teacherId]/mentorship-transfer/route.ts is not in the inventory",
      "mentorship.transfer.post: app/api/institution/teachers/[teacherId]/mentorship-transfer/route.ts is not in the inventory",
      "mentorship.mentor-changes.list.get: app/api/notifications/mentor-changes/route.ts is not in the inventory",
      "institution.person-offboarding.post: app/api/institution/admin/people/[userId]/offboarding/route.ts is not in the inventory",
      "institution.appointments.get: app/api/institution/admin/appointments/route.ts is not in the inventory",
      "institution.admin-appointment.post: app/api/institution/admin/people/[userId]/admin-appointment/route.ts is not in the inventory",
      "institution.network-engineer-appointment.post: app/api/institution/admin/people/[userId]/network-engineer-appointment/route.ts is not in the inventory",
      "institution.network-engineer-revocation.post: app/api/institution/admin/people/[userId]/network-engineer-revocation/route.ts is not in the inventory",
      "institution.role-expiry.post: app/api/institution/admin/people/[userId]/roles/[role]/expiry/route.ts is not in the inventory",
      "institution.role-expiry.get: app/api/institution/admin/people/[userId]/roles/[role]/expiry/route.ts is not in the inventory",
      "institution.role-expiries.get: app/api/institution/admin/role-expiries/route.ts is not in the inventory",
      "institution.work-without-role.get: app/api/institution/admin/work-without-role/route.ts is not in the inventory",
      "institution.study-status.get: app/api/institution/admin/people/[userId]/study-status/route.ts is not in the inventory",
      "institution.study-status.post: app/api/institution/admin/people/[userId]/study-status/route.ts is not in the inventory",
      "mentorship.substitution.post: app/api/mentorships/[mentorshipId]/substitutions/route.ts is not in the inventory",
      "mentorship.substitutions.get: app/api/mentor-substitutions/route.ts is not in the inventory",
      "mentorship.substitution-decision.post: app/api/institution/mentor-substitutions/[substitutionId]/decision/route.ts is not in the inventory",
      "mentorship.substitution-end.post: app/api/mentor-substitutions/[substitutionId]/end/route.ts is not in the inventory",
      "mentorship.substitute-notices.list.get: app/api/notifications/mentor-substitutes/route.ts is not in the inventory",
      "mentorship.student-requests.get: app/api/student/mentorship-requests/route.ts is not in the inventory",
      "mentorship.student-mentor-candidates.get: app/api/student/mentor-candidates/route.ts is not in the inventory",
      "mentorship.working-style.get: app/api/student/mentors/[teacherId]/working-style/route.ts is not in the inventory",
      "mentorship.working-style.put: app/api/teacher/mentor-working-style/route.ts is not in the inventory",
      "mentorship.open.post: app/api/mentorships/route.ts is not in the inventory",
      "mentorship.student-mentorships.get: app/api/student/mentorships/route.ts is not in the inventory",
      "notifications.mentorship-opened.list.get: app/api/notifications/mentorship-opened/route.ts is not in the inventory",
      "work.consultation-slot-details.get: app/api/works/[documentId]/consultation-slot-details/route.ts is not in the inventory",
      "work.consultation-slot-requests.post: app/api/works/[documentId]/consultation-slot-requests/route.ts is not in the inventory",
      "work.consultation-slot-close.post: app/api/works/[documentId]/consultation-slots/[slotId]/close/route.ts is not in the inventory",
      "work.consultation-tasks.get: app/api/works/[documentId]/consultation-tasks/route.ts is not in the inventory",
      "work.consultation-tasks.post: app/api/works/[documentId]/consultation-records/[recordId]/tasks/route.ts is not in the inventory",
      "work.consultation-task-mark.post: app/api/works/[documentId]/consultation-tasks/[taskId]/mark/route.ts is not in the inventory",
      "student-work.start.post: app/api/assignments/[assignmentId]/start/route.ts is not in the inventory",
      "student-work.works.get: app/api/student/works/route.ts is not in the inventory",
      "mentorship.key-dates.get: app/api/mentorships/[id]/key-dates/route.ts is not in the inventory",
      "institution.teaching-team.get: app/api/courses/[id]/team/route.ts is not in the inventory",
      "institution.teaching-team-view.get: app/api/courses/[id]/team/view/route.ts is not in the inventory",
      "institution.teaching-team-candidates.get: app/api/courses/[id]/team/candidates/route.ts is not in the inventory",
      "institution.teaching-team.post: app/api/courses/[id]/team/route.ts is not in the inventory",
      "institution.teaching-group-members.put: app/api/courses/[id]/groups/[groupId]/members/route.ts is not in the inventory",
      "institution.assignment-team-setting.put: app/api/institution/assignments/[assignmentId]/team-setting/route.ts is not in the inventory",
      "institution.assignment-team-setting.get: app/api/institution/assignments/[assignmentId]/team-setting/route.ts is not in the inventory",
      "student.work-team.get: app/api/student/assignments/[assignmentId]/team/route.ts is not in the inventory",
      "student.work-team.post: app/api/student/assignments/[assignmentId]/team/route.ts is not in the inventory",
      "teacher.work-teams.get: app/api/teacher/assignments/[assignmentId]/teams/route.ts is not in the inventory",
      "teacher.work-teams.post: app/api/teacher/assignments/[assignmentId]/teams/route.ts is not in the inventory",
      "teacher.work-teams-second.post: app/api/teacher/assignments/[assignmentId]/teams-v2/route.ts is not in the inventory",
      "teacher.work-team-member.post: app/api/teacher/assignments/[assignmentId]/teams/[teamId]/members/route.ts is not in the inventory",
      "student.work-team-contribution.get: app/api/student/assignments/[assignmentId]/team/contribution/route.ts is not in the inventory",
      "teacher.work-team-contribution.get: app/api/teacher/assignments/[assignmentId]/teams/[teamId]/contribution/route.ts is not in the inventory",
      "student.work-team-document.get: app/api/student/assignments/[assignmentId]/team/document/route.ts is not in the inventory",
      "teacher.work-team-document.get: app/api/teacher/assignments/[assignmentId]/teams/[teamId]/document/route.ts is not in the inventory",
      "mentorship.notes.get: app/api/mentorships/[id]/notes/route.ts is not in the inventory",
      "mentorship.notes.post: app/api/mentorships/[id]/notes/route.ts is not in the inventory",
      "student.assistant-request.post: app/api/student/assistant/requests/route.ts is not in the inventory",
      "student.assistant-conversation.get: app/api/student/assistant/conversations/[conversationId]/route.ts is not in the inventory",
      "student.assistant-conversations.get: app/api/student/assignments/[assignmentId]/assistant-conversations/route.ts is not in the inventory",
      "student.declaration.get: app/api/student/assignments/[assignmentId]/declaration/route.ts is not in the inventory",
      "student.declaration-conversations.get: app/api/student/assignments/[assignmentId]/declaration-conversations/route.ts is not in the inventory",
      "student.declaration.put: app/api/student/assignments/[assignmentId]/declaration/route.ts is not in the inventory",
      "student.declaration-attachments.post: app/api/student/assignments/[assignmentId]/declaration-attachments/route.ts is not in the inventory",
      "student.declaration-second.get: app/api/student/assignments/[assignmentId]/declaration-v2/route.ts is not in the inventory",
      "student.declaration-second.put: app/api/student/assignments/[assignmentId]/declaration-v2/route.ts is not in the inventory",
      "student.declaration-third.get: app/api/student/assignments/[assignmentId]/declaration-v3/route.ts is not in the inventory",
      "student.declaration-third.put: app/api/student/assignments/[assignmentId]/declaration-v3/route.ts is not in the inventory",
      "student.enrollments.post: app/api/student/enrollments/route.ts is not in the inventory",
      "student.enrollments.get: app/api/student/enrollments/route.ts is not in the inventory",
      "institution.admin-courses.post: app/api/institution/admin/courses/route.ts is not in the inventory",
      "institution.course-groups.get: app/api/institution/courses/[courseId]/groups/route.ts is not in the inventory",
      "institution.course-groups.post: app/api/institution/courses/[courseId]/groups/route.ts is not in the inventory",
      "institution.course-group-teachers.post: app/api/institution/groups/[groupId]/teachers/route.ts is not in the inventory",
      "institution.assignment.get: app/api/institution/assignments/[assignmentId]/route.ts is not in the inventory",
      "mentorship.assignment.get: app/api/mentorship-assignments/[assignmentId]/route.ts is not in the inventory",
      "teacher.assignment-grade.get: app/api/teacher/assignments/[assignmentId]/grade/route.ts is not in the inventory",
      "institution.enrollment-code-state.get: app/api/institution/courses/[courseId]/enrollment-code/state/route.ts is not in the inventory",
      "institution.admin-courses.get: app/api/institution/admin/courses/route.ts is not in the inventory",
      "institution.academic-years.get: app/api/institution/admin/academic-years/route.ts is not in the inventory",
      "institution.teacher-roles.get: app/api/institution/teachers/route.ts is not in the inventory",
      "institution.teacher-imports.post: app/api/institution/admin/teacher-imports/route.ts is not in the inventory",
      "institution.teacher-import-confirm.post: app/api/institution/admin/teacher-imports/[importId]/confirm/route.ts is not in the inventory",
      "institution.teacher-import.get: app/api/institution/admin/teacher-imports/[importId]/route.ts is not in the inventory",
      "teacher.submissions-third.get: app/api/teacher/assignments/[assignmentId]/submissions-v3/route.ts is not in the inventory",
      "teacher.submission-detail.get: app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/route.ts is not in the inventory",
      "teacher.submission-detail-second.get: app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/detail-v2/route.ts is not in the inventory",
      "teacher.declaration.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration/route.ts is not in the inventory",
      "teacher.declaration-second.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v2/route.ts is not in the inventory",
      "teacher.declaration-third.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v3/route.ts is not in the inventory",
      "teacher.declaration-fourth.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration-v4/route.ts is not in the inventory",
      "teacher.declaration-conversation.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/declaration/conversations/[conversationId]/route.ts is not in the inventory",
      "teacher.assignment-submissions.post: app/api/teacher/assignment-submissions/route.ts is not in the inventory",
      "teacher.assignment-submissions-second.post: app/api/teacher/assignment-submissions-v2/route.ts is not in the inventory",
      "teacher.access.get: app/api/teacher/access/route.ts is not in the inventory",
      "teacher.course-students.get: app/api/teacher/courses/[courseId]/students/route.ts is not in the inventory",
      "teacher.assignment-overview.get: app/api/teacher/assignments/[assignmentId]/overview/route.ts is not in the inventory",
      "teacher.assignment-overview-second.get: app/api/teacher/assignments/[assignmentId]/overview-v2/route.ts is not in the inventory",
      "teacher.assignment-follow-up.get: app/api/teacher/assignments/[assignmentId]/follow-up/route.ts is not in the inventory",
      "teacher.assignment-follow-up-second.get: app/api/teacher/assignments/[assignmentId]/follow-up-v2/route.ts is not in the inventory",
      "teacher.submission-receipt.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission/route.ts is not in the inventory",
      "teacher.submission-receipt-second.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-v2/route.ts is not in the inventory",
      "teacher.submission-confirmation-code.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission/confirmation-code/route.ts is not in the inventory",
      "teacher.mentorship-requests.get: app/api/teacher/mentorship-requests/route.ts is not in the inventory",
      "teacher.mentorship-request-decision.post: app/api/teacher/mentorship-requests/decision/route.ts is not in the inventory",
      "teacher.assignment-status-export.get: app/api/teacher/assignments/[assignmentId]/status-export/route.ts is not in the inventory",
      "teacher.course-status-export.get: app/api/teacher/courses/[courseId]/status-export/route.ts is not in the inventory",
      "teacher.submission-notes.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-notes/route.ts is not in the inventory",
      "settings.catalogue.get: app/api/settings/catalogue/route.ts is not in the inventory",
      "settings.values.get: app/api/settings/values/route.ts is not in the inventory",
      "settings.values.put: app/api/settings/values/route.ts is not in the inventory",
      "settings.personal.get: app/api/settings/personal/route.ts is not in the inventory",
      "settings.personal.patch: app/api/settings/personal/route.ts is not in the inventory",
      "downloads.manifest.get: app/api/downloads/manifest/route.ts is not in the inventory",
      "student.receipt-pdf.get: app/api/student/assignments/[assignmentId]/submission/pdf/route.ts is not in the inventory",
      "teacher.receipt-pdf.get: app/api/teacher/assignments/[assignmentId]/submissions/[studentId]/pdf/route.ts is not in the inventory",
      "work.export-pdf.get: app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/route.ts is not in the inventory",
      "work.export-pdf-with-uncited.get: app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/with-uncited/route.ts is not in the inventory",
      "work.export-pdf-choice.get: app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/choice/route.ts is not in the inventory",
      "work.export-pdf-print.get: app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/print/route.ts is not in the inventory",
      "sources.lookup.post: app/api/sources/lookup/route.ts is not in the inventory",
      "sources.lookup-url.post: app/api/sources/lookup-url/route.ts is not in the inventory",
      "sources.search.post: app/api/sources/search/route.ts is not in the inventory",
      "sources.hrcak-search.post: app/api/sources/hrcak/search/route.ts is not in the inventory",
      "citations.verify-existence.get: app/api/citations/verify-existence/route.ts is not in the inventory",
      "citations.enrich.get: app/api/citations/enrich/route.ts is not in the inventory",
      "public.verification.post: app/api/public/verification/route.ts is not in the inventory",
      "public.verification-code.post: app/api/public/verification/code/route.ts is not in the inventory",
      "public.drawing-verification.post: app/api/public/verification/drawing/route.ts is not in the inventory",
      "work.versions.get: app/api/works/[documentId]/versions/route.ts is not in the inventory",
      "work.versions-second.get: app/api/works/[documentId]/versions-v2/route.ts is not in the inventory",
      "work.restore.post: app/api/works/[documentId]/restores/route.ts is not in the inventory",
      "work.checkpoints.post: app/api/works/[documentId]/checkpoints/route.ts is not in the inventory",
      "work.version-notes.get: app/api/works/[documentId]/version-notes/route.ts is not in the inventory",
      "work.version-note.put: app/api/works/[documentId]/checkpoints/[revision]/note/route.ts is not in the inventory",
      "work.editing-place.get: app/api/works/[documentId]/editing-place/route.ts is not in the inventory",
      "work.editing-place.put: app/api/works/[documentId]/editing-place/route.ts is not in the inventory",
      "work.replay-moments.get: app/api/works/[documentId]/replay-moments/route.ts is not in the inventory",
      "work.paragraph-restores.post: app/api/works/[documentId]/paragraph-restores/route.ts is not in the inventory",
      "work.paragraph-restores.get: app/api/works/[documentId]/paragraph-restores/route.ts is not in the inventory",
      "work.record-state.get: app/api/works/[documentId]/record-state/route.ts is not in the inventory",
      "work.rules-at-start.get: app/api/works/[documentId]/rules-at-start/route.ts is not in the inventory",
      "work.export-chapter.get: app/api/works/[documentId]/export/chapter/route.ts is not in the inventory",
      "work.export.get: app/api/works/[documentId]/export/route.ts is not in the inventory",
      "work.export-with-uncited.get: app/api/works/[documentId]/export/with-uncited/route.ts is not in the inventory",
      "work.export-choice.get: app/api/works/[documentId]/export/choice/route.ts is not in the inventory",
      "work.export-comments.get: app/api/works/[documentId]/export/comments/route.ts is not in the inventory",
      "work.export-with-lists.get: app/api/works/[documentId]/export/with-lists/route.ts is not in the inventory",
      "work.export-with-abbreviations.get: app/api/works/[documentId]/export/with-abbreviations/route.ts is not in the inventory",
      "work.export-with-all-lists.get: app/api/works/[documentId]/export/with-all-lists/route.ts is not in the inventory",
      "work.export-odt.get: app/api/works/[documentId]/export/odt/route.ts is not in the inventory",
      "work.export-text.get: app/api/works/[documentId]/export/text/route.ts is not in the inventory",
      "work.export-rules.get: app/api/works/[documentId]/export/rules/route.ts is not in the inventory",
      "work.page-shape.get: app/api/works/[documentId]/page-shape/route.ts is not in the inventory",
      "work.citation-style.get: app/api/works/[documentId]/citation-style/route.ts is not in the inventory",
      "work.citation-style.put: app/api/works/[documentId]/citation-style/route.ts is not in the inventory",
      "work.export-sheet-csv.get: app/api/works/[documentId]/export/csv/route.ts is not in the inventory",
      "work.export-sheet-xlsx.get: app/api/works/[documentId]/export/xlsx/route.ts is not in the inventory",
      "work.export-sheet-xlsx-verified.get: app/api/works/[documentId]/export/xlsx/verified/route.ts is not in the inventory",
      "work.export-slides.get: app/api/works/[documentId]/export-slides/route.ts is not in the inventory",
      "student.portable-record.get: app/api/student/submissions/[submissionId]/portable-record/route.ts is not in the inventory",
      "student.portable-record-second.get: app/api/student/submissions/[submissionId]/portable-record/v2/route.ts is not in the inventory",
      "student.evidence-export.get: app/api/student/works/[documentId]/evidence-export/route.ts is not in the inventory",
      "student.grade-record.get: app/api/student/works/[documentId]/grade-record/route.ts is not in the inventory",
      "student.process-portfolio.post: app/api/student/process-portfolio/route.ts is not in the inventory",
      "student.submission-package-link.post: app/api/student/submissions/[submissionId]/package-link/route.ts is not in the inventory",
      "student.submission-package.get: app/api/student/submissions/[submissionId]/package/[kind]/route.ts is not in the inventory",
      "teacher.submissions-bulk-link.post: app/api/teacher/assignments/[assignmentId]/submissions-bulk-link/route.ts is not in the inventory",
      "teacher.submissions-bulk.get: app/api/teacher/assignments/[assignmentId]/submissions-bulk/[format]/route.ts is not in the inventory",
      "work.version.get: app/api/works/[documentId]/versions/[revision]/route.ts is not in the inventory",
      "work.messages.get: app/api/works/[documentId]/messages/route.ts is not in the inventory",
      "work.messages.post: app/api/works/[documentId]/messages/route.ts is not in the inventory",
      "work.dictation.post: app/api/works/[documentId]/dictation/route.ts is not in the inventory",
      "work.voice-comments.get: app/api/works/[documentId]/voice-comments/route.ts is not in the inventory",
      "work.voice-comments.post: app/api/works/[documentId]/voice-comments/route.ts is not in the inventory",
      "work.voice-comment-audio.get: app/api/works/[documentId]/voice-comments/[voiceCommentId]/audio/route.ts is not in the inventory",
      "work.voice-comment.delete: app/api/works/[documentId]/voice-comments/[voiceCommentId]/route.ts is not in the inventory",
      "work.self-note.get: app/api/works/[documentId]/self-note/route.ts is not in the inventory",
      "work.self-note.put: app/api/works/[documentId]/self-note/route.ts is not in the inventory",
      "work.self-note.delete: app/api/works/[documentId]/self-note/route.ts is not in the inventory",
      "work.reading-place.put: app/api/works/[documentId]/reading-place/route.ts is not in the inventory",
      "work.reading-place.delete: app/api/works/[documentId]/reading-place/route.ts is not in the inventory",
      "work.seen.post: app/api/works/[documentId]/seen/route.ts is not in the inventory",
      "work.seen-by-student.get: app/api/works/[documentId]/seen-by-student/route.ts is not in the inventory",
      "mentorship.overview.get: app/api/teacher/mentorship-overview/route.ts is not in the inventory",
      "work.plan.get: app/api/works/[documentId]/plan/route.ts is not in the inventory",
      "work.plan.put: app/api/works/[documentId]/plan/route.ts is not in the inventory",
      "work.plan.state.get: app/api/works/[documentId]/plan-state/route.ts is not in the inventory",
      "work.plan.state.put: app/api/works/[documentId]/plan-state/route.ts is not in the inventory",
      "work.sealed-self-note.get: app/api/works/[documentId]/sealed-self-note/route.ts is not in the inventory",
      "work.sealed-self-note.put: app/api/works/[documentId]/sealed-self-note/route.ts is not in the inventory",
      "work.sealed-self-note.delete: app/api/works/[documentId]/sealed-self-note/route.ts is not in the inventory",
      "profile.self-note-key.get: app/api/me/self-note-key/route.ts is not in the inventory",
      "profile.self-note-key.put: app/api/me/self-note-key/route.ts is not in the inventory",
      "profile.self-note-key.delete: app/api/me/self-note-key/route.ts is not in the inventory",
      "profile.self-note-key-checked.delete: app/api/me/self-note-key/[keyId]/route.ts is not in the inventory",
      "work.sealed-hole-notes.get: app/api/works/[documentId]/sealed-hole-notes/route.ts is not in the inventory",
      "work.sealed-hole-note.put: app/api/works/[documentId]/sealed-hole-notes/[noteId]/route.ts is not in the inventory",
      "work.sealed-hole-note.delete: app/api/works/[documentId]/sealed-hole-notes/[noteId]/route.ts is not in the inventory",
      "notifications.list.get: app/api/notifications/route.ts is not in the inventory",
      "notifications.read.post: app/api/notifications/[id]/read/route.ts is not in the inventory",
      "notifications.returned-for-revision.list.get: app/api/notifications/returned-for-revision/route.ts is not in the inventory",
      "notifications.messages-and-slots.list.get: app/api/notifications/messages-and-slots/route.ts is not in the inventory",
      "notifications.questionnaires.list.get: app/api/notifications/questionnaires/route.ts is not in the inventory",
      "notifications.archive.post: app/api/notifications/[id]/archive/route.ts is not in the inventory",
      "notifications.restore.post: app/api/notifications/[id]/restore/route.ts is not in the inventory",
      "notifications.snooze.post: app/api/notifications/[id]/snooze/route.ts is not in the inventory",
      "notifications.muted-kinds.get: app/api/notifications/muted-kinds/route.ts is not in the inventory",
      "notifications.muted-kinds.put: app/api/notifications/muted-kinds/route.ts is not in the inventory",
      "notifications.work-events.list.get: app/api/notifications/work-events/route.ts is not in the inventory",
      "notifications.course-announcements.list.get: app/api/notifications/course-announcements/route.ts is not in the inventory",
      "notifications.muted-kinds-all.get: app/api/notifications/muted-kinds/all/route.ts is not in the inventory",
      "notifications.muted-kinds-all.put: app/api/notifications/muted-kinds/all/route.ts is not in the inventory",
      "notifications.retention-warnings.list.get: app/api/notifications/retention-warnings/route.ts is not in the inventory",
      "notifications.deadline-requests.list.get: app/api/notifications/deadline-requests/route.ts is not in the inventory",
      "notifications.rubric-changes.list.get: app/api/notifications/rubric-changes/route.ts is not in the inventory",
      "notifications.grades.list.get: app/api/notifications/grades/route.ts is not in the inventory",
      "notifications.institution-announcements.list.get: app/api/notifications/institution-announcements/route.ts is not in the inventory",
      "notifications.institution-announcements.post: app/api/institution/admin/announcements/route.ts is not in the inventory",
      "notifications.digest.list.get: app/api/notifications/digest/route.ts is not in the inventory",
      "work.comment-drafts.get: app/api/works/[documentId]/comment-drafts/route.ts is not in the inventory",
      "work.comment-drafts.post: app/api/works/[documentId]/comment-drafts/route.ts is not in the inventory",
      "work.comment-drafts-second.post: app/api/works/[documentId]/comment-drafts/v2/route.ts is not in the inventory",
      "work.comment-draft.delete: app/api/comment-drafts/[commentId]/route.ts is not in the inventory",
      "work.comments.publish.post: app/api/works/[documentId]/comments/publish/route.ts is not in the inventory",
      "work.comments.publish-selected.post: app/api/works/[documentId]/comments/publish-selected/route.ts is not in the inventory",
      "teacher.comment-bank.get: app/api/teacher/comment-bank/route.ts is not in the inventory",
      "teacher.comment-bank.post: app/api/teacher/comment-bank/route.ts is not in the inventory",
      "teacher.comment-bank-entry.put: app/api/teacher/comment-bank/[entryId]/route.ts is not in the inventory",
      "teacher.comment-bank.delete: app/api/teacher/comment-bank/[entryId]/route.ts is not in the inventory",
      "work.review.post: app/api/works/[documentId]/review/route.ts is not in the inventory",
      "work.review-second.post: app/api/works/[documentId]/review/v2/route.ts is not in the inventory",
      "work.changes-since-review.get: app/api/works/[documentId]/changes-since-review/route.ts is not in the inventory",
      "work.changes-since-review-structured.get: app/api/works/[documentId]/changes-since-review/structured/route.ts is not in the inventory",
      "work.submitted-round.get: app/api/works/[documentId]/submitted-round/route.ts is not in the inventory",
      "work.teacher-notes.get: app/api/works/[documentId]/teacher-notes/route.ts is not in the inventory",
      "work.teacher-notes.post: app/api/works/[documentId]/teacher-notes/route.ts is not in the inventory",
      "teacher.note.delete: app/api/teacher-notes/[noteId]/route.ts is not in the inventory",
      "teacher.defence-questions.get: app/api/teacher/works/[documentId]/defence-questions/route.ts is not in the inventory",
      "teacher.defence-questions.post: app/api/teacher/works/[documentId]/defence-questions/route.ts is not in the inventory",
      "student.course.get: app/api/student/courses/[courseId]/route.ts is not in the inventory",
      "teacher.course-passing-rules.get: app/api/teacher/courses/[courseId]/passing-rules/route.ts is not in the inventory",
      "teacher.course-passing-rules.put: app/api/teacher/courses/[courseId]/passing-rules/route.ts is not in the inventory",
      "student.course-syllabus.get: app/api/student/courses/[courseId]/syllabus/route.ts is not in the inventory",
      "teacher.course-syllabus.get: app/api/teacher/courses/[courseId]/syllabus/route.ts is not in the inventory",
      "teacher.course-syllabus.put: app/api/teacher/courses/[courseId]/syllabus/route.ts is not in the inventory",
      "teacher.course-weekly-plan.get: app/api/teacher/courses/[courseId]/weekly-plan/route.ts is not in the inventory",
      "teacher.course-week.put: app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/route.ts is not in the inventory",
      "teacher.course-week-materials.post: app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/materials/route.ts is not in the inventory",
      "teacher.course-week-materials.delete: app/api/teacher/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts is not in the inventory",
      "student.course-weekly-plan.get: app/api/student/courses/[courseId]/weekly-plan/route.ts is not in the inventory",
      "course.weekly-plan-material.get: app/api/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts is not in the inventory",
      "student.materials.list.get: app/api/student/materials/route.ts is not in the inventory",
      "teacher.course-announcements.post: app/api/teacher/courses/[courseId]/announcements/route.ts is not in the inventory",
      "teacher.course-announcements.get: app/api/teacher/courses/[courseId]/announcements/route.ts is not in the inventory",
      "student.course-announcements.get: app/api/student/courses/[courseId]/announcements/route.ts is not in the inventory",
      "messages.conversations.get: app/api/conversations/route.ts is not in the inventory",
      "messages.conversations.post: app/api/conversations/route.ts is not in the inventory",
      "messages.conversation-messages.get: app/api/conversations/[conversationId]/messages/route.ts is not in the inventory",
      "messages.conversation-messages.post: app/api/conversations/[conversationId]/messages/route.ts is not in the inventory",
      "messages.read.post: app/api/conversations/[conversationId]/read/route.ts is not in the inventory",
      "notifications.conversation-messages.list.get: app/api/notifications/conversation-messages/route.ts is not in the inventory",
      "messages.mute.post: app/api/conversations/[conversationId]/mute/route.ts is not in the inventory",
      "messages.archive.post: app/api/conversations/[conversationId]/archive/route.ts is not in the inventory",
      "work.compare.get: app/api/works/[documentId]/compare/route.ts is not in the inventory",
      "work.direct-edit.get: app/api/works/[documentId]/direct-edit/route.ts is not in the inventory",
      "work.direct-edit.put: app/api/works/[documentId]/direct-edit/route.ts is not in the inventory",
      "work.imports.post: app/api/works/[documentId]/imports/route.ts is not in the inventory",
      "work.imports.confirm.post: app/api/works/[documentId]/imports/[importId]/confirm/route.ts is not in the inventory",
      "work.imports.get: app/api/works/[documentId]/imports/route.ts is not in the inventory",
      "work.imports.preview.post: app/api/works/[documentId]/imports/preview/route.ts is not in the inventory",
      "work.imports.preview-images.post: app/api/works/[documentId]/imports/preview-images/route.ts is not in the inventory",
      "work.imports.preview-lists.post: app/api/works/[documentId]/imports/preview-lists/route.ts is not in the inventory",
      "work.imports.review.post: app/api/works/[documentId]/imports/review/route.ts is not in the inventory",
      "work.imports.studio.post: app/api/works/[documentId]/imports/studio/route.ts is not in the inventory",
      "work.imports.studio.get: app/api/works/[documentId]/imports/studio/blocks/[blockId]/route.ts is not in the inventory",
      "work.imports.review-full.post: app/api/works/[documentId]/imports/review-full/route.ts is not in the inventory",
      "work.imports.preview-full.post: app/api/works/[documentId]/imports/preview-full/route.ts is not in the inventory",
      "work.imports.review-cited.post: app/api/works/[documentId]/imports/review-cited/route.ts is not in the inventory",
      "work.imports.preview-cited.post: app/api/works/[documentId]/imports/preview-cited/route.ts is not in the inventory",
      "work.imports.review-file.post: app/api/works/[documentId]/imports/review-file/route.ts is not in the inventory",
      "work.imports.preview-file.post: app/api/works/[documentId]/imports/preview-file/route.ts is not in the inventory",
      "work.imports.review-odt.post: app/api/works/[documentId]/imports/review-odt/route.ts is not in the inventory",
      "work.imports.file.post: app/api/works/[documentId]/imports/file/route.ts is not in the inventory",
      "work.milestone-versions.post: app/api/works/[documentId]/milestones/[milestoneId]/versions/route.ts is not in the inventory",
      "work.milestone-versions.confirm.post: app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/confirm/route.ts is not in the inventory",
      "work.milestone-versions.share.post: app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/share/route.ts is not in the inventory",
      "work.milestone-versions.get: app/api/works/[documentId]/milestone-versions/route.ts is not in the inventory",
      "work.milestone-versions.compare.get: app/api/works/[documentId]/milestone-versions/compare/route.ts is not in the inventory",
      "work.milestone-versions.file-facts.get: app/api/works/[documentId]/milestone-versions/[versionId]/file-facts/route.ts is not in the inventory",
      "cloud-imports.providers.get: app/api/cloud-imports/providers/route.ts is not in the inventory",
      "work.cloud-imports.connect.post: app/api/works/[documentId]/cloud-imports/[provider]/connect/route.ts is not in the inventory",
      "cloud-imports.callback.get: app/api/cloud-imports/[provider]/callback/route.ts is not in the inventory",
      "work.cloud-imports.versions.get: app/api/works/[documentId]/cloud-imports/[provider]/versions/route.ts is not in the inventory",
      "work.cloud-imports.versions.post: app/api/works/[documentId]/cloud-imports/[provider]/versions/route.ts is not in the inventory",
      "cloud-imports.disconnect.post: app/api/cloud-imports/[provider]/disconnect/route.ts is not in the inventory",
      "work.cloud-imports.milestone-versions.post: app/api/works/[documentId]/cloud-imports/[provider]/milestones/[milestoneId]/versions/route.ts is not in the inventory",
      "work.milestone-versions.cloud-source.get: app/api/works/[documentId]/milestone-versions/[versionId]/cloud-source/route.ts is not in the inventory",
      "work.consultation-records.get: app/api/works/[documentId]/consultation-records/route.ts is not in the inventory",
      "work.consultation-records.post: app/api/works/[documentId]/consultation-records/route.ts is not in the inventory",
      "work.consultation-additions.post: app/api/works/[documentId]/consultation-records/[recordId]/additions/route.ts is not in the inventory",
      "work.consultation-confirmation.post: app/api/works/[documentId]/consultation-records/[recordId]/confirmation/route.ts is not in the inventory",
      "work.event-disputes.get: app/api/works/[documentId]/event-disputes/route.ts is not in the inventory",
      "work.event-disputes.post: app/api/works/[documentId]/event-disputes/route.ts is not in the inventory",
      "work.event-explanations.get: app/api/works/[documentId]/event-explanations/route.ts is not in the inventory",
      "work.event-explanations.post: app/api/works/[documentId]/event-explanations/route.ts is not in the inventory",
      "institution.faculty-rules.get: app/api/institution/faculty-rules/route.ts is not in the inventory",
      "institution.faculty-rules.post: app/api/institution/faculty-rules/route.ts is not in the inventory",
      "institution.faculty-rules.student.get: app/api/institution/faculty-rules/student/route.ts is not in the inventory",
      "institution.faculty-exam-terms.get: app/api/institution/faculty-exam-terms/route.ts is not in the inventory",
      "institution.faculty-exam-terms.post: app/api/institution/faculty-exam-terms/route.ts is not in the inventory",
      "institution.faculty-exam-terms.delete: app/api/institution/faculty-exam-terms/[termId]/route.ts is not in the inventory",
      "institution.faculty-exam-terms.second.get: app/api/institution/faculty-exam-terms-v2/route.ts is not in the inventory",
      "institution.faculty-exam-terms.second.post: app/api/institution/faculty-exam-terms-v2/route.ts is not in the inventory",
      "institution.faculty-exam-terms.second.student.get: app/api/institution/faculty-exam-terms-v2/student/route.ts is not in the inventory",
      "institution.faculty-exam-term-proposals.get: app/api/institution/faculty-exam-term-proposals/route.ts is not in the inventory",
      "institution.faculty-exam-term-proposals.post: app/api/institution/faculty-exam-term-proposals/route.ts is not in the inventory",
      "institution.faculty-exam-term-proposals.confirm.post: app/api/institution/faculty-exam-term-proposals/[proposalId]/confirm/route.ts is not in the inventory",
      "institution.faculty-exam-term-proposals.reject.post: app/api/institution/faculty-exam-term-proposals/[proposalId]/reject/route.ts is not in the inventory",
      "institution.course-rollouts.get: app/api/institution/course-rollouts/route.ts is not in the inventory",
      "institution.course-rollout.put: app/api/institution/course-rollouts/[courseId]/route.ts is not in the inventory",
      "institution.course-rollout.delete: app/api/institution/course-rollouts/[courseId]/route.ts is not in the inventory",
      "institution.assistant-setting.get: app/api/institution/assistant-setting/route.ts is not in the inventory",
      "work.milestones.get: app/api/works/[documentId]/milestones/route.ts is not in the inventory",
      "work.milestones.patch: app/api/works/[documentId]/milestones/[milestoneId]/route.ts is not in the inventory",
      "work.milestones.delete: app/api/works/[documentId]/milestones/[milestoneId]/route.ts is not in the inventory",
      "work.milestone-states.get: app/api/works/[documentId]/milestone-states/route.ts is not in the inventory",
      "work.milestones.details.patch: app/api/works/[documentId]/milestones/[milestoneId]/details/route.ts is not in the inventory",
      "work.milestones.submit.post: app/api/works/[documentId]/milestones/[milestoneId]/submit/route.ts is not in the inventory",
      "work.milestones.request-revision.post: app/api/works/[documentId]/milestones/[milestoneId]/request-revision/route.ts is not in the inventory",
      "work.milestones.approve.post: app/api/works/[documentId]/milestones/[milestoneId]/approve/route.ts is not in the inventory",
      "institution.milestone-template.get: app/api/institution/milestone-template/route.ts is not in the inventory",
      "institution.milestone-template.put: app/api/institution/milestone-template/route.ts is not in the inventory",
      "work.milestone-plan.get: app/api/works/[documentId]/milestone-plan/route.ts is not in the inventory",
      "work.milestone-plan.add.post: app/api/works/[documentId]/milestone-plan/milestones/route.ts is not in the inventory",
      "work.milestone-plan.apply-template.post: app/api/works/[documentId]/milestone-plan/apply-template/route.ts is not in the inventory",
      "institution.work-template.get: app/api/institution/work-templates/[workType]/route.ts is not in the inventory",
      "institution.work-template.put: app/api/institution/work-templates/[workType]/route.ts is not in the inventory",
      "institution.work-template-second.get: app/api/institution/work-templates/[workType]/v2/route.ts is not in the inventory",
      "institution.work-template-second.put: app/api/institution/work-templates/[workType]/v2/route.ts is not in the inventory",
      "teacher.assignment-template.put: app/api/teacher/assignments/[assignmentId]/template/route.ts is not in the inventory",
      "student.assignment-template.get: app/api/student/assignments/[assignmentId]/template/route.ts is not in the inventory",
      "student.assignment-template-second.get: app/api/student/assignments/[assignmentId]/template/v2/route.ts is not in the inventory",
      "student.assignment-title-page.get: app/api/student/assignments/[assignmentId]/title-page/route.ts is not in the inventory",
      "teacher.anonymous-grading.get: app/api/teacher/assignments/[assignmentId]/anonymous-grading/route.ts is not in the inventory",
      "teacher.anonymous-grading-second.get: app/api/teacher/assignments/[assignmentId]/anonymous-grading-v2/route.ts is not in the inventory",
      "teacher.anonymous-grading.put: app/api/teacher/assignments/[assignmentId]/anonymous-grading/route.ts is not in the inventory",
      "teacher.anonymous-grading.reveal.post: app/api/teacher/assignments/[assignmentId]/anonymous-grading/reveal/route.ts is not in the inventory",
      "student.assignment-format-rules.get: app/api/student/assignments/[assignmentId]/format-rules/route.ts is not in the inventory",
      "student.assignment-format-rules-second.get: app/api/student/assignments/[assignmentId]/format-rules/v2/route.ts is not in the inventory",
      "student.assignment-format-rules-third.get: app/api/student/assignments/[assignmentId]/format-rules/v3/route.ts is not in the inventory",
      "student.assignment-submission-citation-styles.get: app/api/student/assignments/[assignmentId]/submissions/citation-styles/route.ts is not in the inventory",
      "student.work-rules.get: app/api/student/assignments/[assignmentId]/work-rules/route.ts is not in the inventory",
      "student.work-rules.put: app/api/student/assignments/[assignmentId]/work-rules/route.ts is not in the inventory",
      "student.work-profile.get: app/api/student/assignments/[assignmentId]/work-profile/route.ts is not in the inventory",
      "student.work-profile.patch: app/api/student/assignments/[assignmentId]/work-profile/route.ts is not in the inventory",
      "teacher.work-profile.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/work-profile/route.ts is not in the inventory",
      "work.return-for-revision.post: app/api/works/[documentId]/return-for-revision/route.ts is not in the inventory",
      "teacher.returns-for-revision.post: app/api/teacher/assignments/[assignmentId]/returns-for-revision/route.ts is not in the inventory",
      "teacher.assignment-submission-ids.post: app/api/teacher/assignments/[assignmentId]/submission-ids/route.ts is not in the inventory",
      "work.submission-acceptance.get: app/api/works/[documentId]/submission-acceptance/route.ts is not in the inventory",
      "work.submission-acceptance.put: app/api/works/[documentId]/submission-acceptance/route.ts is not in the inventory",
      "institution.thesis-forms.get: app/api/institution/thesis-forms/route.ts is not in the inventory",
      "institution.thesis-forms.post: app/api/institution/thesis-forms/route.ts is not in the inventory",
      "institution.thesis-settings.get: app/api/institution/thesis-settings/route.ts is not in the inventory",
      "institution.thesis-settings.put: app/api/institution/thesis-settings/route.ts is not in the inventory",
      "work.thesis-forms.get: app/api/works/[documentId]/thesis-forms/route.ts is not in the inventory",
      "work.thesis-form.put: app/api/works/[documentId]/thesis-forms/[code]/route.ts is not in the inventory",
      "work.mentor-consent.get: app/api/works/[documentId]/mentor-consent/route.ts is not in the inventory",
      "work.mentor-consent.put: app/api/works/[documentId]/mentor-consent/route.ts is not in the inventory",
      "work.thesis-stage.get: app/api/works/[documentId]/thesis-stage/route.ts is not in the inventory",
      "work.thesis-stage.put: app/api/works/[documentId]/thesis-stage/route.ts is not in the inventory",
      "work.repository-package.get: app/api/works/[documentId]/repository-package/route.ts is not in the inventory",
      "work.repository-package-second.get: app/api/works/[documentId]/repository-package/v2/route.ts is not in the inventory",
      "work.thesis-topic.get: app/api/works/[documentId]/thesis-topic/route.ts is not in the inventory",
      "work.thesis-topic.put: app/api/works/[documentId]/thesis-topic/route.ts is not in the inventory",
      "work.thesis-topic-decision.post: app/api/works/[documentId]/thesis-topic/decision/route.ts is not in the inventory",
      "work.repository-details.get: app/api/works/[documentId]/repository-details/route.ts is not in the inventory",
      "work.repository-details.put: app/api/works/[documentId]/repository-details/route.ts is not in the inventory",
      "work.thesis-committee.get: app/api/works/[documentId]/thesis-committee/route.ts is not in the inventory",
      "work.thesis-committee.put: app/api/works/[documentId]/thesis-committee/route.ts is not in the inventory",
      "institution.thesis-overview.get: app/api/institution/thesis-overview/route.ts is not in the inventory",
      "institution.thesis-report.get: app/api/institution/thesis-overview/report/route.ts is not in the inventory",
      "institution.thesis-report-csv.get: app/api/institution/thesis-overview/report/csv/route.ts is not in the inventory",
      "institution.thesis-report-filtered.get: app/api/institution/thesis-overview/report/filtered/route.ts is not in the inventory",
      "institution.thesis-report-filtered-csv.get: app/api/institution/thesis-overview/report/filtered/csv/route.ts is not in the inventory",
      "institution.thesis-report-totals-csv.get: app/api/institution/thesis-overview/report/totals/csv/route.ts is not in the inventory",
      "practice.placements.post: app/api/practice/placements/route.ts is not in the inventory",
      "practice.placements.get: app/api/practice/placements/route.ts is not in the inventory",
      "practice.entries.get: app/api/practice/placements/[placementId]/entries/route.ts is not in the inventory",
      "practice.entries.post: app/api/practice/placements/[placementId]/entries/route.ts is not in the inventory",
      "practice.signoffs.post: app/api/practice/placements/[placementId]/signoffs/route.ts is not in the inventory",
      "practice.signoffs.get: app/api/practice/placements/[placementId]/signoffs/route.ts is not in the inventory",
      "student.addin-link.post: app/api/student/assignments/[assignmentId]/addin-link/route.ts is not in the inventory",
      "student.addin-link.get: app/api/student/assignments/[assignmentId]/addin-link/route.ts is not in the inventory",
      "student.addin-link.delete: app/api/student/assignments/[assignmentId]/addin-link/route.ts is not in the inventory",
      "student.addin-record.get: app/api/student/assignments/[assignmentId]/addin-records/[recordId]/route.ts is not in the inventory",
      "addin.pair.post: app/api/addin/pair/route.ts is not in the inventory",
      "addin.records.post: app/api/addin/records/route.ts is not in the inventory",
      "support.network-tools.get: app/api/network-tools/route.ts is not in the inventory",
      "support.network-tool-runs.post: app/api/network-tools/[tool]/runs/route.ts is not in the inventory",
      "ops.infrastructure-permissions.get: app/api/ops/infrastructure-permissions/route.ts is not in the inventory",
      "ops.infrastructure-permissions.post: app/api/ops/infrastructure-permissions/route.ts is not in the inventory",
      "ops.infrastructure-revocations.post: app/api/ops/infrastructure-permissions/revocations/route.ts is not in the inventory",
      "infrastructure.permission.get: app/api/infrastructure/permission/route.ts is not in the inventory",
      "ops.institution-exits.get: app/api/ops/institution-exits/route.ts is not in the inventory",
      "ops.institution-exits.post: app/api/ops/institution-exits/route.ts is not in the inventory",
      "ops.institution-exit-runs.post: app/api/ops/institution-exits/runs/route.ts is not in the inventory",
      "app-admin.me.get: app/api/app-admin/route.ts is not in the inventory",
      "teacher.feedback-snippets.get: app/api/teacher/feedback-snippets/route.ts is not in the inventory",
      "teacher.feedback-snippets.post: app/api/teacher/feedback-snippets/route.ts is not in the inventory",
      "teacher.feedback-snippets.put: app/api/teacher/feedback-snippets/[snippetId]/route.ts is not in the inventory",
      "teacher.feedback-snippets.delete: app/api/teacher/feedback-snippets/[snippetId]/route.ts is not in the inventory",
      "lekta.faculty-requests.post: app/api/lekta/faculty-requests/route.ts is not in the inventory",
      "app-admin.lekta-faculty-requests.get: app/api/app-admin/lekta-faculty-requests/route.ts is not in the inventory",
      "app-admin.lekta-editor-repair.get: app/api/app-admin/lekta-editor-repair/route.ts is not in the inventory",
      "app-admin.lekta-editor-repair.put: app/api/app-admin/lekta-editor-repair/[slug]/route.ts is not in the inventory",
      "lekta.editor-repair.get: app/api/lekta/editor-repair/route.ts is not in the inventory",
      "infrastructure.metrics.get: app/api/infrastructure/metrics/route.ts is not in the inventory",
      "peer-review.round.put: app/api/teacher/assignments/[assignmentId]/peer-review/route.ts is not in the inventory",
      "peer-review.round.get: app/api/teacher/assignments/[assignmentId]/peer-review/route.ts is not in the inventory",
      "peer-review.allocate.post: app/api/teacher/assignments/[assignmentId]/peer-review/allocations/route.ts is not in the inventory",
      "peer-review.teacher-overview.get: app/api/teacher/assignments/[assignmentId]/peer-review/overview/route.ts is not in the inventory",
      "peer-review.review-withdrawal.post: app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/withdrawal/route.ts is not in the inventory",
      "student.peer-review-tasks.get: app/api/student/assignments/[assignmentId]/peer-review/tasks/route.ts is not in the inventory",
      "student.peer-review-work.get: app/api/student/peer-review/tasks/[taskId]/work/route.ts is not in the inventory",
      "student.peer-review.post: app/api/student/peer-review/tasks/[taskId]/review/route.ts is not in the inventory",
      "student.peer-reviews-received.get: app/api/student/assignments/[assignmentId]/peer-review/received/route.ts is not in the inventory",
      "peer-review.review.get: app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/route.ts is not in the inventory",
      "peer-review.moderation.post: app/api/teacher/assignments/[assignmentId]/peer-review/reviews/[reviewId]/moderation/route.ts is not in the inventory",
      "student.peer-review-response.post: app/api/student/assignments/[assignmentId]/peer-review/reviews/[reviewId]/response/route.ts is not in the inventory",
      "peer-review.calibration-sample.post: app/api/teacher/assignments/[assignmentId]/peer-review/calibration-samples/route.ts is not in the inventory",
      "peer-review.calibration-overview.get: app/api/teacher/assignments/[assignmentId]/peer-review/calibration/route.ts is not in the inventory",
      "student.peer-review-calibration.get: app/api/student/assignments/[assignmentId]/peer-review/calibration/route.ts is not in the inventory",
      "student.peer-review-calibration-rating.post: app/api/student/assignments/[assignmentId]/peer-review/calibration/[sampleId]/rating/route.ts is not in the inventory",
      "student.peer-review-usefulness.post: app/api/student/assignments/[assignmentId]/peer-review/reviews/[reviewId]/usefulness/route.ts is not in the inventory",
      "student.qual-codes.get: app/api/student/qual/codes/route.ts is not in the inventory",
      "student.qual-codes.post: app/api/student/qual/codes/route.ts is not in the inventory",
      "student.qual-code.patch: app/api/student/qual/codes/[id]/route.ts is not in the inventory",
      "student.qual-code.delete: app/api/student/qual/codes/[id]/route.ts is not in the inventory",
      "analysis.catalogue.get: app/api/analysis/catalogue/route.ts is not in the inventory",
      "analysis.runs.post: app/api/analysis/runs/route.ts is not in the inventory",
      "ops.events.get: app/api/ops/events/route.ts is not in the inventory",
      "ops.alarms.get: app/api/ops/alarms/route.ts is not in the inventory",
      "ops.alarm-acknowledgments.post: app/api/ops/alarms/acknowledgments/route.ts is not in the inventory",
      "ops.incidents.get: app/api/ops/incidents/route.ts is not in the inventory",
      "ops.incidents.post: app/api/ops/incidents/route.ts is not in the inventory",
      "ops.incident-updates.post: app/api/ops/incidents/updates/route.ts is not in the inventory",
      "platform.service-notices.get: app/api/service-notices/route.ts is not in the inventory",
      "ops.operator-actions.get: app/api/ops/operator-actions/route.ts is not in the inventory",
      "institution.operator-actions.get: app/api/institution/operator-actions/route.ts is not in the inventory",
      "ops.operator-actions-second.get: app/api/ops/operator-actions-v2/route.ts is not in the inventory",
      "institution.operator-actions-second.get: app/api/institution/operator-actions-v2/route.ts is not in the inventory",
      "institution.assignment-late-submission.put: app/api/institution/assignments/[assignmentId]/late-submission/route.ts is not in the inventory",
      "student.assignment-late-submission.get: app/api/student/assignments/[assignmentId]/late-submission/route.ts is not in the inventory",
      "teacher.assignment-late-submission.get: app/api/teacher/assignments/[assignmentId]/late-submission/route.ts is not in the inventory",
      "teacher.assignment-late-rule.put: app/api/teacher/assignments/[assignmentId]/late-rule/route.ts is not in the inventory",
      "teacher.assignment-late-rule.get: app/api/teacher/assignments/[assignmentId]/late-rule/route.ts is not in the inventory",
      "student.assignment-late-rule.get: app/api/student/assignments/[assignmentId]/late-rule/route.ts is not in the inventory",
      "teacher.late-submissions.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/late-submissions/route.ts is not in the inventory",
      "student.late-submissions.get: app/api/student/assignments/[assignmentId]/late-submissions/route.ts is not in the inventory",
      "teacher.assignment-source-rule.put: app/api/teacher/assignments/[assignmentId]/source-rule/route.ts is not in the inventory",
      "teacher.assignment-source-rule.get: app/api/teacher/assignments/[assignmentId]/source-rule/route.ts is not in the inventory",
      "student.assignment-source-rule.get: app/api/student/assignments/[assignmentId]/source-rule/route.ts is not in the inventory",
      "student.work-own-reuse.get: app/api/student/works/[documentId]/own-reuse/[earlierDocumentId]/route.ts is not in the inventory",
      "teacher.submission-contents.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-contents/route.ts is not in the inventory",
      "student.submission-contents.get: app/api/student/assignments/[assignmentId]/submission-contents/route.ts is not in the inventory",
      "teacher.submission-reflections.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/submission-reflections/route.ts is not in the inventory",
      "student.submission-reflections.get: app/api/student/assignments/[assignmentId]/submission-reflections/route.ts is not in the inventory",
      "student.submission-reflection.post: app/api/student/assignments/[assignmentId]/submission-reflections/route.ts is not in the inventory",
      "student.assignment-submission-reconstruction.get: app/api/student/assignments/[assignmentId]/submission-reconstruction/route.ts is not in the inventory",
      "teacher.course-assistant.get: app/api/teacher/courses/[courseId]/assistant/route.ts is not in the inventory",
      "teacher.course-assistant.put: app/api/teacher/courses/[courseId]/assistant/route.ts is not in the inventory",
      "student.assignment-assistant.get: app/api/student/assignments/[assignmentId]/assistant/route.ts is not in the inventory",
      "student.assignment-assistant-requests.get: app/api/student/assignments/[assignmentId]/assistant/requests/route.ts is not in the inventory",
      "institution.assistant-request-limit.get: app/api/institution/assistant/request-limit/route.ts is not in the inventory",
      "institution.assistant-request-limit.put: app/api/institution/assistant/request-limit/route.ts is not in the inventory",
      "student.practice-feedback.post: app/api/student/assignments/[assignmentId]/practice-feedback/route.ts is not in the inventory",
      "teacher.practice-feedback.get: app/api/teacher/assignments/[assignmentId]/practice-feedback/route.ts is not in the inventory",
      "teacher.practice-feedback.put: app/api/teacher/assignments/[assignmentId]/practice-feedback/route.ts is not in the inventory",
      "profile.upcoming-deadlines.get: app/api/me/upcoming-deadlines/route.ts is not in the inventory",
      "student.calendar-feed.get: app/api/student/calendar-feed/route.ts is not in the inventory",
      "student.calendar-feed.post: app/api/student/calendar-feed/route.ts is not in the inventory",
      "student.calendar-feed-courses.post: app/api/student/calendar-feed/courses/route.ts is not in the inventory",
      "student.calendar-feed.delete: app/api/student/calendar-feed/route.ts is not in the inventory",
      "public.calendar-feed.get: app/api/public/calendar/[token]/route.ts is not in the inventory",
      "teacher.deadline-calendar.get: app/api/teacher/deadline-calendar/route.ts is not in the inventory",
      "teacher.pending-summary.get: app/api/teacher/pending-summary/route.ts is not in the inventory",
      "teacher.pending-summary-second.get: app/api/teacher/pending-summary-v2/route.ts is not in the inventory",
      "evidence.log-inclusion.get: app/api/evidence/log/inclusion/route.ts is not in the inventory",
      "evidence.log-consistency.get: app/api/evidence/log/consistency/route.ts is not in the inventory",
      "evidence.log-keys.get: app/api/evidence/log/keys/route.ts is not in the inventory",
      "student.questionnaires.get: app/api/student/questionnaires/route.ts is not in the inventory",
      "student.questionnaire.get: app/api/student/questionnaires/[id]/route.ts is not in the inventory",
      "student.questionnaire-responses.post: app/api/student/questionnaires/[id]/responses/route.ts is not in the inventory",
      "teacher.questionnaire-manual-responses.post: app/api/teacher/questionnaires/[id]/responses/manual/route.ts is not in the inventory",
      "teacher.questionnaire-export.get: app/api/teacher/questionnaires/[id]/export/route.ts is not in the inventory",
      "teacher.questionnaire-results.post: app/api/teacher/questionnaires/[id]/results/route.ts is not in the inventory",
      "teacher.questionnaire-results.delete: app/api/teacher/questionnaires/[id]/results/route.ts is not in the inventory",
      "teacher.questionnaire-results.get: app/api/teacher/questionnaires/[id]/results/route.ts is not in the inventory",
      "student.questionnaire-results.list.get: app/api/student/questionnaire-results/route.ts is not in the inventory",
      "student.questionnaire-results.get: app/api/student/questionnaires/[id]/results/route.ts is not in the inventory",
      "collaboration.suggestions-list.post: app/api/suggestions/list/route.ts is not in the inventory",
      "collaboration.suggestions-list-reasons.post: app/api/suggestions/list-with-reasons/route.ts is not in the inventory",
      "collaboration.suggestions.post: app/api/suggestions/route.ts is not in the inventory",
      "collaboration.suggestion-accept.post: app/api/suggestions/accept/route.ts is not in the inventory",
      "collaboration.suggestion-reject.post: app/api/suggestions/reject/route.ts is not in the inventory",
      "collaboration.suggestion-origins.post: app/api/suggestions/origins/route.ts is not in the inventory",
      "student.qual-materials.get: app/api/student/qual/materials/route.ts is not in the inventory",
      "student.qual-materials.post: app/api/student/qual/materials/route.ts is not in the inventory",
      "student.qual-material.get: app/api/student/qual/materials/[id]/route.ts is not in the inventory",
      "student.qual-material.delete: app/api/student/qual/materials/[id]/route.ts is not in the inventory",
      "student.qual-segments.get: app/api/student/qual/materials/[id]/segments/route.ts is not in the inventory",
      "student.qual-segments.post: app/api/student/qual/materials/[id]/segments/route.ts is not in the inventory",
      "student.qual-segment.delete: app/api/student/qual/segments/[id]/route.ts is not in the inventory",
      "student.qual-export.get: app/api/student/qual/export/route.ts is not in the inventory",
      "student.research-attachments.post: app/api/student/assignments/[assignmentId]/research-attachments/route.ts is not in the inventory",
      "student.research-attachments.get: app/api/student/assignments/[assignmentId]/research-attachments/route.ts is not in the inventory",
      "student.research-attachment.put: app/api/student/research-attachments/[attachmentId]/route.ts is not in the inventory",
      "work.research-attachment.get: app/api/research-attachments/[attachmentId]/route.ts is not in the inventory",
      "teacher.research-attachments.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/research-attachments/route.ts is not in the inventory",
      "student.work-drawings.post: app/api/student/assignments/[assignmentId]/drawings/route.ts is not in the inventory",
      "student.work-drawing-versions.post: app/api/student/drawings/[drawingId]/versions/route.ts is not in the inventory",
      "student.work-drawings.get: app/api/student/assignments/[assignmentId]/drawings/route.ts is not in the inventory",
      "teacher.work-drawings.get: app/api/teacher/assignments/[assignmentId]/students/[studentId]/drawings/route.ts is not in the inventory",
      "work.work-drawing-preview.get: app/api/work-drawing-versions/[versionId]/preview/route.ts is not in the inventory",
      "work.work-drawing-file.get: app/api/work-drawing-versions/[versionId]/file/route.ts is not in the inventory",
      "work.replay-drawing-versions.get: app/api/works/[documentId]/replay-drawing-versions/route.ts is not in the inventory",
      "student.assessment-objections.get: app/api/works/[documentId]/assessment-objections/route.ts is not in the inventory",
      "student.assessment-objection.post: app/api/works/[documentId]/assessment-objections/route.ts is not in the inventory",
      "teacher.assessment-objections.get: app/api/teacher/assignments/[assignmentId]/assessment-objections/route.ts is not in the inventory",
      "teacher.assessment-objection-answer.post: app/api/teacher/assignments/[assignmentId]/assessment-objections/[objectionId]/answer/route.ts is not in the inventory",
      "notifications.assessment-objections.list.get: app/api/notifications/assessment-objections/route.ts is not in the inventory",
      "institution.assessment-objection-trail.get: app/api/institution/assessment-objection-trail/route.ts is not in the inventory",
      "teacher.reading-progress.get: app/api/teacher/works/[documentId]/reading-progress/route.ts is not in the inventory",
      "teacher.reading-progress.put: app/api/teacher/works/[documentId]/reading-progress/route.ts is not in the inventory",
      "teacher.work.submission-version.get: app/api/teacher/works/[documentId]/submission-versions/[revision]/route.ts is not in the inventory",
      "teacher.version-reading-progress.get: app/api/teacher/works/[documentId]/submission-versions/[revision]/reading-progress/route.ts is not in the inventory",
      "teacher.version-reading-progress.put: app/api/teacher/works/[documentId]/submission-versions/[revision]/reading-progress/route.ts is not in the inventory",
      "teacher.consultation-record-confirmation.post: app/api/teacher/works/[documentId]/consultation-records/[recordId]/confirmation/route.ts is not in the inventory",
      "teacher.consultation-record-confirmations.get: app/api/teacher/works/[documentId]/consultation-record-confirmations/route.ts is not in the inventory",
      "teacher.consultation-minutes-export.get: app/api/teacher/works/[documentId]/consultation-records/[recordId]/minutes/route.ts is not in the inventory",
      "work.report-exclusions.get: app/api/works/[documentId]/report-exclusions/route.ts is not in the inventory",
      "work.report-exclusions.post: app/api/works/[documentId]/report-exclusions/route.ts is not in the inventory",
      "work.report-exclusion-restore.post: app/api/works/[documentId]/report-exclusions/[exclusionId]/restore/route.ts is not in the inventory",
      "teacher.assignment-similarity.get: app/api/teacher/assignments/[assignmentId]/similarity-settings/route.ts is not in the inventory",
      "teacher.assignment-similarity.put: app/api/teacher/assignments/[assignmentId]/similarity-settings/route.ts is not in the inventory",
      "work.similarity.get: app/api/works/[documentId]/similarity/route.ts is not in the inventory",
      "work.similarity.post: app/api/works/[documentId]/similarity/route.ts is not in the inventory",
      "work.similarity-source.get: app/api/works/[documentId]/similarity/sources/[sourceId]/route.ts is not in the inventory",
      "work.similarity-exclusions.post: app/api/works/[documentId]/similarity/exclusions/route.ts is not in the inventory",
      "work.similarity-exclusion-restore.post: app/api/works/[documentId]/similarity/exclusions/[exclusionId]/restore/route.ts is not in the inventory",
      "lti.initiation.get: app/api/lti/initiation/route.ts is not in the inventory",
      "lti.initiation.post: app/api/lti/initiation/route.ts is not in the inventory",
      "lti.launch.post: app/api/lti/launch/route.ts is not in the inventory",
      "lti.jwks.get: app/api/lti/jwks/route.ts is not in the inventory",
      "lti.launch-claim.post: app/api/lti/launch/claim/route.ts is not in the inventory",
      "lti.resource-link.post: app/api/lti/launches/[launchId]/resource-link/route.ts is not in the inventory",
      "lti.deep-link.post: app/api/lti/launches/[launchId]/deep-link/route.ts is not in the inventory",
      "lti.scores.post: app/api/lti/assignments/[assignmentId]/scores/route.ts is not in the inventory",
      "lti.members.get: app/api/lti/assignments/[assignmentId]/members/route.ts is not in the inventory",
    ]);
    const clash = { "app/api/health/route.ts": { methods: ["GET"] as const } };
    expect(
      checkInventory(ROUTES, INVENTORY, PENDING, FALLBACK_FILE, { ...SERVER_SOURCES, ...clash }),
    ).toEqual(["app/api/health/route.ts: server source is also in the inventory"]);
  });

  it("maps inventory files to /api/v1 paths", () => {
    expect(pathOf("app/api/health/route.ts")).toBe("/api/v1/health");
    expect(pathOf("app/api/live/[documentId]/route.ts")).toBe("/api/v1/live/{documentId}");
  });
});

describe("every route is complete", () => {
  it.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
    expect(checkRoute(route)).toEqual([]);
    expect(route.summary.length).toBeGreaterThan(0);
  });

  it("refuses a route with a bad key, a duplicate error, a body without limit and no success", () => {
    const bad = defineRoute({
      id: "platform.bad.post",
      method: "POST",
      path: "/api/v1/bad",
      inventory: "app/api/bad/route.ts",
      access: "anyone",
      summary: "bad",
      request: { body: Type.Object({}) },
      responses: [],
      errors: [{ status: 400, code: "invalid", key: "Neispravno." }, error(400, "invalid")],
    });
    expect(checkRoute(bad)).toEqual([
      "platform.bad.post: body without type or limit",
      "platform.bad.post: no success response",
      "platform.bad.post: error key Neispravno.",
      "platform.bad.post: duplicate error 400 invalid",
    ]);
  });

  it("refuses an error whose key is not the one of ERROR_MESSAGE_KEYS", () => {
    const health = ROUTES.find((r) => r.id === "platform.health.get") as RouteContract;
    const route = (errors: RouteContract["errors"]) =>
      checkRoute(defineRoute({ ...health, id: "platform.keys.get", errors }));
    expect(route([{ status: 404, code: "not_found", key: "errors.not_found" }])).toEqual([
      "platform.keys.get: error key errors.not_found",
    ]);
    expect(route([{ status: 400, code: "x", key: "errors.x" }])).toEqual([
      "platform.keys.get: error key errors.x",
    ]);
    expect(() => error(400, "x")).toThrow(/no message key for x/u);
  });
});

describe("server/contracts imports only the schema library", () => {
  const sources = readdirSync(CONTRACTS_DIR, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
  );

  it.each(sources)("%s", (file) => {
    const text = readFileSync(join(CONTRACTS_DIR, file), "utf8");
    const specifiers = [...text.matchAll(IMPORT_RE)].map((m) => m[1] ?? "");
    for (const spec of specifiers) {
      const target = resolve(dirname(join(CONTRACTS_DIR, file)), spec);
      const inside = spec.startsWith(".") && !relative(CONTRACTS_DIR, target).startsWith("..");
      const allowed = inside || spec === "@sinclair/typebox";
      // The generated fake server is the one file that may use node:http, and
      // node:fs to read its vectors.json.
      expect(
        allowed ||
          (file === join("generated", "fake-server", "index.ts") &&
            (spec === "node:http" || spec === "node:fs")),
        `${file}: ${spec}`,
      ).toBe(true);
    }
  });
});

describe("generated/index.ts loads without Node built-ins", () => {
  it("no module reachable from it imports node:", () => {
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(file, "utf8");
      for (const [, spec = ""] of text.matchAll(IMPORT_RE)) {
        expect(spec.startsWith("node:"), `${relative(CONTRACTS_DIR, file)}: ${spec}`).toBe(false);
        if (spec.startsWith(".")) visit(resolve(dirname(file), spec));
      }
    };
    visit(join(OUT_DIR, "index.ts"));
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("generated validators", () => {
  const id = "profile.interface-locale.post";
  it.each([
    [{ locale: "hr" }, true],
    [{ locale: "en" }, true],
    [{ locale: "de" }, false],
    [{ locale: "hr", extra: 1 }, false],
    [{ locale: 1 }, false],
    [{}, false],
    [null, false],
    [["hr"], false],
  ])("body %j -> %s", (value, ok) => {
    expect(validateInput(id, "body", value)).toBe(ok);
  });

  it("a route without a schema accepts no body and an empty query", () => {
    expect(validateInput("platform.health.get", "body", undefined)).toBe(true);
    expect(validateInput("platform.health.get", "body", {})).toBe(false);
    expect(validateInput("platform.health.get", "query", {})).toBe(true);
    expect(validateInput("platform.health.get", "query", { a: "1" })).toBe(false);
  });

  it("login and back-channel logout ignore extra keys, like the Ductus routes", () => {
    expect(
      validateInput("auth.login.get", "query", { returnTo: "/x".repeat(2000), utm: "1" }),
    ).toBe(true);
    expect(
      validateInput("auth.backchannel-logout.post", "body", { logout_token: "t", extra: "1" }),
    ).toBe(true);
    expect(validateInput("auth.backchannel-logout.post", "body", { extra: "1" })).toBe(false);
  });
});

describe("generated client", () => {
  function fakeFetch(status: number, body?: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: URL, init: RequestInit) => {
      calls.push({ url: url.href, init });
      const headers = body === undefined ? {} : { "content-type": "application/json" };
      return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
    }) as unknown as typeof fetch;
    return { calls, impl };
  }

  it("sends JSON under /api/v1 and returns the body", async () => {
    const f = fakeFetch(200, { locale: "en" });
    const call = createClient("https://api.primjer.invalid", f.impl);
    const res = await call("profile.interface-locale.post", {
      params: undefined,
      query: undefined,
      body: { locale: "en" },
    });
    expect(res).toEqual({ ok: true, status: 200, body: { locale: "en" }, headers: {} });
    expect(f.calls[0]?.url).toBe("https://api.primjer.invalid/api/v1/profile/interface-locale");
    expect(f.calls[0]?.init).toMatchObject({
      method: "POST",
      body: '{"locale":"en"}',
      redirect: "manual",
    });
  });

  it("reads the code from `code` first (problem body, S-1L.3), never falls back on an unknown one", async () => {
    const id = "profile.interface-locale.post";
    const input = { params: undefined, query: undefined, body: { locale: "hr" as const } };
    const c = async (status: number, body?: unknown) =>
      (await createClient("https://a.invalid", fakeFetch(status, body).impl)(id, input)) as {
        code?: string;
      };
    expect((await c(500, { code: "internal" })).code).toBe("internal");
    const problem = {
      error: "invalid_input",
      code: "invalid_input",
      messageKey: "errors.invalidInput",
      status: 422,
      requestId: "0f0e0d0c-0b0a-4908-8706-050403020100",
    };
    expect(await c(422, problem)).toEqual({ ok: false, status: 422, code: "invalid_input" });
    // `code` wins over `error` and `status`, both ways.
    expect((await c(500, { code: "made_up", error: "internal" })).code).toBe("unexpected");
    expect((await c(403, { code: "made_up", error: "cross_site" })).code).toBe("unexpected");
    expect((await c(403, { code: "cross_site", error: "made_up" })).code).toBe("cross_site");
    expect((await c(503, { code: "internal", error: "internal" })).code).toBe("unexpected");
    const ready = createClient(
      "https://a.invalid",
      fakeFetch(503, { status: "draining", code: "made_up" }).impl,
    );
    expect(
      await ready("platform.ready.get", { params: undefined, query: undefined, body: undefined }),
    ).toMatchObject({ code: "unexpected" });
    // A `code` that is not a string is not a code: the next field names it.
    expect((await c(500, { code: 500, error: "internal" })).code).toBe("internal");
  });

  it("maps errors to contract codes, unknown ones to unexpected", async () => {
    const id = "profile.interface-locale.post";
    const input = { params: undefined, query: undefined, body: { locale: "hr" as const } };
    const c = (status: number, body?: unknown) =>
      createClient("https://a.invalid", fakeFetch(status, body).impl)(id, input);
    expect(await c(403, { error: "cross_site" })).toEqual({
      ok: false,
      status: 403,
      code: "cross_site",
    });
    expect(await c(422)).toEqual({ ok: false, status: 422, code: "invalid_input" });
    expect(await c(403, { error: "made_up" })).toEqual({
      ok: false,
      status: 403,
      code: "unexpected",
    });
    expect(await c(422, { error: "made_up" })).toEqual({
      ok: false,
      status: 422,
      code: "unexpected",
    });
    expect(await c(500)).toEqual({ ok: false, status: 500, code: "unexpected" });
    // The shared 500 internal (DAN-776) only when the body names it.
    expect(await c(500, { error: "internal" })).toEqual({
      ok: false,
      status: 500,
      code: "internal",
    });
    expect(await c(500, { error: "made_up" })).toEqual({
      ok: false,
      status: 500,
      code: "unexpected",
    });
    expect(await c(503, { error: "internal" })).toEqual({
      ok: false,
      status: 503,
      code: "unexpected",
    });
    const ready = createClient("https://a.invalid", fakeFetch(503, { status: "draining" }).impl);
    expect(
      await ready("platform.ready.get", { params: undefined, query: undefined, body: undefined }),
    ).toEqual({
      ok: false,
      status: 503,
      code: "draining",
    });
  });

  it("returns the contracted redirect headers: location and every set-cookie", async () => {
    const headers = new Headers({
      location: "https://idp.primjer.invalid/authorize",
      "x-other": "1",
    });
    headers.append("set-cookie", "a=1; HttpOnly");
    headers.append("set-cookie", "b=2; HttpOnly");
    const impl = (async () =>
      new Response(null, { status: 303, headers })) as unknown as typeof fetch;
    const res = await createClient("https://a.invalid", impl)("auth.login.get", {
      params: undefined,
      query: {},
      body: undefined,
    });
    expect(res).toEqual({
      ok: true,
      status: 303,
      body: undefined,
      headers: {
        location: "https://idp.primjer.invalid/authorize",
        "set-cookie": ["a=1; HttpOnly", "b=2; HttpOnly"],
      },
    });
  });

  it("leaves out an undefined query value", async () => {
    const f = fakeFetch(303);
    await createClient("https://a.invalid", f.impl)("auth.login.get", {
      params: undefined,
      query: { returnTo: undefined } as unknown as { returnTo?: string },
      body: undefined,
    });
    expect(f.calls[0]?.url).toBe("https://a.invalid/api/v1/auth/login");
  });

  it("sends the back-channel logout token as a form", async () => {
    const f = fakeFetch(200);
    const res = await createClient("https://a.invalid", f.impl)("auth.backchannel-logout.post", {
      params: undefined,
      query: undefined,
      body: { logout_token: "izmisljeni.token" },
    });
    expect(res).toEqual({ ok: true, status: 200, body: undefined, headers: {} });
    expect(f.calls[0]?.init.body).toBe("logout_token=izmisljeni.token");
    expect(f.calls[0]?.init.headers).toEqual({
      "content-type": "application/x-www-form-urlencoded",
    });
  });
});

// ARH-S8c: while the name is hidden, the answer takes only the fields listed for it.
describe("the withheld answers", () => {
  type Body = Record<string, unknown>;
  const withheld = (id: string, state: string) => {
    const { vectors } = JSON.parse(
      readFileSync(new URL(`./vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: { response: { body: Body } }[] };
    const { responses } = ROUTES.find((route) => route.id === id)! as RouteContract;
    const schema = (responses.find(({ status }) => status === 200) as { body: TSchema }).body;
    const bodyOf = (name: string) =>
      vectors.find(({ response }) => response.body.state === name)!.response.body;
    return {
      schema,
      body: bodyOf(state),
      bodyOf,
      accepts: (value: Body) => Value.Check(schema, value),
    };
  };

  // Every key of the state's schema, at all levels: a field added at the source of a
  // referenced schema changes this list.
  const keysOf = (schema: TSchema, state: string) => {
    const paths = new Set<string>();
    const walk = (node: TSchema, path: string) => {
      for (const member of (node.anyOf ?? []) as TSchema[]) walk(member, path);
      if (node.items !== undefined) walk(node.items as TSchema, `${path}[]`);
      if (node.type === "object") expect(node.additionalProperties, path).toBe(false);
      for (const [key, value] of Object.entries((node.properties ?? {}) as Body)) {
        const next = path === "" ? key : `${path}.${key}`;
        paths.add(next);
        walk(value as TSchema, next);
      }
    };
    const members = (schema.anyOf as TSchema[]).filter(
      (member) => (member.properties as { state: TSchema }).state.const === state,
    );
    expect(members).toHaveLength(1);
    walk(members[0]!, "");
    return [...paths].toSorted();
  };

  it.each([
    ["zadrzano_ceka", ["revision", "state"]],
    ["zadrzano", ["assignmentVersion", "evidenceRecord", "revision", "state"]],
  ])("%s has no deadline, no id, no day or time and no receipt", (state, keys) => {
    const { schema, body, bodyOf, accepts } = withheld(
      "teacher.submission-receipt-second.get",
      state,
    );
    expect(keysOf(schema, state)).toEqual(keys);
    expect(accepts(body)).toBe(true);
    for (const whole of ["ceka", "potvrdeno"])
      expect(accepts({ ...bodyOf(whole), state }), whole).toBe(false);
    for (const extra of [
      { dueAt: "2026-12-20T22:59:00.000000Z" },
      { dueAt: null },
      { afterDeadline: false },
      { principalId: "e1000000-0000-4000-8000-000000000002" },
      { submissionId: "e1000000-0000-4000-8000-000000000003" },
      { documentId: "izmisljeni-rad-1" },
      { requestedAt: "2026-12-20T21:14:05.123456Z" },
      { requestedOn: "2026-12-20" },
      { payloadDigestSha256: "a".repeat(64) },
      { receipt: null },
    ])
      expect(accepts({ ...body, ...extra }), JSON.stringify(extra)).toBe(false);
  });

  describe("the declaration has no id, no hash and no exact time", () => {
    const { schema, body, bodyOf, accepts } = withheld(
      "teacher.declaration-fourth.get",
      "withheld",
    );
    const payload = body.payload as Body & { ai: Body & { attachments: Body[] } };
    const [conversation, external] = payload.ai.attachments as [Body, Body];
    const uuid = "e1000000-0000-4000-8000-000000000002";
    const sha256 = "a".repeat(64);
    const transfer = { aiTransferId: uuid, aiTransferSha256: sha256 };
    const inPayload = (extra: Body) => ({ ...body, payload: { ...payload, ...extra } });
    const inAi = (extra: Body) => inPayload({ ai: { ...payload.ai, ...extra } });
    const attached = (item: Body, extra: Body = {}) =>
      inAi({ attachments: [{ ...item, ...extra }] });

    const wholeConversation = {
      conversationId: uuid,
      throughSeq: 4,
      messagesSha256: sha256,
      reason: "student_added",
    };
    const wholeExternal = {
      externalAttachmentId: uuid,
      format: "text/plain",
      byteLength: 2048,
      contentSha256: sha256,
      reason: "external_upload",
    };
    const bound = bodyOf("bound") as Body & { payload: Body & { ai: Body } };

    it("has exactly the listed keys at every level", () => {
      expect(keysOf(schema, "withheld")).toEqual([
        "ai",
        "ai.hasUnbound",
        "declarationSha256",
        "payload",
        "payload.ai",
        "payload.ai.attachments",
        "payload.ai.attachments[].format",
        "payload.ai.attachments[].reason",
        "payload.ai.declaredTools",
        "payload.ai.declaredTools[].phaseText",
        "payload.ai.declaredTools[].purposeText",
        "payload.ai.declaredTools[].toolLabel",
        "payload.ai.hasRecorded",
        "payload.ai.use",
        "payload.assignmentId",
        "payload.assignmentVersion",
        "payload.declarationSchema",
        "payload.form",
        "payload.form.formId",
        "payload.form.formSha256",
        "payload.form.formVersion",
        "payload.humanHelp",
        "payload.humanHelp.entries",
        "payload.humanHelp.entries[].kind",
        "payload.humanHelp.entries[].text",
        "payload.humanHelp.received",
        "payload.ownWork",
        "payload.ownWork.confirmed",
        "payload.revision",
        "question",
        "question.questionId",
        "question.text",
        "questionAnswer",
        "questionAnswer.questionId",
        "questionAnswer.questionText",
        "questionAnswer.text",
        "state",
      ]);
    });

    it("refuses attachments and a payload that are whole in bound", () => {
      const inBound = (attachments: Body[]) => ({
        ...bound,
        payload: { ...bound.payload, ai: { ...bound.payload.ai, attachments } },
      });
      // The same values are valid in bound, so only the withheld state refuses them.
      expect(accepts(inBound([wholeConversation, wholeExternal]))).toBe(true);
      expect(accepts(attached(wholeConversation))).toBe(false);
      expect(accepts(attached(wholeExternal))).toBe(false);
      expect(accepts({ ...body, payload: bound.payload })).toBe(false);
      expect(accepts({ ...bound, state: "withheld" })).toBe(false);
    });

    it("accepts the listed fields", () => {
      expect(conversation).toEqual({ reason: "student_added" });
      expect(external).toEqual({ reason: "external_upload", format: "text/plain" });
      for (const value of [body, attached(conversation), attached(external)])
        expect(accepts(value)).toBe(true);
    });

    it.each<[string, Body]>([
      ["principalId", inPayload({ principalId: uuid })],
      ["declarationId", inPayload({ declarationId: uuid })],
      ["declarationVersion", inPayload({ declarationVersion: 1 })],
      ["documentId", inPayload({ documentId: "izmisljeni-rad-1" })],
      ["confirmedAt", inPayload({ confirmedAt: "2026-11-20T10:00:00.000000Z" })],
      ["declarationSha256", { ...body, declarationSha256: sha256 }],
      ["ai.recorded", inAi({ recorded: [] })],
      ["ai.recorded with a transfer", inAi({ recorded: [transfer] })],
      ["ai.unbound", { ...body, ai: { hasUnbound: true, unbound: [] } }],
      ["ai.aiTransferId", { ...body, ai: { hasUnbound: true, aiTransferId: uuid } }],
      ["ai.aiTransferSha256", { ...body, ai: { hasUnbound: true, aiTransferSha256: sha256 } }],
      ["conversationId", attached(conversation, { conversationId: uuid })],
      ["throughSeq", attached(conversation, { throughSeq: 4 })],
      ["messagesSha256", attached(conversation, { messagesSha256: sha256 })],
      ["externalAttachmentId", attached(external, { externalAttachmentId: uuid })],
      ["byteLength", attached(external, { byteLength: 2048 })],
      ["contentSha256", attached(external, { contentSha256: sha256 })],
    ])("refuses %s", (_field, value) => {
      expect(accepts(value)).toBe(false);
    });
  });
});
