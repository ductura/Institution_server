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

const SHA = "a".repeat(40);
const quiet = <T>(fn: (errors: string[], logs: string[]) => T): T => {
  const errors: string[] = [];
  const logs: string[] = [];
  const [error, log] = [console.error, console.log];
  console.error = (line: string) => void errors.push(line);
  console.log = (line: string) => void logs.push(line);
  try {
    return fn(errors, logs);
  } finally {
    console.error = error;
    console.log = log;
  }
};
const never = (): never => {
  throw new Error("must not be called");
};

test("no changed migration: exit 0 without asking for the binary", () => {
  quiet((_errors, logs) => {
    assert.equal(
      run(
        withBin("/none"),
        never,
        () => SHA,
        () => [],
      ),
      0,
    );
    assert.equal(
      run(
        {},
        never,
        () => SHA,
        () => [],
        "darwin",
        "arm64",
      ),
      0,
    );
    assert.ok(logs.join("\n").includes("nothing to lint"));
  });
});

test("a changed migration and a missing binary stop the push with the steps", () => {
  quiet((errors) => {
    assert.equal(
      run(
        withBin("/none"),
        () => false,
        () => SHA,
        () => ["20261201000000_x.sql"],
      ),
      1,
    );
    assert.ok(errors.join("\n").includes("is not at"));
  });
});

test("a changed migration on a platform without a pin says so, not macOS steps", () => {
  quiet((errors) => {
    assert.equal(
      run(
        {},
        never,
        () => SHA,
        () => ["20261201000000_x.sql"],
        "darwin",
        "arm64",
      ),
      1,
    );
    const text = errors.join("\n");
    assert.ok(text.includes("not darwin-arm64") && text.includes("linux-x64"));
    assert.ok(!missingMessage("/p", "linux", "x64").includes("macOS"));
  });
});

test("without a merge base the push stops instead of linting nothing", () => {
  quiet(() => {
    assert.equal(
      run(
        withBin("/b"),
        () => true,
        () => null,
        never,
      ),
      1,
    );
    assert.equal(
      run(
        withBin("/b"),
        () => true,
        () => "main",
        never,
      ),
      1,
    );
  });
});

test("lefthook runs only squawk and typecheck on pre-push, no tests, and no bypass", () => {
  const hook = readFileSync("lefthook.yml", "utf8");
  const pre = hook.slice(hook.indexOf("pre-push:"));
  assert.ok(pre.includes("node scripts/db/squawk-prepush.ts"));
  assert.ok(pre.includes("pnpm typecheck:prepush"));
  assert.ok(!/pnpm typecheck\s*$/m.test(pre));
  assert.ok(!/vitest|pnpm test|--no-verify/.test(pre.replace(/#.*$/gm, "")));
});
