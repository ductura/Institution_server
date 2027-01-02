// SIG-ADMIN-TRAG: the audit trail of the actions of an institution's
// administrator, over the operator trail (operator-trail.ts, SIG-OPERATER-TRAG).
// Every route of ADMIN_TRAIL_ACTIONS is one only a confirmed administrator of
// the institution may take; server/server.ts wraps the mounted routes once
// with withAdminTrail, so a route of the table cannot be mounted without it.
//
// Before the handler the trail reads who acts from the session and checks the
// admin.action record against the catalog: without an actor the answer is 401
// and without a record it can make, 503, and in both cases the handler never
// runs. After the handler exactly one record is written when the answer is a
// success (2xx). Only the database knows the caller's role, and only a success
// proves it held the administrator's: a refused attempt (403, 404, 409, 422)
// proves nothing, so it leaves no record that would name an account kind the
// caller may not hold.
import { ROUTES } from "../contracts/index.ts";
import type { LogActor } from "../log/index.ts";
import { sessionTokenFromCookie } from "../session/index.ts";

import type { OperatorTrail } from "./operator-trail.ts";
import type { Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

/**
 * Route id → the action its record names. Closed: a route of an
 * administrator that changes state is added here with its action. Previews
 * (roster, teacher and year imports) change nothing a person sees and are not listed;
 * routes an administrator shares with a teacher or mentor are not listed,
 * because a success there does not prove the administrator's role.
 */
export const ADMIN_TRAIL_ACTIONS: ReadonlyMap<string, string> = new Map([
  // The institution's rules and settings.
  ["institution.config-versions.post", "change_institution_settings"],
  ["institution.faculty-rules.post", "change_institution_settings"],
  ["institution.faculty-exam-terms.post", "change_institution_settings"],
  ["institution.faculty-exam-terms.delete", "change_institution_settings"],
  ["institution.course-rollout.put", "change_institution_settings"],
  ["institution.course-rollout.delete", "change_institution_settings"],
  ["institution.faculty-exam-terms.second.post", "change_institution_settings"],
  ["institution.faculty-exam-term-proposals.post", "change_institution_settings"],
  ["institution.faculty-exam-term-proposals.confirm.post", "change_institution_settings"],
  ["institution.faculty-exam-term-proposals.reject.post", "change_institution_settings"],
  ["institution.milestone-template.put", "change_institution_settings"],
  ["institution.work-template.put", "change_institution_settings"],
  ["institution.work-template-second.put", "change_institution_settings"],
  ["institution.teacher-second-factor.put", "change_institution_settings"],
  ["institution.thesis-forms.post", "change_institution_settings"],
  ["institution.thesis-settings.put", "change_institution_settings"],
  ["institution.assistant-request-limit.put", "change_institution_settings"],
  ["institution.origin-threshold.put", "change_institution_settings"],
  ["institution.origin-threshold.delete", "change_institution_settings"],
  // AI-RAZINE-FAKULTET-RUTE-SRV: the faculty's AI levels.
  ["institution.ai-levels.post", "change_institution_settings"],
  ["institution.ai-level.put", "change_institution_settings"],
  ["institution.ai-level-retire.post", "change_institution_settings"],
  // ARH-S4: the routes an administrator changed without a record.
  ["institution.origin-threshold-second.put", "change_institution_settings"],
  ["institution.origin-threshold-second.delete", "change_institution_settings"],
  ["institution.branding.put", "change_institution_settings"],
  // Courses, members and committees.
  ["institution.admin-courses.post", "manage_courses_and_members"],
  ["institution.admin-course-opening-resolution.post", "manage_courses_and_members"],
  ["institution.admin-course-handover.post", "manage_courses_and_members"],
  ["institution.admin-course-unit.put", "manage_courses_and_members"],
  ["institution.admin-rhythm-unit.put", "change_institution_settings"],
  ["institution.admin-ai-record.put", "change_institution_settings"],
  ["institution.admin-ai-record-check.post", "change_institution_settings"],
  ["institution.admin-year-openings.post", "manage_courses_and_members"],
  ["institution.roster-import-confirm.post", "manage_courses_and_members"],
  ["institution.teacher-import-confirm.post", "manage_courses_and_members"],
  ["work.thesis-committee.put", "manage_courses_and_members"],
  ["mentorship.transfer.post", "manage_courses_and_members"],
  ["mentorship.substitution-decision.post", "manage_courses_and_members"],
  ["support.problem-report-escalations.post", "manage_courses_and_members"],
  // IDN-1-SRV: a student's study status while neither AAI nor ISVU gives it.
  ["institution.study-status.post", "manage_courses_and_members"],
  ["institution.unit-study.put", "manage_courses_and_members"],
  // Roles.
  ["institution.role-confirmation.post", "assign_student_teacher_roles"],
  ["institution.role-revocation.post", "assign_student_teacher_roles"],
  ["institution.role-expiry.post", "assign_student_teacher_roles"],
  ["institution.person-offboarding.post", "assign_student_teacher_roles"],
  // ARH-D1: administrators and network engineers.
  ["institution.admin-appointment.post", "assign_admin_network_engineer_roles"],
  ["institution.network-engineer-appointment.post", "assign_admin_network_engineer_roles"],
  ["institution.network-engineer-revocation.post", "assign_admin_network_engineer_roles"],
  // Legal holds and the export of a student's data.
  ["institution.legal-holds.post", "place_legal_hold"],
  ["institution.legal-hold-release.post", "release_legal_hold"],
  ["institution.withheld-items.post", "record_withheld_item"],
  // ARH-D3: the institution's legal addendum.
  ["institution.legal-addendum.post", "edit_institution_legal_addendum"],
  ["institution.student-data-exports-approve.post", "approve_student_data_export"],
  // The decision on a student's request to delete a submitted work.
  ["institution.deletion-request-approve.post", "approve_work_deletion"],
  ["institution.deletion-request-reject.post", "reject_work_deletion"],
  // ARH-S4: the application administrator changes a faculty's setting.
  ["app-admin.lekta-editor-repair.put", "change_institution_settings"],
]);

/**
 * The account kind a route's record names, where it is not the institution's
 * administrator: only a success proves the kind, as for every route here.
 */
export const ADMIN_TRAIL_ACCOUNT_KINDS: ReadonlyMap<string, LogActor> = new Map([
  ["app-admin.lekta-editor-repair.put", "app_admin"],
]);

/**
 * ARH-S4: every other route of an institution's administrator that changes
 * state, each with why it leaves no record. A new such route joins one of the
 * two lists (admin-trail.test.ts), so none is left out by forgetting it.
 */
export const ADMIN_TRAIL_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["institution.roster-imports.post", "a preview: nothing is enrolled until the confirmation"],
  ["institution.isvu-roster-imports.post", "a preview: nothing is enrolled until the confirmation"],
  ["institution.teacher-imports.post", "a preview: nobody is imported until the confirmation"],
  [
    "institution.admin-year-opening-preview.post",
    "a preview: nothing opens until the confirmation",
  ],
  [
    "notifications.institution-announcements.post",
    "the database's own action log of the administrators records the sending",
  ],
]);

