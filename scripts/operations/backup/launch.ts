// The Launch of server/backup over node's spawn: no shell, and the child gets
// only PATH and the variables the caller names, so no PG*, PSQL* or other
// variable of this process can point a tool at another server. splitPassword
// takes the password out of a URL from the environment, so server/backup
// passes it to a child only as PGPASSWORD, never in argv.
import { spawn } from "node:child_process";

import type { Launch } from "../../../server/backup/index.ts";

export function processLaunch(path: string | undefined): Launch {
  return (command, args, env) =>
    spawn(command, [...args], {
      env: { ...(path === undefined ? {} : { PATH: path }), ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
}

/** The URL without its password, and the decoded password; null for no URL. */
export function splitPassword(url: string): { url: string; password: string | undefined } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  let password: string;
  try {
    password = decodeURIComponent(parsed.password);
  } catch {
    return null;
  }
  parsed.password = "";
  return { url: parsed.toString(), password: password === "" ? undefined : password };
}
