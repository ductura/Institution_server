import { createHash } from "node:crypto";

import { hashSessionToken } from "./session-token.ts";

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/**
 * Plain-text label the device label is derived from (KONZ-UREDJAJ-SRV);
 * versioned, and other than SESSION_TAG_LABEL and ACCOUNT_SESSION_TAG_LABEL,
 * so the value names neither the tab mark nor the tag of GET /api/v1/me.
 */
export const DEVICE_LABEL_LABEL = "ductura-device-label-v1";

/**
 * The device of one session, for the "from where" of an action record
 * (public.action_record.device_label in the logs database). The server issues
 * it, never the client: it is derived from the session token the server
 * issued at login (newSessionToken, 256 random bits; identity.session.token_hash
 * is unique and never rotates), so one session has one label for its whole
 * life and every new login another, for the same person and browser too. A
 * request cannot choose it, only present its cookie.
 *
 * SHA-256 over the label, a newline and the token's SHA-256 (the digest the
 * database keeps as token_hash, so the database can derive the same label
 * from a session row without the token), as a lowercase UUID of version 8
 * (RFC 9562 §5.8). It reveals neither the token nor its digest, and the
 * person, the institution and the session id are not inputs at all.
 *
 * Null without a well-formed token: no cookie, no device.
 */
export function deviceLabel(token: string | undefined): string | null {
  if (token === undefined || !TOKEN_FORMAT.test(token)) return null;
  const bytes = createHash("sha256")
    .update(`${DEVICE_LABEL_LABEL}\n`, "utf8")
    .update(hashSessionToken(token))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
