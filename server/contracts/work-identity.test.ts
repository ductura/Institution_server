import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { TO_SWITCH, WORK_IDENTITY } from "./work-identity.ts";

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const contract = JSON.parse(
  readFileSync(new URL("../../openapi/v1.json", import.meta.url), "utf8"),
) as Json;

// A property or parameter that names a work, a student or any other person.
const ID_KEY =
  /(document|work|student|principal|person|owner|holder|user|author|actor|member|participant)Ids?$/i;
const NAME_KEYS = new Set(
  (
    "givenName familyName studentName studentGivenName studentFamilyName authorName actorName " +
    "displayName author student students person owner principal filename fileName"
  ).split(" "),
);
// A parameter that names a part of a work or a file made of works.
const PART_PARAMETERS = new Set(
  "attachmentId commentId conversationId submissionId token packageId exportId reviewId noteId".split(
    " ",
  ),
);

const speaksOf = (key: string) => ID_KEY.test(key) || NAME_KEYS.has(key);

function follow(ref: string): unknown {
  return ref
    .slice(2)
    .split("/")
    .reduce<unknown>((at, part) => (isObject(at) ? at[part] : undefined), contract);
}

/** Whether a schema, followed through its references, has a property that names someone. */
function hasIdentity(node: unknown, seen = new Set<string>()): boolean {
  if (Array.isArray(node)) return node.some((item) => hasIdentity(item, seen));
  if (!isObject(node)) return false;
  if (typeof node.$ref === "string") {
    if (seen.has(node.$ref)) return false;
    seen.add(node.$ref);
    return hasIdentity(follow(node.$ref), seen);
  }
  if (isObject(node.properties) && Object.keys(node.properties).some(speaksOf)) return true;
  return Object.values(node).some((value) => hasIdentity(value, seen));
}

function parametersOf(path: Json, operation: Json): string[] {
  return [path.parameters, operation.parameters]
    .flatMap((list) => (Array.isArray(list) ? (list as unknown[]) : []))
    .flatMap((parameter) =>
      isObject(parameter) && typeof parameter.name === "string" ? [parameter.name] : [],
    );
}

function answers(operation: Json): [string, Json][] {
  return Object.entries(isObject(operation.responses) ? operation.responses : {})
    .filter(([status]) => status < "400")
    .flatMap(([status, response]): [string, Json][] =>
      isObject(response) ? [[status, response]] : [],
    );
}

/**
 * An answer that is a file or a stream has no schema to look into, so it always counts. The
 * contract has no text body: such an answer is a 200 without content.
 */
function isFile(status: string, response: Json): boolean {
  const types = Object.keys(isObject(response.content) ? response.content : {});
  return types.length === 0 ? status === "200" : types.some((type) => !type.includes("json"));
}

function carriesIdentity(url: string, path: Json, operation: Json): boolean {
  return (
    url.includes("/works/{id}") ||
    parametersOf(path, operation).some((name) => speaksOf(name) || PART_PARAMETERS.has(name)) ||
    hasIdentity(operation.requestBody) ||
    answers(operation).some(([status, answer]) => isFile(status, answer) || hasIdentity(answer))
  );
}

const operations = Object.entries(contract.paths as Json).flatMap(([url, path]) =>
  isObject(path)
    ? Object.values(path)
        .filter(isObject)
        .filter((operation) => typeof operation.operationId === "string")
        .map((operation) => ({
          name: operation.operationId as string,
          carries: carriesIdentity(url, path, operation),
        }))
    : [],
);
const listed = Object.values(WORK_IDENTITY).flat() as string[];

describe("the id every route speaks", () => {
  it("reads the whole contract", () => {
    expect(operations.length).toBeGreaterThan(800);
    expect(operations.filter((operation) => operation.carries).length).toBeGreaterThan(400);
  });

  it("lists every route that carries an id or a name (add a new one to work-identity.ts)", () => {
    const known = new Set(listed);
    expect(
      operations.filter(({ name, carries }) => carries && !known.has(name)).map(({ name }) => name),
    ).toEqual([]);
  });

  it("lists no route that is gone or carries none", () => {
    const carrying = new Set(operations.filter(({ carries }) => carries).map(({ name }) => name));
    expect(listed.filter((name) => !carrying.has(name))).toEqual([]);
  });

  it("lists every route once", () => {
    expect(listed.filter((name, index) => listed.indexOf(name) !== index)).toEqual([]);
  });

  it("plans only groups that exist", () => {
    expect(TO_SWITCH.filter((group) => !(group in WORK_IDENTITY))).toEqual([]);
  });

  it("has no group left to switch", () => {
    expect(TO_SWITCH).toEqual([]);
  });

  it("finds an id behind a reference, in a list and in one of several shapes", () => {
    expect(hasIdentity({ items: { oneOf: [{}, { properties: { studentId: {} } }] } })).toBe(true);
    expect(hasIdentity({ properties: { courseId: {}, title: {} } })).toBe(false);
  });
});