/**
 * ARH-S9d: every route of the operator that changes state → the action the
 * overview of the operator's actions names for it. The record is the
 * database's, written in the transaction of the action by the function that
 * does it (db/main/tests/428-operator-action-sources.sql), never by the route.
 */
export const OPERATOR_RECORDED: ReadonlyMap<string, string> = new Map([
  ["ops.institutions.post", "institution_onboarding"],
  ["ops.institution-administrators.post", "first_admin"],
  ["ops.institution-branding.put", "institution_branding"],
  ["ops.infrastructure-permissions.post", "infrastructure_permission"],
  ["ops.infrastructure-revocations.post", "infrastructure_permission"],
  ["ops.app-state.put", "app_state"],
  ["ops.alarm-acknowledgments.post", "alarm"],
  ["ops.problem-report-updates.post", "support_access"],
  ["ops.institution-exits.post", "institution_exit"],
  ["ops.institution-exit-runs.post", "institution_exit"],
]);

/**
 * ARH-S9d: the operator's other routes that change state, each with why the
 * overview does not hold it. A new such route joins one of the two lists.
 */
export const OPERATOR_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["ops.incidents.post", "audit.ops_journal holds it, in the action's transaction"],
  ["ops.incident-updates.post", "audit.ops_journal holds it, in the action's transaction"],
]);

