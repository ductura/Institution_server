// Offline check of one RFC 3161 vector against the time-stamp port (ISTR-2,
// SRV-TSA-PORT-ISPRAVCI). The vector holds the stamped note, the request, the
// response and the pinned anchors; the check rebuilds the request, verifies the
// response with the port and then runs six regressions that must each be
// refused with one exact reason code. No network: nothing here calls a TSA.
import {
  buildTimeStampRequest,
  MAX_RESPONSE_BYTES,
  NONCE_BYTES,
  parseAnchorsPem,
  verifyTimeStampResponse,
  type TrustMaterial,
  type TsaErrorCode,
  type VerifiedTimeStamp,
} from "../../server/external/tsa/index.ts";

export const TSA_VECTOR_FORMAT = "istr-2-offline-vector-v1";
/** A vector file is the response (at most MAX_RESPONSE_BYTES) in base64 plus a few certificates. */
export const MAX_VECTOR_FILE_BYTES = 1024 * 1024;

export type TsaVector = {
  readonly format: typeof TSA_VECTOR_FORMAT;
  /** The bytes that were stamped (the note); the request carries only their SHA-256. */
  readonly note: Uint8Array;
  readonly nonce: Uint8Array;
  /** DER TimeStampReq as sent. */
  readonly request: Uint8Array;
  /** DER TimeStampResp exactly as received. */
  readonly response: Uint8Array;
  readonly anchorsPem: string;
  /** Anchors the response must NOT chain to (the "foreign anchor" regression). */
  readonly foreignAnchorsPem: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
};

export type RegressionName =
  | "changed-note"
  | "wrong-nonce"
  | "gen-time-outside-window"
  | "trailing-bytes"
  | "truncated-der"
  | "foreign-anchor";

/** Each regression and the one code the port must answer with. */
export const REGRESSIONS: Readonly<Record<RegressionName, TsaErrorCode>> = {
  "changed-note": "TSA_IMPRINT_MISMATCH",
  "wrong-nonce": "TSA_NONCE_MISMATCH",
  "gen-time-outside-window": "TSA_GEN_TIME",
  "trailing-bytes": "TSA_MALFORMED",
  "truncated-der": "TSA_MALFORMED",
  "foreign-anchor": "TSA_CHAIN",
};

export type RegressionResult = {
  readonly name: RegressionName;
  readonly expected: TsaErrorCode;
  /** "OK" when the port accepted the changed vector. */
  readonly got: TsaErrorCode | "OK";
};

export type VectorReport =
  | { readonly ok: false; readonly stage: "anchors" | "request"; readonly reason: string }
  | { readonly ok: false; readonly stage: "response"; readonly reason: TsaErrorCode }
  | {
      readonly ok: boolean;
      readonly stage: "regressions";
      readonly genTime: string;
      readonly regressions: readonly RegressionResult[];
    };

const KEYS = [
  "format",
  "note",
  "nonce",
  "request",
  "response",
  "anchorsPem",
  "foreignAnchorsPem",
  "notBefore",
  "notAfter",
] as const;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const HEX_NONCE = new RegExp(`^[0-9a-f]{${NONCE_BYTES * 2}}$`, "u");
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function base64(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || !BASE64.test(value)) return null;
  return new Uint8Array(Buffer.from(value, "base64"));
}

function instant(value: unknown): Date | null {
  if (typeof value !== "string" || !ISO.test(value)) return null;
  const date = new Date(value);
  // An impossible date (30 February) must not roll over into another day.
  const normalized = value.includes(".") ? value : value.replace("Z", ".000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString() === normalized ? date : null;
}

/** The vector, or null for anything that is not exactly format v1. */
export function parseVector(raw: unknown): TsaVector | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(record, k))) return null;
  if (record["format"] !== TSA_VECTOR_FORMAT) return null;
  const note = base64(record["note"]);
  const request = base64(record["request"]);
  const response = base64(record["response"]);
  const nonceHex = record["nonce"];
  const { anchorsPem, foreignAnchorsPem } = record;
  const notBefore = instant(record["notBefore"]);
  const notAfter = instant(record["notAfter"]);
  if (note === null || request === null || response === null) return null;
  if (typeof nonceHex !== "string" || !HEX_NONCE.test(nonceHex)) return null;
  const nonce = new Uint8Array(Buffer.from(nonceHex, "hex"));
  // The port's own nonces (newNonce): a positive INTEGER without a leading zero byte.
  if (nonce[0] === 0 || ((nonce[0] ?? 0) & 0x80) !== 0) return null;
  if (typeof anchorsPem !== "string" || typeof foreignAnchorsPem !== "string") return null;
  if (notBefore === null || notAfter === null || notAfter < notBefore) return null;
  return {
    format: TSA_VECTOR_FORMAT,
    note,
    nonce,
    request,
    response,
    anchorsPem,
    foreignAnchorsPem,
    notBefore,
    notAfter,
  };
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function flipLastByte(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes);
  copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 0x01;
  return copy;
}

