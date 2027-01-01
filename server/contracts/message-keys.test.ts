// S-1L.3 (DAN-789 a): the one table from an error code to its message key,
// a text for every key in hr and en, and the v1 key (errors.<code>) only in
// the x-errors and x-fallback the guard keeps as they were in v1.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import type { TObject } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";

import { messagesEn, messagesHr, textOf, type MessageKey } from "../../locales/index.ts";
import { openapiDocument, toPosix, v1Key } from "../../scripts/index.ts";
import {
  ADMIN_FORBIDDEN,
  FRESH_FORBIDDEN,
  COURSE_NOT_TAUGHT_KEY,
  ERROR_MESSAGE_KEYS,
  error,
  FALLBACK,
  INTERNAL,
  METHOD_NOT_ALLOWED,
  ROUTES,
  SERVER_ERRORS,
  SHARED_ERRORS,
} from "./index.ts";
import { discriminatorOf } from "./breaking.ts";

const camel = (code: string) =>
  code.replace(/_([a-z])/gu, (_, letter: string) => letter.toUpperCase());

describe("ERROR_MESSAGE_KEYS", () => {
  it("maps each snake_case code to errors.<camelCase>, one key per code", () => {
    for (const [code, key] of ERROR_MESSAGE_KEYS) {
      expect(code).toMatch(/^[a-z]+(?:_[a-z]+)*$/u);
      expect(key).toBe(`errors.${camel(code)}`);
    }
    expect(new Set(ERROR_MESSAGE_KEYS.values()).size).toBe(ERROR_MESSAGE_KEYS.size);
  });

  it("has a row for every code of SERVER_ERRORS and no row no error uses", () => {
    expect(SERVER_ERRORS).toEqual(
      expect.arrayContaining([...SHARED_ERRORS, FALLBACK.error, METHOD_NOT_ALLOWED.error]),
    );
    // The same deep equality as arrayContaining over all of SERVER_ERRORS, asked only of the
    // specs with the same status and code: a whole-list match per route grew with every route
    // and passed the 5 s limit (PROC-KT-SRV).
    const byCode = new Map<string, (typeof SERVER_ERRORS)[number][]>();
    for (const spec of SERVER_ERRORS) {
      const key = `${spec.status} ${spec.code}`;
      byCode.set(key, [...(byCode.get(key) ?? []), spec]);
    }
    for (const route of ROUTES)
      for (const spec of route.errors)
        expect(byCode.get(`${spec.status} ${spec.code}`) ?? []).toEqual(
          expect.arrayContaining([spec]),
        );
    for (const spec of SERVER_ERRORS) expect(spec.key).toBe(ERROR_MESSAGE_KEYS.get(spec.code));
    const used = new Set(SERVER_ERRORS.map((spec) => spec.code));
    expect([...ERROR_MESSAGE_KEYS.keys()].filter((code) => !used.has(code))).toEqual([]);
  });

  it("a code without a row cannot be declared", () => {
    expect(() => error(404, "made_up_code")).toThrow(/no message key/u);
    expect(() => error(400, "__proto__")).toThrow(/no message key/u);
    expect(() => error(404, "toString")).toThrow(/no message key/u);
  });
});

/** The keys a declared problem body may send as `reasonKey`, read from its schema. */
const REASON_KEYS = SERVER_ERRORS.flatMap((spec) => {
  const schema = (spec.body as Partial<TObject>).properties?.["reasonKey"] as
    { const?: string; anyOf?: { const?: string }[] } | undefined;
  return [schema?.const, ...(schema?.anyOf ?? []).map((option) => option.const)].filter(
    (key) => key !== undefined,
  );
});

describe("every message key", () => {
  it.each([...new Set(SERVER_ERRORS.map((spec) => spec.key))])(
    "%s has a text in hr and en",
    (key) => {
      expect(textOf(messagesHr, key as MessageKey)).toEqual(expect.stringMatching(/\S/u));
      expect(textOf(messagesEn, key as MessageKey)).toEqual(expect.stringMatching(/\S/u));
    },
  );

  it("every reason key a problem may send has a text in hr and en", () => {
    expect(REASON_KEYS).toContain(COURSE_NOT_TAUGHT_KEY);
    for (const key of REASON_KEYS)
      for (const table of [messagesHr, messagesEn])
        expect(textOf(table, key as MessageKey)).toEqual(expect.stringMatching(/\S/u));
  });

  it("errors in hr and en has no text that no error uses", () => {
    const used = new Set([...SERVER_ERRORS.map((spec) => spec.key), ...REASON_KEYS]);
    for (const table of [messagesHr, messagesEn])
      expect(Object.keys(table.errors).filter((name) => !used.has(`errors.${name}`))).toEqual([]);
  });

  it("the v1 spelling of a key has no text", () => {
    expect(() => textOf(messagesHr, "errors.not_found" as MessageKey)).toThrow();
    expect(() => textOf(messagesHr, "errors.madeUpCode" as MessageKey)).toThrow();
  });
});