/**
 * ARH-S9d: every route an administrator shares with teachers, mentors or the
 * support engineer → the action the administrators' log (app.admin_action_log)
 * names for it. The route cannot tell who acted, so the database does: it
 * records or reads the action only when it confirmed the administrator's part
 * (db/main/tests/429-shared-admin-actions.sql). Which functions let an
 * administrator in is guarded there too, over the database's catalogue.
 */
export const SHARED_ADMIN_RECORDED: ReadonlyMap<string, readonly string[]> = new Map([
  ["institution.course-groups.post", ["course_group_created"]],
  ["institution.course-group-teachers.post", ["course_group_teacher_assigned"]],
  ["mentorship.substitution-end.post", ["mentor_substitution_ended"]],
  ["work.thesis-stage.put", ["thesis_stage_changed"]],
  ["work.thesis-form.put", ["thesis_form_changed"]],
  ["support.problem-report-status.post", ["problem_report_status_changed"]],
  ["settings.values.put", ["institution_setting_changed", "course_setting_changed"]],
  ["support.network-tool-runs.post", ["tool_repair_completed"]],
]);

/** ARH-S9d: the shared routes the administrators' log does not hold, each with why. */
export const SHARED_ADMIN_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["institution.legal-addendum-decision.post", "the route writes its own admin.action record"],
]);

const KNOWN: ReadonlySet<string> = new Set(ROUTES.map((route) => route.id));
for (const id of ADMIN_TRAIL_ACTIONS.keys()) {
  if (!KNOWN.has(id)) throw new Error(`admin trail: no contract ${id}`);
}
for (const id of ADMIN_TRAIL_EXEMPT.keys()) {
  if (!KNOWN.has(id)) throw new Error(`admin trail: no contract ${id}`);
  if (ADMIN_TRAIL_ACTIONS.has(id)) throw new Error(`admin trail: ${id} both traced and exempt`);
}
for (const id of [...OPERATOR_RECORDED.keys(), ...OPERATOR_EXEMPT.keys()]) {
  if (!KNOWN.has(id)) throw new Error(`operator records: no contract ${id}`);
}

for (const id of [...SHARED_ADMIN_RECORDED.keys(), ...SHARED_ADMIN_EXEMPT.keys()]) {
  if (!KNOWN.has(id)) throw new Error(`shared admin records: no contract ${id}`);
}

const succeeded = (status: number) => status >= 200 && status < 300;

/** One route with the trail around its handler. */
function trailed(route: Route, action: string, trail: OperatorTrail): Route {
  const accountKind = ADMIN_TRAIL_ACCOUNT_KINDS.get(route.contract.id) ?? "institution_admin";
  const handle: Route["handle"] = async (request, response, params) => {
    const token = sessionTokenFromCookie(request.headers.cookie);
    // No session: the handler refuses it as before, and nothing can run.
    if (token === undefined) return route.handle(request, response, params);
    let ran = false;
    let traced: Awaited<ReturnType<OperatorTrail>>;
    try {
      traced = await trail(
        token,
        response,
        { accountKind, action, recordWhen: succeeded },
        async () => {
          ran = true;
          await route.handle(request, response, params);
          return response.statusCode;
        },
        succeeded,
      );
    } catch (error) {
      // The handler's own fault stays the handler's (the router answers it);
      // a fault of the trail before it ran means no record, so no action.
      if (ran) throw error;
      return refuse(response, 503, "unavailable");
    }
    if ("refused" in traced) {
      return traced.refused === 401
        ? refuse(response, 401, "unauthorized")
        : refuse(response, 503, "unavailable");
    }
  };
  return { contract: route.contract, handle };
}

/**
 * The mounted routes with the trail around each route of ADMIN_TRAIL_ACTIONS;
 * every other route is returned as it is.
 */
export function withAdminTrail(routes: readonly Route[], trail: OperatorTrail): Route[] {
  return routes.map((route) => {
    const action = ADMIN_TRAIL_ACTIONS.get(route.contract.id);
    return action === undefined ? route : trailed(route, action, trail);
  });
}
