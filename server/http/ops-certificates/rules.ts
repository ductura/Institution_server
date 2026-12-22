// OPR-CER-1-SRV: what the operator's read of the certificates and mail records
// says about an answer of the network. Pure: the lookups and the TLS handshake
// are network.ts.
// What the network gives, and how its errors are read, is here too.

/** A certificate this many days or fewer before its end is "expiring". */
export const CERTIFICATE_WARN_DAYS = 30;
/** The longest TXT record kept; a longer one is invalid, never cut. */
export const DNS_RECORD_MAX = 2048;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What one lookup gave: its records, no record, or no answer. */
export type Lookup<T> =
  { readonly ok: true; readonly records: readonly T[] } | { readonly ok: false };

export type CertificateState =
  "ok" | "expiring" | "expired" | "untrusted" | "name_mismatch" | "unreachable";

export type Handshake =
  | { readonly ok: true; readonly validTo: Date }
  | { readonly ok: false; readonly reason: "expired" | "untrusted" | "name_mismatch" }
  | { readonly ok: false; readonly reason: "unreachable" };

export type Certificate = {
  readonly host: string;
  readonly state: CertificateState;
  /** The end of a certificate that passed validation; otherwise null. */
  readonly validTo: string | null;
  /** Whole days left, rounded down; null with validTo. */
  readonly daysLeft: number | null;
};

export function certificateOf(host: string, handshake: Handshake, now: Date): Certificate {
  if (!handshake.ok) return { host, state: handshake.reason, validTo: null, daysLeft: null };
  const left = handshake.validTo.getTime() - now.getTime();
  const daysLeft = Math.floor(left / DAY_MS);
  const state = left <= 0 ? "expired" : daysLeft <= CERTIFICATE_WARN_DAYS ? "expiring" : "ok";
  return { host, state, validTo: handshake.validTo.toISOString(), daysLeft };
}

export type RecordState = "ok" | "missing" | "invalid" | "unavailable";

export type SpfRecord = {
  readonly state: RecordState;
  readonly record: string | null;
};

/** RFC 7208: exactly one TXT record that starts with v=spf1; two are an error. */
export function spfOf(txt: Lookup<string>): SpfRecord {
  if (!txt.ok) return { state: "unavailable", record: null };
  const found = txt.records.filter((r) => /^v=spf1(?: |$)/iu.test(r));
  const [record] = found;
  if (record === undefined) return { state: "missing", record: null };
  if (found.length > 1 || record.length > DNS_RECORD_MAX) return { state: "invalid", record: null };
  return { state: "ok", record };
}

export type DmarcPolicy = "none" | "quarantine" | "reject";

export type DmarcRecord = {
  readonly state: RecordState;
  readonly policy: DmarcPolicy | null;
};

/** RFC 7489: one TXT record v=DMARC1 with a policy p. */
export function dmarcOf(txt: Lookup<string>): DmarcRecord {
  if (!txt.ok) return { state: "unavailable", policy: null };
  const found = txt.records.filter((r) => /^v=DMARC1\s*(?:;|$)/u.test(r));
  const [record] = found;
  if (record === undefined) return { state: "missing", policy: null };
  const policy = /;\s*p\s*=\s*(none|quarantine|reject)\s*(?:;|$)/iu.exec(record)?.[1];
  if (found.length > 1 || policy === undefined) return { state: "invalid", policy: null };
  return { state: "ok", policy: policy.toLowerCase() as DmarcPolicy };
}

export type DkimKey = {
  readonly state: RecordState;
  /** The public key of the record in base64, as published; null unless ok. */
  readonly publicKey: string | null;
};

/** RFC 6376: the selector's TXT record with a non-empty p (empty means revoked). */
export function dkimOf(txt: Lookup<string>): DkimKey {
  if (!txt.ok) return { state: "unavailable", publicKey: null };
  if (txt.records.length === 0) return { state: "missing", publicKey: null };
  const [record] = txt.records;
  const tags = (record ?? "").split(";").map((t) => t.trim());
  const p = tags.find((t) => /^p\s*=/u.test(t));
  const publicKey = p?.slice(p.indexOf("=") + 1).replace(/\s/gu, "") ?? "";
  const version = tags.find((t) => /^v\s*=/u.test(t));
  const valid =
    txt.records.length === 1 &&
    (version === undefined || /^v\s*=\s*DKIM1$/u.test(version)) &&
    publicKey.length <= DNS_RECORD_MAX &&
    /^[A-Za-z0-9+/]+={0,2}$/u.test(publicKey);
  return valid ? { state: "ok", publicKey } : { state: "invalid", publicKey: null };
}

export type MailExchanger = {
  readonly priority: number;
  readonly exchange: string;
};

export type Network = {
  addresses(name: string): Promise<Lookup<string>>;
  mail(name: string): Promise<Lookup<MailExchanger>>;
  nameservers(name: string): Promise<Lookup<string>>;
  /** Each TXT record with its strings joined. */
  txt(name: string): Promise<Lookup<string>>;
  handshake(host: string): Promise<Handshake>;
};

/** ENODATA and ENOTFOUND say there is no record; anything else is no answer. */
export async function lookupOf<T>(query: Promise<readonly T[]>): Promise<Lookup<T>> {
  try {
    return { ok: true, records: await query };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return code === "ENODATA" || code === "ENOTFOUND" ? { ok: true, records: [] } : { ok: false };
  }
}

const UNTRUSTED = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_UNTRUSTED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_SIGNATURE_FAILURE",
]);

/** The reason of a handshake that failed, from the error's code. */
export function failedHandshake(code: unknown): Handshake {
  if (code === "CERT_HAS_EXPIRED") return { ok: false, reason: "expired" };
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return { ok: false, reason: "name_mismatch" };
  if (typeof code === "string" && UNTRUSTED.has(code)) return { ok: false, reason: "untrusted" };
  return { ok: false, reason: "unreachable" };
}