/** Other bytes than `note`: an empty note gets one byte, as flipping nothing changes nothing. */
function changedNote(note: Uint8Array): Uint8Array {
  return note.byteLength === 0 ? new Uint8Array([0x00]) : flipLastByte(note);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
}

/** The port's check of a response, with the client's size limit in front of it. */
async function verify(
  response: Uint8Array,
  note: Uint8Array,
  nonce: Uint8Array,
  window: { notBefore: Date; notAfter: Date },
  trust: TrustMaterial,
): Promise<{ ok: true; value: VerifiedTimeStamp } | { ok: false; code: TsaErrorCode }> {
  if (response.byteLength > MAX_RESPONSE_BYTES) return { ok: false, code: "TSA_MALFORMED" };
  const result = await verifyTimeStampResponse(
    response,
    { digest: await sha256(note), nonce, ...window },
    trust,
  );
  return result.ok ? result : { ok: false, code: result.error.code };
}

/** Checks the vector itself, then that every regression is refused with its exact code. */
export async function checkVector(vector: TsaVector): Promise<VectorReport> {
  const anchors = parseAnchorsPem(vector.anchorsPem);
  const foreign = parseAnchorsPem(vector.foreignAnchorsPem);
  if (!anchors.ok) return { ok: false, stage: "anchors", reason: "anchorsPem" };
  if (!foreign.ok) return { ok: false, stage: "anchors", reason: "foreignAnchorsPem" };
  const trust: TrustMaterial = { anchors: anchors.value };
  const window = { notBefore: vector.notBefore, notAfter: vector.notAfter };

  const rebuilt = buildTimeStampRequest(await sha256(vector.note), vector.nonce);
  if (!rebuilt.ok || !equalBytes(rebuilt.value, vector.request))
    return { ok: false, stage: "request", reason: "request_mismatch" };

  const base = await verify(vector.response, vector.note, vector.nonce, window, trust);
  if (!base.ok) return { ok: false, stage: "response", reason: base.code };
  const genTime = base.value.genTime;

  const runs: Record<RegressionName, () => ReturnType<typeof verify>> = {
    "changed-note": () =>
      verify(vector.response, changedNote(vector.note), vector.nonce, window, trust),
    "wrong-nonce": () =>
      verify(vector.response, vector.note, flipLastByte(vector.nonce), window, trust),
    "gen-time-outside-window": () =>
      verify(
        vector.response,
        vector.note,
        vector.nonce,
        {
          notBefore: new Date(genTime.getTime() + 1000),
          notAfter: new Date(genTime.getTime() + 2000),
        },
        trust,
      ),
    "trailing-bytes": () =>
      verify(new Uint8Array([...vector.response, 0x00]), vector.note, vector.nonce, window, trust),
    "truncated-der": () =>
      verify(vector.response.subarray(0, -1), vector.note, vector.nonce, window, trust),
    "foreign-anchor": () =>
      verify(vector.response, vector.note, vector.nonce, window, { anchors: foreign.value }),
  };
  const regressions: RegressionResult[] = [];
  for (const name of Object.keys(REGRESSIONS) as RegressionName[]) {
    const result = await runs[name]();
    regressions.push({ name, expected: REGRESSIONS[name], got: result.ok ? "OK" : result.code });
  }
  return {
    ok: regressions.every((r) => r.got === r.expected),
    stage: "regressions",
    genTime: genTime.toISOString(),
    regressions,
  };
}
