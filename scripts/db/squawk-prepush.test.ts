// SRV-PREPUSH-LAGANI: the pre-push step uses the CI pin, stops with clear steps
// when the binary is missing and never lints without a base.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { binaryPath, missingMessage, run } from "./squawk-prepush.ts";
import { pinFor, SQUAWK } from "./squawk-migrations.ts";

const withBin = (bin: string): Record<string, string> => Object.fromEntries([["SQUAWK_BIN", bin]]);

test("SQUAWK_BIN wins; the default place carries the pinned version and asset", () => {
  assert.equal(binaryPath(withBin("/x/squawk"), "linux", "x64"), path.resolve("/x/squawk"));
  assert.equal(
    binaryPath({}, "win32", "x64"),
    path.resolve(".local", "squawk", SQUAWK.version, "squawk-windows-x64.exe"),
  );
});

test("the missing-binary message names the pinned download, the place and the SHA-256", () => {
  const message = missingMessage("/p/squawk", "win32", "x64");
  const pin = pinFor("win32", "x64");
  assert.ok(message.includes(`v${SQUAWK.version}/${pin.asset}`));
  assert.ok(message.includes(pin.sha256));
  assert.ok(message.includes("/p/squawk") && message.includes("SQUAWK_BIN"));
});

test("a missing binary stops the push before anything is linted", () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (line: string) => void errors.push(line);
  try {
    const status = run(
      withBin("/none"),
      () => false,
      () => {
        throw new Error("base must not be read");
      },
    );
    assert.equal(status, 1);
  } finally {
    console.error = original;
  }
  assert.ok(errors.join("\n").includes("is not at"));
});

test("without a merge base the push stops instead of linting nothing", () => {
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(
      run(
        withBin("/b"),
        () => true,
        () => null,
      ),
      1,
    );
    assert.equal(
      run(
        withBin("/b"),
        () => true,
        () => "main",
      ),
      1,
    );
  } finally {
    console.error = original;
  }
});

test("lefthook runs only squawk and typecheck on pre-push, no tests, and no bypass", () => {
  const hook = readFileSync("lefthook.yml", "utf8");
  const pre = hook.slice(hook.indexOf("pre-push:"));
  assert.ok(pre.includes("node scripts/db/squawk-prepush.ts"));
  assert.ok(pre.includes("pnpm typecheck"));
  assert.ok(!/vitest|pnpm test|--no-verify/.test(pre.replace(/#.*$/gm, "")));
});
