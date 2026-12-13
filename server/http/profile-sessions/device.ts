// POST-SRV-MOJE-SESIJE: the rough kind of browser and of system of a request,
// each a code of a closed list. Only the family is kept, never a version, a
// build, a model, a language or the User-Agent itself, so the pair is shared
// by millions of browsers and fingerprints nobody. Without a User-Agent
// nothing is noted (null); one that names no known family is "other".
import type { OwnSessionDevice } from "../../database/index.ts";

/** Longer User-Agents are not read at all (browsers send far less). */
export const USER_AGENT_MAX = 512;

type Rule<T extends string> = readonly [RegExp, T];

// The order matters: Edge and Opera also name Chrome, and every browser on
// iOS (CriOS, FxiOS, EdgiOS) names Safari.
const BROWSERS: readonly Rule<OwnSessionDevice["browser"]>[] = [
  [/\b(?:Edg|EdgA|EdgiOS|Edge)\//u, "edge"],
  [/\b(?:OPR|OPiOS|Opera)\//u, "opera"],
  [/\b(?:Firefox|FxiOS)\//u, "firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//u, "chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//u, "safari"],
];

// Android names Linux, iPadOS may name Mac OS X together with Mobile.
const PLATFORMS: readonly Rule<OwnSessionDevice["platform"]>[] = [
  [/\b(?:iPhone|iPad|iPod)\b/u, "ios"],
  [/\bAndroid\b/u, "android"],
  [/\bCrOS\b/u, "chromeos"],
  [/\bWindows\b/u, "windows"],
  [/\bMacintosh\b.*\bMobile\//u, "ios"],
  [/\b(?:Macintosh|Mac OS X)\b/u, "macos"],
  [/\bLinux\b/u, "linux"],
];

function first<T extends string>(rules: readonly Rule<T>[], agent: string): T | "other" {
  for (const [pattern, code] of rules) if (pattern.test(agent)) return code;
  return "other";
}

/**
 * The device of a request from its User-Agent header (one value, as Node
 * joins repeated ones never for this header): null without one, an empty one
 * or one longer than USER_AGENT_MAX.
 */
export function deviceOf(
  userAgent: string | readonly string[] | undefined,
): OwnSessionDevice | null {
  if (typeof userAgent !== "string") return null;
  const agent = userAgent.trim();
  if (agent.length === 0 || agent.length > USER_AGENT_MAX) return null;
  return { browser: first(BROWSERS, agent), platform: first(PLATFORMS, agent) };
}
