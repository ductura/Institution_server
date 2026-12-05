// EVID-JAVNO-SIDRO: the configuration of the publication of the daily
// checkpoint outside our infrastructure and of its witnesses. The destination
// and the witnesses are the owner's choice (they are opened outside the
// repository); until the operator sets the destination nothing is published
// and no witness is asked. No address is written here.

/** The most witnesses one checkpoint asks (as MAX_DAILY_WITNESSES of evidence). */
export const MAX_ANCHOR_WITNESSES = 8;
/** The longest URL and verifier key read from the configuration. */
export const MAX_ANCHOR_URL_LENGTH = 512;
export const MAX_ANCHOR_VKEY_LENGTH = 512;
/** The longest witness list read, before it is parsed. */
export const MAX_ANCHOR_WITNESSES_TEXT = 8 * 1024;

export type AnchorWitnessConfig = {
  /** The witness's name: the part of its verifier key before the first `+`. */
  readonly name: string;
  /** The signed-note verifier key, checked by the caller (evidence parseWitnessVerifierKey). */
  readonly vkey: string;
  /** The witness's submission prefix; requests go to `<url>/add-checkpoint`. */
  readonly url: string;
};

export type AnchorConfig = {
  /** Where the day's note is published: `<publishUrl>/<day>.checkpoint`. */
  readonly publishUrl: string;
  /** A bearer token for the destination; null is none. Never logged. */
  readonly publishToken: string | null;
  readonly witnesses: readonly AnchorWitnessConfig[];
};

export type AnchorConfigInput = {
  publishUrl: string | undefined;
  publishToken: string | undefined;
  witnesses: string | undefined;
};

/** What is wrong with the configuration, by name only (never a value). */
export type AnchorConfigProblem =
  | "publish_url_invalid"
  | "publish_token_invalid"
  | "witnesses_without_destination"
  | "witnesses_invalid"
  | "witness_url_invalid"
  | "witness_name_repeated";

export type AnchorConfigResult =
  | { status: "off" }
  | { status: "on"; config: AnchorConfig }
  | { status: "invalid"; problems: AnchorConfigProblem[] };

const TOKEN = /^[A-Za-z0-9._~+/=-]{1,4096}$/u;
const NAME = /^[^\s+\p{Cc}\p{Cf}]+$/u;

const blank = (value: string | undefined): boolean => value === undefined || value.trim() === "";

/**
 * An `https:` URL without user, query or fragment, its path without a
 * trailing slash, or null. Only https: the note and the token leave over TLS.
 */
export function anchorUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_ANCHOR_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#"))
    return null;
  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
}

function readWitnesses(text: string): AnchorWitnessConfig[] | AnchorConfigProblem {
  if (text.length > MAX_ANCHOR_WITNESSES_TEXT) return "witnesses_invalid";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "witnesses_invalid";
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_ANCHOR_WITNESSES) return "witnesses_invalid";
  const witnesses: AnchorWitnessConfig[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item))
      return "witnesses_invalid";
    const entry = item as Record<string, unknown>;
    if (Object.keys(entry).sort().join() !== "url,vkey") return "witnesses_invalid";
    const { vkey } = entry;
    if (typeof vkey !== "string" || vkey.length > MAX_ANCHOR_VKEY_LENGTH)
      return "witnesses_invalid";
    const name = vkey.split("+")[0] ?? "";
    if (!NAME.test(name)) return "witnesses_invalid";
    const url = anchorUrl(entry.url);
    if (url === null) return "witness_url_invalid";
    if (witnesses.some((witness) => witness.name === name)) return "witness_name_repeated";
    witnesses.push({ name, vkey, url });
  }
  return witnesses;
}

/**
 * The anchor configuration from the operator's values: `off` while no
 * destination is set (then no witness may be set either), `invalid` with the
 * names of the problems, otherwise `on`.
 */
export function parseAnchorConfig(input: AnchorConfigInput): AnchorConfigResult {
  const problems: AnchorConfigProblem[] = [];
  if (blank(input.publishUrl)) {
    if (!blank(input.witnesses)) problems.push("witnesses_without_destination");
    if (!blank(input.publishToken)) problems.push("publish_token_invalid");
    return problems.length > 0 ? { status: "invalid", problems } : { status: "off" };
  }
  const publishUrl = anchorUrl(input.publishUrl);
  if (publishUrl === null) problems.push("publish_url_invalid");
  const token = blank(input.publishToken) ? null : input.publishToken!;
  if (token !== null && !TOKEN.test(token)) problems.push("publish_token_invalid");
  const witnesses = blank(input.witnesses) ? [] : readWitnesses(input.witnesses!);
  if (typeof witnesses === "string") problems.push(witnesses);
  if (problems.length > 0 || publishUrl === null || typeof witnesses === "string")
    return { status: "invalid", problems };
  return { status: "on", config: { publishUrl, publishToken: token, witnesses } };
}
