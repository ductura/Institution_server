import { describe, expect, it } from "vitest";

import { ROUTES } from "./index.ts";
import {
  REQUEST_KEY_EXEMPT,
  REQUEST_KEY_ROUTES,
  REQUEST_KEY_UNDECIDED,
} from "./request-key-coverage.ts";

type Schema = {
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
  readonly anyOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
};

// The routes that were still undecided when the rule was closed for new ones (ARH-S9b, part 3).
// Nothing is ever added here: a new POST route takes the key or gets a reason in the same change.
const LEFT_BEFORE_THE_RULE: ReadonlySet<string> = new Set([
  "addin.records.post",
  "collaboration.comments.post",
  "collaboration.placed-comment.post",
  "collaboration.revision-requests.post",
  "collaboration.suggestions.post",
  "institution.legal-holds.post",
  "institution.thesis-forms.post",
  "lekta.faculty-requests.post",
  "lti.scores.post",
  "ops.incident-updates.post",
  "ops.incidents.post",
  "peer-review.calibration-sample.post",
  "practice.entries.post",
  "practice.placements.post",
  "student.research-attachments.post",
  "student.source-proofs.post",
  "student.submission-notes.post",
  "student.submission-package-link.post",
  "student.work-drawings.post",
  "student.work-sources.import.post",
  "support.problem-report.post",
  "support.problem-report-escalations.post",
  "support.problem-reports.post",
  "teacher.agreement.post",
  "teacher.assessment-publication.post",
  "teacher.consultation-record-confirmation.post",
  "teacher.course-openings.post",
  "teacher.course-week-materials.post",
  "teacher.deadline-extension.post",
  "teacher.defence.post",
  "teacher.group-guides.post",
  "teacher.late-exception.post",
  "teacher.prep.post",
  "teacher.questionnaire-manual-responses.post",
  "teacher.questionnaires.post",
  "teacher.submissions-bulk-link.post",
  "teacher.team-deadline-grant.post",
  "teacher.two-mentors.post",
  "teacher.work-conclusion-packages.post",
  "teacher.work-conclusion-publish.post",
  "teacher.work-teams.post",
  "work.ai-transfer.post",
  "work.assistant-match-explanation.post",
  "work.attachments.post",
  "work.attachments-svg.post",
  "work.checkpoints.post",
  "work.cloud-imports.milestone-versions.post",
  "work.cloud-imports.versions.post",
  "work.consultation-additions.post",
  "work.consultation-confirmation.post",
  "work.consultation-records.post",
  "work.consultation-slot-requests.post",
  "work.consultation-slots.post",
  "work.consultation-tasks.post",
  "work.event-disputes.post",
  "work.event-explanations.post",
  "work.imports.post",
  "work.imports.studio.post",
  "work.input-rhythm.post",
  "work.interview-notes.post",
  "work.marked-revision-plans.post",
  "work.milestone-plan.add.post",
  "work.milestone-versions.post",
  "work.origin-change-explanation.post",
  "work.origin-changes.post",
  "work.origin-segments.post",
  "work.report-exclusions.post",
  "work.restore.post",
  "work.revision-plan-review.post",
  "work.revision-plan-steps.post",
  "work.revision-plans.post",
  "work.studio-assessments.post",
  "work.studio-exchange.post",
  "work.voice-comments.post",
]);

const posts = ROUTES.filter((route) => route.method === "POST");
const exempt = [...REQUEST_KEY_EXEMPT.values()].flat();
const listed = [...REQUEST_KEY_ROUTES.keys(), ...REQUEST_KEY_UNDECIDED, ...exempt];

const bodyOf = (id: string) =>
  ROUTES.find((route) => route.id === id)?.request?.body as Schema | undefined;

/** Every closed object the body may be. */
const formsOf = (schema: Schema): readonly Schema[] =>
  schema.anyOf === undefined && schema.allOf === undefined
    ? [schema]
    : [...(schema.anyOf ?? []), ...(schema.allOf ?? [])].flatMap(formsOf);

const takesKey = (id: string) => {
  const body = bodyOf(id);
  return (
    body !== undefined && formsOf(body).some((form) => "requestKey" in (form.properties ?? {}))
  );
};

const declares409 = (id: string) =>
  (ROUTES.find((route) => route.id === id)?.errors ?? []).some((answer) => answer.status === 409);

describe("ARH-S9b: every POST route has a decision about the request key", () => {
  it("lists each POST route once and no route that is gone", () => {
    expect([...listed].sort()).toEqual(posts.map((route) => route.id).sort());
  });

  it("leaves no new route undecided", () => {
    expect([...REQUEST_KEY_UNDECIDED].filter((id) => !LEFT_BEFORE_THE_RULE.has(id))).toEqual([]);
  });

  it("lists as protected exactly the routes whose body takes the key", () => {
    expect([...REQUEST_KEY_ROUTES.keys()].sort()).toEqual(
      posts
        .map((route) => route.id)
        .filter(takesKey)
        .sort(),
    );
  });

  it("answers the key with other content by 409 only where the route declares it", () => {
    for (const [id, answer] of REQUEST_KEY_ROUTES)
      expect(`${id} ${declares409(id)}`).toBe(`${id} ${answer === "409"}`);
  });

  it("keeps the key optional on the routes that got it later", () => {
    const later = [...REQUEST_KEY_ROUTES].filter(([, answer]) => answer === "422");
    expect(later).toHaveLength(8);
    for (const [id] of later)
      for (const form of formsOf(bodyOf(id)!)) {
        expect(form.properties, id).toHaveProperty("requestKey");
        expect(form.required ?? [], id).not.toContain("requestKey");
      }
  });
});
