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
// Nothing new is ever added here: a new POST route takes the key or gets a reason in the same
// change. The enrolment code, the calendar feed and the deep link are older than the rule too: the
// review of this part took them back from the exempt ones.
const LEFT_BEFORE_THE_RULE: ReadonlySet<string> = new Set([
  "addin.records.post",
  "collaboration.comments.post",
  "collaboration.placed-comment.post",
  "collaboration.revision-requests.post",
  "collaboration.suggestions.post",
  "institution.enrollment-code.post",
  "institution.legal-holds.post",
  "institution.thesis-forms.post",
  "lekta.faculty-requests.post",
  "lti.deep-link.post",
  "lti.scores.post",
  "ops.incident-updates.post",
  "ops.incidents.post",
  "peer-review.calibration-sample.post",
  "practice.entries.post",
  "practice.placements.post",
  "student.calendar-feed.post",
  "student.source-proofs.post",
  "student.submission-notes.post",
  "support.problem-report.post",
  "support.problem-reports.post",
  "teacher.agreement.post",
  "teacher.assessment-publication.post",
  "teacher.course-week-materials.post",
  "teacher.group-guides.post",
  "teacher.questionnaire-manual-responses.post",
  "teacher.questionnaires.post",
  "teacher.work-conclusion-publish.post",
  "teacher.work-teams.post",
  "work.ai-transfer.post",
  "work.checkpoints.post",
  "work.cloud-imports.milestone-versions.post",
  "work.cloud-imports.versions.post",
  "work.consultation-additions.post",
  "work.consultation-records.post",
  "work.consultation-slot-requests.post",
  "work.consultation-slots.post",
  "work.consultation-tasks.post",
  "work.event-disputes.post",
  "work.imports.post",
  "work.input-rhythm.post",
  "work.marked-revision-plans.post",
  "work.milestone-plan.add.post",
  "work.milestone-versions.post",
  "work.origin-changes.post",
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

/** The forms of the body that take the key. */
const keyedForms = (id: string): readonly Schema[] => {
  const body = bodyOf(id);
  return body === undefined
    ? []
    : formsOf(body).filter((form) => "requestKey" in (form.properties ?? {}));
};

const takesKey = (id: string) => keyedForms(id).length > 0;

/**
 * Whether the route has a 409 that can speak of the request key. `cloud_not_connected` cannot: it
 * asks the client to connect the storage again.
 */
const declares409 = (id: string) =>
  (ROUTES.find((route) => route.id === id)?.errors ?? []).some(
    (answer) => answer.status === 409 && answer.code !== "cloud_not_connected",
  );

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
    expect(later).toHaveLength(34);
    for (const [id] of later)
      for (const form of formsOf(bodyOf(id)!)) {
        expect(form.properties, id).toHaveProperty("requestKey");
        expect(form.required ?? [], id).not.toContain("requestKey");
      }
  });

  it("keeps the key optional on the routes of the teacher and the support", () => {
    for (const id of [
      "teacher.agreement.post",
      "teacher.group-guides.post",
      "lekta.faculty-requests.post",
    ]) {
      const forms = keyedForms(id);
      expect(forms, id).toHaveLength(1);
      expect(forms[0]!.required ?? [], id).not.toContain("requestKey");
    }
  });

  it("offers the key only on the studio forms that create something", () => {
    for (const [id, count] of [
      ["work.studio-exchange.post", 4],
      ["work.studio-assessments.post", 1],
    ] as const) {
      const forms = keyedForms(id);
      expect(forms, id).toHaveLength(count);
      for (const form of forms) expect(form.required ?? [], id).not.toContain("requestKey");
    }
  });
});