describe("the OpenAPI document", () => {
  const document = openapiDocument() as {
    "x-fallback": { key: string; code: string };
    paths: Record<string, Record<string, { "x-errors": { code: string; key: string }[] }>>;
  };

  it("publishes the v1 key errors.<code> in x-errors and x-fallback only, as v1 did", () => {
    expect(document["x-fallback"].key).toBe(v1Key(FALLBACK.error.code));
    for (const operations of Object.values(document.paths))
      for (const operation of Object.values(operations))
        for (const entry of operation["x-errors"]) expect(entry.key).toBe(v1Key(entry.code));
    // Anywhere else a v1 key of a code with "_" never appears.
    const rest = JSON.stringify({ ...document, "x-fallback": null, paths: stripXErrors(document) });
    for (const [code] of ERROR_MESSAGE_KEYS)
      if (code.includes("_")) expect(rest).not.toContain(`"${v1Key(code)}"`);
  });

  it("publishes the camelCase messageKey in the problem body schema", () => {
    const schema = INTERNAL.error.body as TObject;
    expect(schema.properties["messageKey"]).toMatchObject({ const: "errors.internal" });
    const notFound = FALLBACK.error.body as TObject;
    expect(notFound.properties["messageKey"]).toMatchObject({ const: "errors.notFound" });
  });
});

function stripXErrors(document: { paths: Record<string, Record<string, object>> }): unknown {
  return Object.fromEntries(
    Object.entries(document.paths).map(([path, operations]) => [
      path,
      Object.fromEntries(
        Object.entries(operations).map(([method, operation]) => {
          const rest = { ...(operation as Record<string, unknown>) };
          delete rest["x-errors"];
          return [method, rest];
        }),
      ),
    ]),
  );
}

// v1Key is the one place that spells errors.<code>: no other source builds it.
describe("server and script sources", () => {
  // fileURLToPath: a URL's pathname keeps %20 and gives /D:/ on Windows.
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory())
        return entry.name === "generated" || entry.name === "node_modules" ? [] : sources(path);
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
    });

  it("build errors.<code> only in v1Key of the generator", () => {
    const files = [...sources(join(root, "server")), ...sources(join(root, "scripts"))];
    const building = files
      .filter((file) => /errors\.\$\{/u.test(readFileSync(file, "utf8")))
      .map((file) => toPosix(relative(root, file)));
    expect(building).toEqual(["scripts/generate-contracts.ts"]);
  });
});

// DAN-791 (after option (c) of DAN-789): a status with several JSON errors is
// a oneOf discriminated by the code in `error` (breaking.ts discriminatorOf),
// so its errors carry the problem fields like every other error.
describe("the problem body under a oneOf", () => {
  it("every JSON error of a status with several has the problem fields", () => {
    let seen = 0;
    for (const route of ROUTES) {
      const json = route.errors.filter((spec) => typeof spec.body === "object");
      for (const spec of json) {
        if (json.filter((other) => other.status === spec.status).length < 2) continue;
        const props = (spec.body as TObject).properties;
        // ready and evidence keep the code in `status` (problem.test.ts, CODE_IN_STATUS).
        if (!("error" in props)) continue;
        seen += 1;
        const where = `${route.id} ${spec.status} ${spec.code}`;
        const problem = ["code", "error", "messageKey", "requestId", "status"];
        // A refusal may carry the context the client recovers with (declaration-v1 §7.3);
        // that context is always present, so the problem fields stay the only optional ones.
        // IDE-2FA-SRV-PROVEDBA: the administrator's 403 alone adds an optional reason,
        // set only when the second-factor gate refuses (second-factor-gate.ts).
        // OC-85: and the 403 of a route that asks for a fresh confirmation.
        const withReason = spec === ADMIN_FORBIDDEN || spec === FRESH_FORBIDDEN;
        const optional = withReason ? ["reason", "reasonKey"] : [];
        if (withReason) expect(Object.keys(props), where).toEqual(expect.arrayContaining(optional));
        const context = Object.keys(props).filter(
          (key) => !problem.includes(key) && !optional.includes(key),
        );
        expect(Object.keys(props), where).toEqual(expect.arrayContaining(problem));
        expect(props["error"], where).toMatchObject({ const: spec.code });
        expect([...((spec.body as TObject).required ?? [])].sort(), where).toEqual(
          ["error", ...context].sort(),
        );
      }
    }
    expect(seen).toBeGreaterThanOrEqual(7);
  });

  it("every oneOf in the published document has a discriminator", () => {
    const found: string[] = [];
    const walk = (value: unknown, at: string): void => {
      if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${at}/${i}`));
      if (typeof value !== "object" || value === null) return;
      for (const [key, v] of Object.entries(value)) {
        if (key === "oneOf") {
          const field = discriminatorOf(v);
          expect(field, at).not.toBeNull();
          found.push(`${at} ${String(field)}`);
        }
        walk(v, `${at}/${key}`);
      }
    };
    walk(openapiDocument(), "");
    expect(found).toContain(
      "/paths//api/v1/profile/interface-locale/post/responses/403/content/application/json/schema error",
    );
    expect(found).toContain(
      "/paths//api/v1/profile/interface-locale/post/responses/400/content/application/json/schema error",
    );
  });
});
