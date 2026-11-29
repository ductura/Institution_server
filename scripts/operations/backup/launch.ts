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
  // A fragment is not part of a WHATWG query, but libpq reads `#?host=...`
  // as parameters (Codex P1 on #1083): such a URL is never passed on.
  if (url.includes("#")) return null;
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
  // libpq also takes a password from the query string; it moves out too.
  // libpq only percent-decodes the query (a `+` stays a `+`), so the pair is
  // cut from the query as written and the other pairs keep their encoding
  // (Codex P2 on #1083); URLSearchParams would form-decode and re-encode.
  const kept: string[] = [];
  let query: string | undefined;
  for (const pair of parsed.search === "" ? [] : parsed.search.slice(1).split("&")) {
    const equals = pair.indexOf("=");
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(equals === -1 ? pair : pair.slice(0, equals));
      value = equals === -1 ? "" : decodeURIComponent(pair.slice(equals + 1));
    } catch {
      return null;
    }
    if (key !== "password") {
      kept.push(pair);
      continue;
    }
    if (query !== undefined) return null;
    query = value;
  }
  if (query !== undefined) {
    if (password !== "") return null;
    password = query;
    parsed.search = kept.length === 0 ? "" : `?${kept.join("&")}`;
  }
  parsed.password = "";
  return { url: parsed.toString(), password: password === "" ? undefined : password };
}
