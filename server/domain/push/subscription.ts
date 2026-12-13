// SRV-PUSH: the validation of a browser PushSubscription (toJSON shape). The
// worker will POST to the endpoint, so the host must be on the allowlist of
// real push services (SSRF guard); the keys must be well-formed.
import { decodeBase64Url, encodeBase64Url } from "./base64url.ts";
import { isValidP256Point } from "./p256.ts";

/** Hosts of push services, compared in lowercase. */
export const PUSH_SERVICE_HOSTS: readonly string[] = Object.freeze([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
/** Host suffixes of push services; one non-empty label of letters, digits and hyphens must precede. */
export const PUSH_SERVICE_HOST_SUFFIXES: readonly string[] = Object.freeze([
  ".notify.windows.com",
  ".push.apple.com",
]);

export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
const LABEL = /^[a-z0-9-]+$/u;

export type PushSubscriptionInput = {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
};

export type PushSubscriptionResult =
  | { readonly ok: true; readonly subscription: PushSubscriptionInput }
  | { readonly ok: false; readonly reason: "invalid_input" | "endpoint_not_allowed" };

const INVALID = { ok: false, reason: "invalid_input" } as const;
const NOT_ALLOWED = { ok: false, reason: "endpoint_not_allowed" } as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hostAllowed(hostname: string): boolean {
  if (PUSH_SERVICE_HOSTS.includes(hostname)) return true;
  return PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => {
    if (!hostname.endsWith(suffix)) return false;
    const label = hostname.slice(0, hostname.length - suffix.length);
    return LABEL.test(label);
  });
}

export function parsePushSubscription(value: unknown): PushSubscriptionResult {
  if (!isPlainObject(value)) return INVALID;
  for (const key of Object.keys(value)) {
    if (key !== "endpoint" && key !== "keys" && key !== "expirationTime") return INVALID;
  }
  if ("expirationTime" in value) {
    const exp = value["expirationTime"];
    if (exp !== null && (typeof exp !== "number" || !Number.isFinite(exp))) return INVALID;
  }
  const { endpoint, keys } = value;
  if (typeof endpoint !== "string" || endpoint.length === 0) return INVALID;
  if (endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) return INVALID;
  if (!isPlainObject(keys)) return INVALID;
  for (const key of Object.keys(keys)) {
    if (key !== "p256dh" && key !== "auth") return INVALID;
  }
  const { p256dh, auth } = keys;
  if (typeof p256dh !== "string" || typeof auth !== "string") return INVALID;

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return INVALID;
  }
  if (url.protocol !== "https:") return INVALID;
  if (url.username !== "" || url.password !== "") return NOT_ALLOWED;
  if (url.port !== "") return NOT_ALLOWED;
  if (!hostAllowed(url.hostname.toLowerCase())) return NOT_ALLOWED;

  // Some browsers pad the keys; the stored form is always canonical, unpadded.
  const p256dhBytes = decodeBase64Url(unpadded(p256dh));
  if (p256dhBytes === undefined || !isValidP256Point(p256dhBytes)) return INVALID;
  const authBytes = decodeBase64Url(unpadded(auth));
  if (authBytes === undefined || authBytes.length !== 16) return INVALID;

  return {
    ok: true,
    subscription: {
      endpoint: url.href,
      p256dh: encodeBase64Url(p256dhBytes),
      auth: encodeBase64Url(authBytes),
    },
  };
}

/** At most two trailing "=" of base64 padding come off; more stays and fails to decode. */
function unpadded(value: string): string {
  return value.replace(/={1,2}$/u, "");
}
