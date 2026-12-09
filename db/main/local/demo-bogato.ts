// DEMO-BOGATO: loads the rich invented demo of demo-fakultet (demo-bogato.sql)
// into the local compose database, after the seed:
//
//   node db/main/local/demo-bogato.ts        (after pnpm db:seed)
//
// The same psql invocation as demo-k3.ts (compose superuser, or a native psql
// target on the local socket); the SQL refuses any other target itself. A
// rerun adds only closed sessions. Prints no token, code or identifier.
// Staging loads the same file by docs/STAGING.md step 6c, never this runner.
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadInvocation, type Invocation } from "./demo-k3.ts";
import type { Env } from "./psql-target.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SQL_FILE = fileURLToPath(new URL("./demo-bogato.sql", import.meta.url));

export function main(
  env: Env = process.env,
  argv: string[] = process.argv.slice(2),
  psql: unknown = undefined,
): Promise<void> {
  if (env["NODE_ENV"] === "production")
    return Promise.reject(new Error("the rich demo data is refused in production"));
  // No argument: one given is refused, never ignored.
  if (argv.length !== 0) return Promise.reject(new Error("the rich demo data takes no argument"));
  let invocation: Invocation;
  try {
    invocation = loadInvocation(psql, env);
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error("the psql target was refused"),
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: ROOT,
      env: invocation.env ?? env,
      stdio: ["pipe", "ignore", "inherit"],
      windowsHide: true,
    });
    child.once("error", () => reject(new Error("could not start psql")));
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("the rich demo data was not loaded")),
    );
    createReadStream(SQL_FILE).pipe(child.stdin);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => console.log("The rich demo of demo-fakultet is in place."),
    (error: unknown) => {
      console.error(
        `${error instanceof Error ? error.message : "failed"}; check that the local stack is up and seeded.`,
      );
      process.exitCode = 1;
    },
  );
}
