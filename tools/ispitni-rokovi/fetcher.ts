import { createHash } from "node:crypto";

import type { FetchedSource } from "./types.ts";

export const USER_AGENT = "DucturaRokovi/1";
export const MIN_INTERVAL_MS = 5_000;
export const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: "error" },
) => Promise<{
  status: number;
  /** Read chunk by chunk when present, so the size limit applies while the body is downloaded. */
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type FetcherDeps = {
  fetchFn: FetchFn;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Response size limit in bytes (default 10 MiB); tests lower it. */
  maxBytes?: number;
};

class TooLargeError extends Error {}

async function readBody(
  response: Awaited<ReturnType<FetchFn>>,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.body) {
    const all = new Uint8Array(await response.arrayBuffer());
    if (all.byteLength > maxBytes) throw new TooLargeError();
    return all;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new TooLargeError();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type FetchResult =
  | { ok: true; source: FetchedSource }
  | {
      ok: false;
      code: "ROBOTS_DISALLOW" | "HTTP_STATUS" | "NETWORK" | "TOO_LARGE" | "NOT_HTTPS";
      detail: string;
    };

type Rule = { allow: boolean; path: string };

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const URL_ESCAPED = /^[\x00-\x20"<>`{|}\\^\x7f]$/;
const ESCAPES = /(?:%[0-9A-Fa-f]{2})+/g;

/** Decodes one run of percent escapes: unreserved ASCII and valid UTF-8 become characters. */
function decodeRun(run: string): string {
  const bytes = run
    .slice(1)
    .split("%")
    .map((hex) => Number.parseInt(hex, 16));
  const escape = (b: number) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i] ?? 0;
    if (b < 0x80) {
      const char = String.fromCharCode(b);
      // Reserved and other ASCII keep their escape: "%2F" is not the path separator.
      out += UNRESERVED.test(char) ? char : escape(b);
      i += 1;
      continue;
    }
    const length = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc2 ? 2 : 0;
    const seq = length > 0 ? bytes.slice(i, i + length) : [];
    let char: string | null = null;
    if (seq.length === length && length > 0) {
      try {
        char = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(seq));
      } catch {
        char = null;
      }
    }
    if (char === null) {
      out += escape(b);
      i += 1;
    } else {
      out += char;
      i += length;
    }
  }
  return out;
}

/**
 * One comparable form for a URL path and a robots.txt rule (RFC 9309 §2.2.2): escapes of
 * unreserved ASCII and of UTF-8 text are decoded, the text is put in NFC, and every
 * non-ASCII character is encoded again with upper-case hex. Reserved escapes stay, so
 * `%73tudiranje` and `studiranje` compare equal, and so do `zaštićeno`, its decomposed
 * form and `za%c5%a1ti%c4%87eno`.
 */
export function canonicalPath(raw: string): string {
  const decoded = raw.replace(ESCAPES, decodeRun).normalize("NFC");
  let out = "";
  for (const char of decoded) {
    // ASCII that a URL never carries raw (a blank, quotes, brackets) is compared as the
    // escape the URL parser writes, so `Disallow: /a b` also forbids `/a%20b`.
    if (URL_ESCAPED.test(char)) {
      out += `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
    } else if (char.charCodeAt(0) < 0x80) out += char;
    else {
      try {
        out += encodeURIComponent(char);
      } catch {
        out += "%EF%BF%BD"; // a lone surrogate cannot be encoded; it matches no real rule
      }
    }
  }
  return out;
}

/** Records robots.txt may carry that do not affect which paths we may fetch. */
const OTHER_RECORDS = new Set(["crawl-delay", "sitemap", "host", "clean-param", "request-rate"]);

/**
 * Rules of the group for our agent, else for `*` (RFC 9309, longest match wins, allow on
 * a tie). Null when a line cannot be read (no `field: value`, an unknown field, a rule
 * before any user-agent): a misspelt `Disallow` must not silently allow everything.
 */
export function parseRobots(text: string): Rule[] | null {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n|\r/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) return null;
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
    // Records outside groups (Sitemap, Crawl-delay) do not end a run of user-agent lines.
    if (OTHER_RECORDS.has(field)) continue;
    lastWasAgent = false;
    if (field === "allow" || field === "disallow") {
      if (current === null) return null;
      // A path rule starts with "/" or "*" (RFC 9309 §2.2.2); another value cannot be read,
      // and a misread Disallow must not allow everything.
      if (value !== "" && !/^[/*]/.test(value)) return null;
      // An empty Disallow forbids nothing; an empty Allow allows nothing new.
      if (value !== "")
        current.rules.push({ allow: field === "allow", path: canonicalPath(value) });
    } else {
      return null;
    }
  }
  // Our product token only (case-insensitive, an optional version after "/"): an empty or
  // shorter value such as "D" is another crawler, not us.
  const token = (USER_AGENT.split("/")[0] ?? "").toLowerCase();
  const mine = groups.filter((g) => g.agents.some((a) => a.split("/")[0]?.trim() === token));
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

/** `rules` come from parseRobots (already canonical); `rawPath` is put in the same form. */
export function robotsAllows(rules: Rule[], rawPath: string): boolean {
  const path = canonicalPath(rawPath);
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

/**
 * The domain the request interval is kept for: the last two labels of the host, so
 * `www.fpz.unizg.hr` and `www.erf.unizg.hr` share one interval (`unizg.hr`). For a host
 * under a two-label suffix this groups more than needed, which only makes the tool slower.
 */
export function domainOf(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "").split(".").slice(-2).join(".");
}

/** Polite fetcher: robots.txt, one request per 5 s per domain, fixed User-Agent, no cookies. */
export function createFetcher(deps: FetcherDeps) {
  const maxBytes = deps.maxBytes ?? MAX_BYTES;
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
      // The body is read before the timer is cleared, so a stalled download is aborted too,
      // and reading stops as soon as it exceeds the limit.
      return { status: response.status, bytes: await readBody(response, maxBytes) };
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
        result = parseRobots(new TextDecoder().decode(response.bytes)) ?? {
          deny: "robots.txt nije čitljiv",
        };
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
    const rules = await robotsFor(parsed.origin, domainOf(parsed.hostname));
    if ("deny" in rules)
      return { ok: false, code: "ROBOTS_DISALLOW", detail: `${rules.deny}: ${url}` };
    // `new URL("…/a?").search` is empty: keep the "?" so a rule `/a?` still matches.
    const query = (url.split("#")[0] ?? "").includes("?") ? parsed.search || "?" : "";
    if (!robotsAllows(rules, `${parsed.pathname}${query}`)) {
      return { ok: false, code: "ROBOTS_DISALLOW", detail: url };
    }
    try {
      const response = await request(url, domainOf(parsed.hostname));
      if (response.status !== 200)
        return { ok: false, code: "HTTP_STATUS", detail: `${response.status} ${url}` };
      const { bytes } = response;
      return {
        ok: true,
        source: { url, bytes, sha256: createHash("sha256").update(bytes).digest("hex") },
      };
    } catch (error) {
      if (error instanceof TooLargeError) return { ok: false, code: "TOO_LARGE", detail: url };
      return {
        ok: false,
        code: "NETWORK",
        detail: `${url}: ${error instanceof Error ? error.name : "error"}`,
      };
    }
  }

  return { get };
}
