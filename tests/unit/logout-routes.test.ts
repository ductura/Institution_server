// The route lists of T5 (tests/db/logout-old-cookie.integration.test.ts), checked without a
// database. T5 itself runs only against PostgreSQL, so a new route that nobody added to the
// logout test used to fail first in CI, or on main when two PRs met there (srv#2246). Here the
// list follows from the contract: every route with a 401 is either tested after logout or has
// a written reason below. T5 stays the proof on the mounted routes and is not replaced.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { CONTRACT_ONLY, ROUTES } from "../../server/contracts/index.ts";

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

/** Routes with a 401 that the logout test leaves out, each with the reason. */
const NOT_TESTED_AFTER_LOGOUT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    CONTRACT_ONLY.map((id) => [id, "CONTRACT_ONLY: no handler is mounted yet, nothing to call"]),
  ),
  "addin.records.post": "its 401 is about the add-in's own link token; it reads no session cookie",
};

/** The initializer of a top-level constant, without `as const` and `satisfies`. */
function constant(source: ts.SourceFile, name: string): ts.Expression {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(source) !== name || !declaration.initializer) continue;
      let value = declaration.initializer;
      while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) value = value.expression;
      return value;
    }
  }
  throw new Error(`the logout test has no constant ${name}`);
}

/** The keys of an object literal; a spread or a computed key would hide a route, so it fails. */
function objectKeys(source: ts.SourceFile, name: string): string[] {
  const value = constant(source, name);
  if (!ts.isObjectLiteralExpression(value)) throw new Error(`${name} is not an object literal`);
  return value.properties.map((property) => {
    if (property.name && (ts.isStringLiteral(property.name) || ts.isIdentifier(property.name)))
      return property.name.text;
    throw new Error(`${name} has a key that cannot be read: ${property.getText(source)}`);
  });
}

function strings(source: ts.SourceFile, name: string): string[] {
  const value = constant(source, name);
  if (!ts.isArrayLiteralExpression(value)) throw new Error(`${name} is not an array literal`);
  return value.elements.map((element) => {
    if (ts.isStringLiteral(element)) return element.text;
    throw new Error(`${name} has an entry that cannot be read: ${element.getText(source)}`);
  });
}

/** The factories called in a list of routes, as T5 reads them from server/server.ts. */
const factories = (code: string): string[] =>
  [...code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "").matchAll(/\b(create\w+|routesOf)\(/gu)].map(
    (match) => match[1] ?? "",
  );

const T5 = "tests/db/logout-old-cookie.integration.test.ts";
const source = ts.createSourceFile(T5, read(T5), ts.ScriptTarget.Latest, true);
const tested = objectKeys(source, "SESSION_ROUTES");
const listed = strings(source, "FACTORIES");
const with401 = ROUTES.filter((route) => route.errors.some((e) => e.status === 401)).map(
  (route) => route.id,
);

describe("the routes of the logout test, from the contract", () => {
  it("every route with a 401 is tested after logout or has a reason not to be", () => {
    const undecided = with401.filter(
      (id) => !tested.includes(id) && NOT_TESTED_AFTER_LOGOUT[id] === undefined,
    );
    expect(undecided, `add to SESSION_ROUTES in ${T5}, or give a reason in this file`).toEqual([]);
  });

  it("no tested route is missing from the contract or lacks a 401", () => {
    expect(tested.filter((id) => !with401.includes(id))).toEqual([]);
    expect(new Set(tested).size).toBe(tested.length);
  });

  it("no exception outlives its reason", () => {
    const stale = Object.keys(NOT_TESTED_AFTER_LOGOUT).filter(
      (id) => tested.includes(id) || !with401.includes(id),
    );
    expect(stale).toEqual([]);
  });

  it("the factories of server/server.ts are the ones the logout test lists and mounts", () => {
    const list = /\broutes:\s*\[([\s\S]*?)\n\s*\],/u.exec(read("server/server.ts"))?.[1] ?? "";
    expect(factories(list), `the order of FACTORIES in ${T5}`).toEqual(listed);
    const mounted = new Set(factories(constant(source, "MOUNTED").getText(source)));
    expect(listed.filter((name) => !mounted.has(name))).toEqual([]);
  });
});
