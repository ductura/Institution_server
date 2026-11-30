// SRV-PREPUSH-LAGANI (Ductus#2063): the light pre-push step. Runs Squawk on the
// migrations that are new or changed against the merge base with origin/main,
// with the same pin, rules and fixtures as CI (squawk-migrations.ts, which this
// file only calls). No tests: they are CI's job (RAM of the laptop).
//
//   node scripts/db/squawk-prepush.ts
//
// The binary is read from SQUAWK_BIN or from the default place
// `.local/squawk/<version>/<asset>` (.local is not in git). If it is missing,
// the push stops with the steps to get it; squawk-migrations.ts then checks its
// SHA-256 against the pin before every run.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { main as lint, pinFor, SQUAWK } from "./squawk-migrations.ts";

export const BASE_REF = "origin/main";

/** Where the binary is looked for: SQUAWK_BIN first, then the default place. */
export function binaryPath(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  const named = env.SQUAWK_BIN;
  if (named) return path.resolve(named);
  return path.resolve(".local", "squawk", SQUAWK.version, pinFor(platform, arch).asset);
}

/** The message of a push that stops because there is no binary. */
export function missingMessage(
  binary: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  const { asset, sha256 } = pinFor(platform, arch);
  return [
    `squawk ${SQUAWK.version} is not at ${binary}: the pre-push lint of migrations cannot run.`,
    `1. Download https://github.com/sbdchd/squawk/releases/download/v${SQUAWK.version}/${asset}`,
    `2. Save it as ${binary} (or set SQUAWK_BIN to its path); on linux and macOS also chmod +x.`,
    `3. Its SHA-256 must be ${sha256}; squawk-migrations.ts checks it before every run.`,
    "Push again afterwards. CI lints the same migrations with the same binary.",
  ].join("\n");
}

/** The commit the push is measured against, or null if the base ref is missing. */
export function mergeBase(ref: string = BASE_REF): string | null {
  try {
    return execFileSync("git", ["merge-base", "HEAD", ref], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function run(
  env: Record<string, string | undefined> = process.env,
  exists: (file: string) => boolean = existsSync,
  base: () => string | null = mergeBase,
): number {
  const binary = binaryPath(env);
  if (!exists(binary)) {
    console.error(missingMessage(binary));
    return 1;
  }
  const sha = base();
  if (sha === null || !/^[0-9a-f]{40}$/.test(sha)) {
    console.error(
      `no merge base with ${BASE_REF}: run "git fetch origin main" and push again; the lint needs it to know which migrations are new.`,
    );
    return 1;
  }
  return lint(["--squawk", binary, "--base", sha]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
