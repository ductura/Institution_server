// IDE-2FA-SRV: the time-based one-time password of RFC 6238 (HMAC-SHA1,
// 30-second steps, 6 digits) as a second factor after the AAI session, never
// a way to sign in (D-09). Pure functions over node:crypto: the secret, the
// code and the recovery codes never leave this module in a log or an error.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** One step before and after the current one (RFC 6238 §5.2). */
export const TOTP_WINDOW = 1;
/** 160 bits, the HMAC-SHA1 key length RFC 4226 §4 recommends. */
export const TOTP_SECRET_BYTES = 20;
export const RECOVERY_CODE_COUNT = 10;
/** 16 base32 characters, 80 random bits per code. */
const RECOVERY_CODE_CHARS = 16;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** The time step of a moment in milliseconds since the epoch. */
export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/** HOTP (RFC 4226 §5.3) of a step, `digits` long; the RFC 6238 vectors use SHA-1. */
export function totpCode(secret: Uint8Array, step: number, digits = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

const CODE_FORMAT = /^[0-9]{6}$/u;

/**
 * The step a code matches within the window, or null. A step at or below
 * `lastStep` (the last accepted step of the credential) never matches, so a
 * code is accepted once (replay guard). Every candidate is compared, in
 * constant time, whatever matched before it.
 */
export function matchTotp(
  secret: Uint8Array,
  code: string,
  nowMs: number,
  lastStep: number | null,
): number | null {
  if (!CODE_FORMAT.test(code)) return null;
  const sent = Buffer.from(code, "utf8");
  const now = totpStep(nowMs);
  let found: number | null = null;
  for (let step = now - TOTP_WINDOW; step <= now + TOTP_WINDOW; step += 1) {
    const equal = timingSafeEqual(Buffer.from(totpCode(secret, step), "utf8"), sent);
    if (equal && found === null && (lastStep === null || step > lastStep)) found = step;
  }
  return found;
}

/**
 * The otpauth URI an authenticator app reads. The label is the service only:
 * no name, e-mail or account id goes to the phone.
 */
export function otpauthUri(secretBase32: string): string {
  const query = `secret=${secretBase32}&issuer=Ductura&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
  return `otpauth://totp/Ductura?${query}`;
}

/** A new secret; `random` only for tests. */
export function newTotpSecret(random: (size: number) => Uint8Array = randomBytes): Buffer {
  return Buffer.from(random(TOTP_SECRET_BYTES));
}

/**
 * Recovery codes: 80 random bits each, shown once as XXXX-XXXX-XXXX-XXXX.
 * They are stored as SHA-256 of the canonical form. A fast unkeyed hash is
 * enough here: the codes are uniformly random with 80 bits, so a stolen hash
 * cannot be reversed by guessing, unlike a password; attempts online are
 * limited by the same lockout as TOTP codes.
 */
export function newRecoveryCodes(random: (size: number) => Uint8Array = randomBytes): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const text = base32Encode(random(10)).slice(0, RECOVERY_CODE_CHARS);
    return text.match(/.{4}/gu)?.join("-") ?? text;
  });
}

const RECOVERY_FORMAT = /^[A-Z2-7]{16}$/u;

/** SHA-256 of a recovery code in canonical form, or null when it is no code. */
export function recoveryCodeHash(code: string): Buffer | null {
  if (code.length > 32) return null;
  const canonical = code.replace(/[-\s]/gu, "").toUpperCase();
  if (!RECOVERY_FORMAT.test(canonical)) return null;
  return createHash("sha256").update(canonical, "utf8").digest();
}

/** DUCTURA_TOTP_KEY: 32 bytes in canonical base64. */
export const TOTP_KEY_BYTES = 32;

/**
 * The key of DUCTURA_TOTP_KEY: null when unset or blank (TOTP enrolment then
 * answers 503, nothing else changes), "invalid" when set but not exactly 32
 * bytes of canonical base64 (a startup problem). The value is never echoed.
 */
export function parseTotpKey(value: string | undefined): Buffer | null | "invalid" {
  const text = (value ?? "").trim();
  if (text === "") return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return "invalid";
  const key = Buffer.from(text, "base64");
  if (key.length !== TOTP_KEY_BYTES || key.toString("base64") !== text) return "invalid";
  return key;
}

/** The startup problems of the TOTP key, without its value. */
export function totpKeyProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  return parseTotpKey(env.DUCTURA_TOTP_KEY) === "invalid"
    ? ["DUCTURA_TOTP_KEY is not 32 bytes in base64"]
    : [];
}

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** The additional data binds a ciphertext to its credential row. */
const aad = (credentialId: string) => Buffer.from(`ductura-totp-v1:${credentialId}`, "utf8");

export type SealedSecret = { readonly ciphertext: Buffer; readonly nonce: Buffer };

/** AES-256-GCM of a secret for one credential; the ciphertext carries the tag at its end. */
export function sealTotpSecret(
  key: Buffer,
  credentialId: string,
  secret: Uint8Array,
  random: (size: number) => Uint8Array = randomBytes,
): SealedSecret {
  const nonce = Buffer.from(random(NONCE_BYTES));
  const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(aad(credentialId));
  const body = Buffer.concat([cipher.update(secret), cipher.final()]);
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce };
}

/** The secret, or null when the key, the credential or the bytes do not match. */
export function openTotpSecret(
  key: Buffer,
  credentialId: string,
  sealed: SealedSecret,
): Buffer | null {
  if (sealed.nonce.length !== NONCE_BYTES || sealed.ciphertext.length <= TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.nonce).setAAD(aad(credentialId));
    decipher.setAuthTag(sealed.ciphertext.subarray(-TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.ciphertext.subarray(0, -TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    return null;
  }
}
