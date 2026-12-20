/**
 * Compact JWS for LTI 1.3: verification of a platform token and signing of the
 * tool's own tokens. LTI 1.3 fixes RS256, so that is the only algorithm; the
 * header is checked first, and `none`, HMAC and every other value are refused
 * before any key is looked at.
 */
import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";

import { Lti13Error } from "./errors.ts";

export const MAX_TOKEN_CHARS = 16 * 1024;

export type Json = Record<string, unknown>;

/** Finds the platform key for a header `kid`; refreshes its key set rarely. */
export type PlatformKeySource = {
  key(kid: string | undefined): Promise<KeyObject | undefined>;
};

/** The tool's signer: the private key stays behind it. */
export type ToolSigner = {
  kid: string;
  sign(input: Buffer): Promise<Buffer>;
  /** The public key as a JWK (`kty`, `n`, `e` only). */
  publicJwk: Readonly<{ kty: "RSA"; n: string; e: string }>;
};

const B64URL = /^[A-Za-z0-9_-]*$/;

function decodeObject(part: string): Json {
  if (!B64URL.test(part) || part.length % 4 === 1) throw new Lti13Error("token_malformed");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new Lti13Error("token_malformed");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Lti13Error("token_malformed");
  return parsed as Json;
}

export type VerifiedJws = { header: Json; payload: Json };

export async function verifyRs256(token: string, keys: PlatformKeySource): Promise<VerifiedJws> {
  if (token.length > MAX_TOKEN_CHARS) throw new Lti13Error("token_malformed");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !B64URL.test(p)) || parts[2] === "")
    throw new Lti13Error("token_malformed");
  const [h, p, s] = parts as [string, string, string];
  const header = decodeObject(h);
  if (
    header.alg !== "RS256" ||
    "crit" in header ||
    "jku" in header ||
    "x5u" in header ||
    "jwk" in header
  )
    throw new Lti13Error("token_algorithm");
  const kid = header.kid;
  if (kid !== undefined && typeof kid !== "string") throw new Lti13Error("token_malformed");
  const payload = decodeObject(p);
  let key: KeyObject | undefined;
  try {
    key = await keys.key(kid);
  } catch {
    throw new Lti13Error("key_set");
  }
  if (!key || key.asymmetricKeyType !== "rsa") throw new Lti13Error("token_key");
  if (
    key.asymmetricKeyDetails?.modulusLength !== undefined &&
    key.asymmetricKeyDetails.modulusLength < 2048
  )
    throw new Lti13Error("token_key");
  const ok = verify("sha256", Buffer.from(`${h}.${p}`, "ascii"), key, Buffer.from(s, "base64url"));
  if (!ok) throw new Lti13Error("token_signature");
  return { header, payload };
}

export async function signRs256(payload: Json, signer: ToolSigner): Promise<string> {
  const header = { alg: "RS256", typ: "JWT", kid: signer.kid };
  const input = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const signature = await signer.sign(Buffer.from(input, "ascii"));
  return `${input}.${signature.toString("base64url")}`;
}

/**
 * A signer over an RSA private key held in memory: the tool's key read from the
 * server's secret (DUCTURA_LTI13_TOOL_KEY, §6), or a key made by a test.
 */
export function createLocalSigner(kid: string, privateKey: KeyObject): ToolSigner {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string")
    throw new Lti13Error("token_key");
  return {
    kid,
    publicJwk: { kty: "RSA", n: jwk.n, e: jwk.e },
    sign: (input) => Promise.resolve(sign("sha256", input, privateKey)),
  };
}

/** The tool's public key set, for the platform to fetch. */
export function toolJwks(signers: readonly ToolSigner[]): { keys: Json[] } {
  return {
    keys: signers.map((s) => ({ ...s.publicJwk, kid: s.kid, alg: "RS256", use: "sig" })),
  };
}
