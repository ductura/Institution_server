// ARH-S3: the one place that says, for every route declared signed_in, which
// second-factor setting covers it. The two lists the gate reads
// (SIGNED_IN_ADMIN_ROUTE_IDS, SIGNED_IN_TEACHER_ROUTE_IDS in index.ts) are
// derived from this catalogue, so a route's class never depends on how its
// summary is worded. A new signed_in route must be added here with an explicit
// class; second-factor-gate.test.ts fails until it is (there is no default).
// A route of another access needs no entry: its access decides.

/**
 * - "admin": the administrator's setting covers the route, as it covers the
 *   institution_admin routes;
 * - "teacher": the teacher setting covers it, as it covers a teacher's access;
 * - "admin_and_teacher": both settings cover it; either one asks;
 * - "none": neither setting covers it; the handler decides as before.
 */
export const SECOND_FACTOR_CLASSES = ["admin", "teacher", "admin_and_teacher", "none"] as const;
export type SecondFactorClass = (typeof SECOND_FACTOR_CLASSES)[number];

/**
 * Every signed_in route id with its class, grouped by class and sorted within a
 * group. Kept as entries, not a Map literal, so the test can see a repeated id.
 */
export const SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES: readonly (readonly [
  string,
  SecondFactorClass,
])[] = [
  // LM-POPRAVI-SRV (private finding 137): the application administrator changes a faculty's
  // setting; app.my_second_factor() counts that account in admin_required.
  ["app-admin.lekta-editor-repair.put", "admin"],
  ["infrastructure.metrics.get", "admin"],
  ["infrastructure.permission.get", "admin"],
  ["institution.action-log-export.get", "admin"],
  // ARH-D3: the platform's lawyer reads and decides legal addendum proposals.
  ["institution.legal-addendum-decision.post", "admin"],
  ["institution.legal-addendum-proposals.get", "admin"],
  ["institution.action-log.get", "admin"],
  ["institution.student-data-export-students.get", "admin"],
  ["institution.student-data-exports.get", "admin"],
  // Declared no 403: the gate adds its refusal, the one 403 the contract guard
  // lets a route gain (SECOND_FACTOR_REFUSAL in breaking.ts).
  ["institution.thesis-forms.get", "admin"],
  ["support.network-tool-runs.post", "admin"],
  ["support.network-tools.get", "admin"],

  // Administrator's routes that a course's teaching team uses too: either setting
  // asks. The settings values and the mentor substitutions declared no 403
  // either: the gate adds its refusal.
  // AI-RAZINE-FAKULTET-RUTE-SRV: the faculty's AI levels, read by its administrator and by a
  // teacher who opens a course.
  ["institution.ai-levels.get", "admin_and_teacher"],
  ["mentorship.substitution-end.post", "admin_and_teacher"],
  ["mentorship.substitutions.get", "admin_and_teacher"],
  ["settings.values.get", "admin_and_teacher"],
  ["settings.values.put", "admin_and_teacher"],
  ["support.problem-report-status.post", "admin_and_teacher"],
  ["support.problem-reports.get", "admin_and_teacher"],
  ["work.retention.get", "admin_and_teacher"],

  ["course.weekly-plan-material.get", "teacher"],
  ["notifications.assessment-objections.list.get", "teacher"],
  ["notifications.deadline-requests.list.get", "teacher"],
  ["notifications.messages-and-slots.list.get", "teacher"],
  ["notifications.work-events.list.get", "teacher"],
  ["practice.entries.get", "teacher"],
  ["practice.placements.get", "teacher"],
  ["practice.signoffs.get", "teacher"],
  ["teacher.course-action-log.get", "teacher"],
  ["work.export-pdf.get", "teacher"],
  ["work.export-pdf-with-uncited.get", "teacher"],
  ["work.export-pdf-choice.get", "teacher"],

  ["analysis.catalogue.get", "none"],
  ["analysis.runs.post", "none"],
  ["app-admin.lekta-editor-repair.get", "none"],
  ["app-admin.lekta-faculty-requests.get", "none"],
  ["app-admin.me.get", "none"],
  ["auth.logout-all.post", "none"],
  ["auth.logout.post", "none"],
  ["auth.second-factor.get", "none"],
  ["auth.totp-enrolment-confirm.post", "none"],
  ["auth.totp-enrolment.post", "none"],
  ["auth.totp-recovery-codes.post", "none"],
  ["auth.totp-recovery.post", "none"],
  ["auth.totp-verify.post", "none"],
  ["auth.webauthn-assertion.post", "none"],
  ["auth.webauthn-challenge.post", "none"],
  ["auth.webauthn-registration.post", "none"],
  ["citations.enrich.get", "none"],
  ["citations.verify-existence.get", "none"],
  ["cloud-imports.callback.get", "none"],
  ["cloud-imports.disconnect.post", "none"],
  ["cloud-imports.providers.get", "none"],
  ["evidence.log-consistency.get", "none"],
  ["evidence.log-inclusion.get", "none"],
  ["evidence.log-keys.get", "none"],
  ["gdocs.connect.post", "none"],
  ["gdocs.status.get", "none"],
  ["institution.branding-logo.get", "none"],
  ["institution.branding.get", "none"],
  ["institution.enrollments.post", "none"],
  ["institution.student-data-exports.post", "none"],
  ["lekta.editor-repair.get", "none"],
  ["lekta.faculty-requests.post", "none"],
  ["lti.launch-claim.post", "none"],
  ["me.pins.get", "none"],
  ["me.pins.put", "none"],
  ["me.profile-photo-image.get", "none"],
  ["me.profile-photo.delete", "none"],
  ["me.profile-photo.get", "none"],
  ["me.profile-photo.put", "none"],
  ["mentorship.mentor-changes.list.get", "none"],
  ["mentorship.substitute-notices.list.get", "none"],
  ["messages.archive.post", "none"],
  ["messages.conversation-messages.get", "none"],
  ["messages.conversation-messages.post", "none"],
  ["messages.conversations.get", "none"],
  ["messages.conversations.post", "none"],
  ["messages.mute.post", "none"],
  ["messages.read.post", "none"],
  ["notifications.archive.post", "none"],
  ["notifications.conversation-messages.list.get", "none"],
  ["notifications.course-announcements.list.get", "none"],
  ["notifications.digest.list.get", "none"],
  ["notifications.institution-announcements.list.get", "none"],
  ["notifications.list.get", "none"],
  ["notifications.mentorship-opened.list.get", "none"],
  ["notifications.muted-kinds-all.get", "none"],
  ["notifications.muted-kinds-all.put", "none"],
  ["notifications.muted-kinds.get", "none"],
  ["notifications.muted-kinds.put", "none"],
  ["notifications.questionnaires.list.get", "none"],
  ["notifications.read.post", "none"],
  ["notifications.restore.post", "none"],
  ["notifications.retention-warnings.list.get", "none"],
  ["notifications.returned-for-revision.list.get", "none"],
  ["notifications.rubric-changes.list.get", "none"],
  ["notifications.grades.list.get", "none"],
  ["notifications.snooze.post", "none"],
  ["ops.action-log.get", "none"],
  ["ops.aps-sign-in.get", "none"],
  ["ops.backups.get", "none"],
  ["ops.certificates.get", "none"],
  ["ops.events.get", "none"],
  ["ops.status.get", "none"],
  ["platform.service-notices.get", "none"],
  ["profile.away.get", "none"],
  ["profile.away.put", "none"],
  ["profile.interface-locale.get", "none"],
  ["profile.interface-locale.post", "none"],
  ["profile.isvu-sync.get", "none"],
  ["profile.me.get", "none"],
  ["profile.my-data-exports.post", "none"],
  ["profile.presence.get", "none"],
  ["profile.presence.put", "none"],
  ["profile.appearance.get", "none"],
  ["profile.appearance.put", "none"],
  ["profile.self-note-key-checked.delete", "none"],
  ["profile.self-note-key.delete", "none"],
  ["profile.self-note-key.get", "none"],
  ["profile.self-note-key.put", "none"],
  ["profile.session-close.post", "none"],
  ["profile.sessions-close-others.post", "none"],
  ["profile.sessions.get", "none"],
  ["profile.staff-affiliation.get", "none"],
  ["profile.upcoming-deadlines.get", "none"],
  ["push.preferences.get", "none"],
  ["push.preferences.put", "none"],
  ["push.status.get", "none"],
  ["push.subscription.delete", "none"],
  ["push.subscription.put", "none"],
  ["settings.catalogue.get", "none"],
  ["settings.personal.get", "none"],
  ["settings.personal.patch", "none"],
  ["sources.hrcak-search.post", "none"],
  ["sources.lookup.post", "none"],
  ["sources.lookup-url.post", "none"],
  ["sources.search.post", "none"],
  ["student.action-log.get", "none"],
  ["student.archive.get", "none"],
  ["student.assignment-progress.get", "none"],
  ["student.assignment-submissions.get", "none"],
  ["student.assignment-work.get", "none"],
  ["student.assignments.get", "none"],
  ["student.data-exports.post", "none"],
  ["student.enrollments.get", "none"],
  ["student.enrollments.post", "none"],
  ["student.materials.list.get", "none"],
  ["student.mentored-assignments.get", "none"],
  ["student.my-assignments.get", "none"],
  ["support.my-problem-reports.get", "none"],
  ["support.problem-report.post", "none"],
  ["support.problem-reports.post", "none"],
  ["teacher.access.get", "none"],
];
