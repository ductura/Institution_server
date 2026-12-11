// STU-KALENDAR-VEZA (Ductus#2071): the secret of a calendar link. 32 random
// bytes in base64url (43 characters), as a session token; only its SHA-256
// ever goes to the database, so a copy of the database opens no feed.
import { createHash, randomBytes } from "node:crypto";

const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

/** A new secret of a calendar link. */
export const newCalendarFeedToken = (): string => randomBytes(32).toString("base64url");

/** Whether `value` has the form of a secret (unknown secrets have it too). */
export const isCalendarFeedToken = (value: string): boolean => TOKEN.test(value);

/** The 32 bytes the database keeps and looks a link up by. */
export const calendarFeedTokenHash = (token: string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(token, "utf8").digest());
