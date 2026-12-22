import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { ROUTES } from "../../server/contracts/index.ts";
import {
  incompleteFields,
  parseDeclarationPutBody,
} from "../../server/domain/declaration/index.ts";
import { declarationToConfirm } from "./izjava.ts";

const form = { formId: "izmisljena-izjava", formVersion: 1, formSha256: "a".repeat(64) };
const fresh = { submitted: false, state: "none", version: 0, currentForm: form };

it("confirms a complete declaration bound to the revision that is submitted", () => {
  const body = declarationToConfirm({ ...fresh, state: "draft", version: 3 }, 7);
  expect(body).toMatchObject({ baseVersion: 3, revision: 7, form, confirm: true });
  const parsed = parseDeclarationPutBody(body);
  if (!parsed.ok) throw new Error("the server refuses the body");
  expect(incompleteFields(parsed.body)).toEqual([]);
});

it("sends nothing when there is nothing to confirm", () => {
  expect(declarationToConfirm({ ...fresh, submitted: true }, 7)).toBeNull();
  expect(declarationToConfirm({ ...fresh, state: "confirmed" }, 7)).toBeNull();
  expect(declarationToConfirm({ ...fresh, currentForm: null }, 7)).toBeNull();
});

it.each([
  ["scenarij.ts", ["evidence/commit", "submission/v3"]],
  ["opt-1000.ts", ["evidence/commit", "submission/v3", "evidence/open"]],
])(
  "%s calls only routes of the contract and submits on the major with the declaration",
  (file, expected) => {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const has = (method: string, path: string) =>
      ROUTES.some((route) => route.method === method && route.path === path);
    const posted = [...source.matchAll(/post\(\s*student,\s*(?:index,\s*)?"([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(posted).toEqual(expected);
    for (const path of posted) expect(has("POST", `/api/v1/${path}`)).toBe(true);
    expect(source).toContain("student/assignments/${student.assignmentId}/declaration-v2");
    for (const method of ["GET", "PUT"])
      expect(has(method, "/api/v1/student/assignments/{assignmentId}/declaration-v2")).toBe(true);
  },
);
