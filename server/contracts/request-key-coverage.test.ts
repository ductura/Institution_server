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

// The four routes left without a decision on purpose; each has its reason in request-key-coverage.ts.
// Nothing is added here: a new POST route takes the key or gets a reason in the same change.
const LEFT_UNDECIDED = [
  "institution.enrollment-code.post",
  "lti.deep-link.post",
  "student.calendar-feed.post",
  "teacher.work-conclusion-publish.post",
];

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

  it("leaves exactly the four known routes undecided", () => {
    expect([...REQUEST_KEY_UNDECIDED].sort()).toEqual(LEFT_UNDECIDED);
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
    expect(later).toHaveLength(35);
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
