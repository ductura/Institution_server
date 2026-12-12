import { randomBytes } from "node:crypto";

import { singleCookie } from "./cookie.ts";
import { hashSessionToken } from "./session-token.ts";

/**
 * KONZ-UREDJAJ-TRAJNI-SRV: the device cookie. A random 256-bit value the
 * server issues at a successful login and confirms at every later one; the
 * database keeps only its SHA-256 (identity.device) and labels each session
 * from it and the account (identity.open_session, thirteen arguments). The
 * client cannot choose a value: one the database does not know is replaced.
 * No logout clears it, as it says which browser, not who is signed in.
 */
export const DEVICE_COOKIE_NAME = "__Host-ductura-device";

/** 400 days, the longest lifetime a browser keeps (RFC 6265bis). */
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/** A fresh value and its hash, as the session token is drawn. */
export function newDeviceValue(): { value: string; hash: Buffer } {
  const value = randomBytes(32).toString("base64url");
  return { value, hash: hashSessionToken(value) };
}

/** The value the browser presented, by the rules of the session cookie; two or more count as none. */
export function deviceValueFromCookie(
  header: string | readonly string[] | undefined,
): string | undefined {
  return singleCookie(header, DEVICE_COOKIE_NAME);
}

/** The Set-Cookie of the device: the session cookie's attributes, for 400 days. */
export function deviceSetCookie(value: string): string {
  return `${DEVICE_COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}`;
}
