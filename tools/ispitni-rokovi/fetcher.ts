import { createHash } from "node:crypto";

import type { FetchedSource } from "./types.ts";

export const USER_AGENT = "DucturaRokovi/1";
export const MIN_INTERVAL_MS = 5_000;
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: "error" },
) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type FetcherDeps = {
  fetchFn: FetchFn;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export type FetchResult =
  | { ok: true; source: FetchedSource }
  | {
      ok: false;
      code: "ROBOTS_DISALLOW" | "HTTP_STATUS" | "NETWORK" | "TOO_LARGE" | "NOT_HTTPS";
      detail: string;
    };

type Rule = { allow: boolean; path: string };

/** Rules of the group for our agent, else for `*` (RFC 9309, longest match wins, allow on a tie). */
export function parseRobots(text: string): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim();
    if (field === "user-agent") {
      if (current === null || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current !== null && (field === "allow" || field === "disallow") && value !== "") {
      current.rules.push({ allow: field === "allow", path: value });
    }
  }
  const mine = groups.filter((g) =>
    g.agents.some((a) => USER_AGENT.toLowerCase().startsWith(a) && a !== "*"),
  );
  const chosen = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes("*"));
  return chosen.flatMap((g) => g.rules);
}

function pathMatches(rulePath: string, path: string): boolean {
  const anchored = rulePath.endsWith("$");
  const pattern = (anchored ? rulePath.slice(0, -1) : rulePath)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}${anchored ? "$" : ""}`).test(path);
}

export function robotsAllows(rules: Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!pathMatches(rule.path, path)) continue;
    if (
      best === null ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best === null || best.allow;
}

/** Polite fetcher: robots.txt, one request per 5 s per host, fixed User-Agent, no cookies. */
export function createFetcher(deps: FetcherDeps) {
  const lastRequest = new Map<string, number>();
  const robots = new Map<string, Rule[] | { deny: string }>();

  async function request(
    url: string,
    host: string,
  ): Promise<{ status: number; bytes: Uint8Array }> {
    const last = lastRequest.get(host);
    if (last !== undefined) {
      const wait = last + MIN_INTERVAL_MS - deps.now();
      if (wait > 0) await deps.sleep(wait);
    }
    lastRequest.set(host, deps.now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await deps.fetchFn(url, {
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/pdf;q=0.9,*/*;q=0.1" },
        signal: controller.signal,
        redirect: "error",
      });
      // The body is read before the timer is cleared, so a stalled download is aborted too.
      return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function robotsFor(origin: string, host: string): Promise<Rule[] | { deny: string }> {
    const cached = robots.get(origin);
    if (cached !== undefined) return cached;
    let result: Rule[] | { deny: string };
    try {
      const response = await request(`${origin}/robots.txt`, host);
      if (response.status === 200) {
        result = parseRobots(new TextDecoder().decode(response.bytes));
      } else if (response.status >= 400 && response.status < 500) {
        result = [];
      } else {
        result = { deny: `robots.txt vratio ${response.status}` };
      }
    } catch (error) {
      result = {
        deny: `robots.txt nedostupan (${error instanceof Error ? error.name : "greška"})`,
      };
    }
    robots.set(origin, result);
    return result;
  }

  async function get(url: string): Promise<FetchResult> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return { ok: false, code: "NOT_HTTPS", detail: url };
    const rules = await robotsFor(parsed.origin, parsed.host);
    if ("deny" in rules)
      return { ok: false, code: "ROBOTS_DISALLOW", detail: `${rules.deny}: ${url}` };
    if (!robotsAllows(rules, `${parsed.pathname}${parsed.search}`)) {
      return { ok: false, code: "ROBOTS_DISALLOW", detail: url };
    }
    try {
      const response = await request(url, parsed.host);
      if (response.status !== 200)
        return { ok: false, code: "HTTP_STATUS", detail: `${response.status} ${url}` };
      const { bytes } = response;
      if (bytes.byteLength > MAX_BYTES) return { ok: false, code: "TOO_LARGE", detail: url };
      return {
        ok: true,
        source: { url, bytes, sha256: createHash("sha256").update(bytes).digest("hex") },
      };
    } catch (error) {
      return {
        ok: false,
        code: "NETWORK",
        detail: `${url}: ${error instanceof Error ? error.name : "error"}`,
      };
    }
  }

  return { get };
}
