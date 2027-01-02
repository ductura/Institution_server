// POG-BACKUP-S3: the offsite copy of a backup set on S3-compatible storage in
// the EU (Daniel 29. 11. 2026; Ductus docs/backend/baza-i-pogon.md §4.7, "a
// bucket of another provider"). The set is already encrypted with age, whose
// private key stays offline with the owner, so only ciphertext and the
// manifest leave the server.
//
// Endpoint, bucket, region and keys come only from the environment
// (S3_OFFSITE_ENV). With none of them set the step is off; a partial or
// invalid configuration is refused before anything starts, so a typo never
// turns the offsite copy off silently. Every object is uploaded with a signed
// payload hash (the SHA-256 of the manifest), so the store itself refuses
// bytes that differ; the manifest goes last, so a set without it is not
// complete. After the upload every object is read back and its SHA-256 and
// size compared with the manifest. Only then are offsite sets older than the
// retention removed, never the new one and never a key of another shape.
//
// Requests are path-style and signed with AWS Signature Version 4 here: the
// signer of external/storage is an adapter this area may import only as a
// type. Errors are closed codes; no endpoint, key or response body is kept.
import { createHash, createHmac } from "node:crypto";
import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { inspect } from "node:util";

import { BackupError } from "./age-encryptor.ts";
import {
  BACKUP_MANIFEST_FILE,
  BACKUP_NAME_PATTERN,
  BACKUP_SET_PATTERN,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  backupSetTime,
} from "./create-database-backup.ts";
import { fileDigest } from "./process-streams.ts";
import { readManifest } from "./restore-database-backup.ts";

export const S3_OFFSITE_ENV = {
  endpoint: "DUCTURA_BACKUP_S3_ENDPOINT",
  bucket: "DUCTURA_BACKUP_S3_BUCKET",
  region: "DUCTURA_BACKUP_S3_REGION",
  accessKeyId: "DUCTURA_BACKUP_S3_ACCESS_KEY_ID",
  secretAccessKey: "DUCTURA_BACKUP_S3_SECRET_ACCESS_KEY",
  prefix: "DUCTURA_BACKUP_S3_PREFIX",
  retentionDays: "DUCTURA_BACKUP_S3_RETENTION_DAYS",
} as const;

/**
 * POGON-BACKUP-RASPORED: DUCTURA_BACKUP_S3_RETENTION_DAYS=off leaves expiry to
 * the bucket's own lifecycle rule (POGON-OFFSITE: a token without delete and
 * object lock), so the copy never lists old sets for removal nor deletes one.
 * Only this exact word; any other text that is not a number stays invalid.
 */
export const S3_RETENTION_OFF = "off";

const REQUIRED = ["endpoint", "bucket", "region", "accessKeyId", "secretAccessKey"] as const;
export const DEFAULT_S3_PREFIX = "ductura";
/** The largest object one PUT may carry (S3: 5 GiB); multipart is not used. */
export const MAX_S3_OBJECT_BYTES = 5 * 1024 ** 3;
const BASE_TIMEOUT_MS = 60_000;
/** The slowest transfer a request waits for: 1 MiB/s on top of the base. */
const MIN_BYTES_PER_SECOND = 1024 ** 2;
const MAX_LIST_PAGES = 1000;
const MAX_LIST_BYTES = 8 * 1024 ** 2;

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9-]{1,32}$/;
const ACCESS_KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_ACCESS_KEY = /^[\x21-\x7e]{1,128}$/;
const PREFIX = /^[a-z0-9][a-z0-9_-]{0,62}$/;
/** A file of a set: a database dump or the manifest; nothing else is ever deleted. */
function isSetFile(name: string): boolean {
  if (name === BACKUP_MANIFEST_FILE) return true;
  return name.endsWith(".dump.age") && BACKUP_NAME_PATTERN.test(name.slice(0, -".dump.age".length));
}
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const EMPTY_SHA256 = createHash("sha256").digest("hex");

type Env = Readonly<Record<string, string | undefined>>;

/** The subset of fetch the offsite copy uses; the tests pass the global one. */
export type S3Fetch = (
  url: string,
  init: {
    method: "GET" | "PUT" | "DELETE";
    headers: Record<string, string>;
    body?: Blob;
    signal: AbortSignal;
  },
) => Promise<Response>;

const REDACTED = "[S3 offsite destination]";

/**
 * Where offsite copies go. The keys live only in private fields, so printing,
 * spreading or serialising the destination never shows them.
 */
export class S3OffsiteDestination {
  readonly endpoint: URL;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  /** Days an offsite set is kept, or "off" when the bucket's rule expires it. */
  readonly retentionDays: number | typeof S3_RETENTION_OFF;
  readonly #accessKeyId: string;
  readonly #secretAccessKey: string;

  constructor(input: {
    endpoint: URL;
    bucket: string;
    region: string;
    prefix: string;
    retentionDays: number | typeof S3_RETENTION_OFF;
    accessKeyId: string;
    secretAccessKey: string;
  }) {
    this.endpoint = input.endpoint;
    this.bucket = input.bucket;
    this.region = input.region;
    this.prefix = input.prefix;
    this.retentionDays = input.retentionDays;
    this.#accessKeyId = input.accessKeyId;
    this.#secretAccessKey = input.secretAccessKey;
    Object.freeze(this);
  }

  /** Signs one path-style request: `key` is "" for the bucket itself. */
  sign(
    method: "GET" | "PUT" | "DELETE",
    key: string,
    query: Readonly<Record<string, string>>,
    payloadSha256: string,
    now: Date,
  ): { url: string; headers: Record<string, string> } {
    return signS3Request({
      method,
      endpoint: this.endpoint,
      path: key === "" ? `/${this.bucket}` : `/${this.bucket}/${key}`,
      query,
      payloadSha256,
      region: this.region,
      accessKeyId: this.#accessKeyId,
      secretAccessKey: this.#secretAccessKey,
      now,
    });
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

export type S3OffsiteConfig =
  | { state: "off" }
  /** `variables` names what is missing or invalid, never a value. */
  | { state: "invalid"; variables: string[] }
  | { state: "on"; destination: S3OffsiteDestination };

function endpointOf(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  // https only; plain http only to this machine (the fake S3 of the tests).
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return secure && url.href === `${url.origin}/` ? url : null;
}

/** Reads the offsite destination from the environment; off when none of it is set. */
export function s3OffsiteFromEnv(env: Env): S3OffsiteConfig {
  const value = (name: keyof typeof S3_OFFSITE_ENV): string => env[S3_OFFSITE_ENV[name]] ?? "";
  const names = Object.keys(S3_OFFSITE_ENV) as (keyof typeof S3_OFFSITE_ENV)[];
  if (names.every((name) => value(name) === "")) return { state: "off" };
  const invalid = new Set<keyof typeof S3_OFFSITE_ENV>();
  for (const name of REQUIRED) if (value(name) === "") invalid.add(name);
  const endpoint = endpointOf(value("endpoint"));
  if (endpoint === null) invalid.add("endpoint");
  const bucket = value("bucket");
  if (!BUCKET.test(bucket) || bucket.includes("..")) invalid.add("bucket");
  if (!REGION.test(value("region"))) invalid.add("region");
  if (!ACCESS_KEY_ID.test(value("accessKeyId"))) invalid.add("accessKeyId");
  if (!SECRET_ACCESS_KEY.test(value("secretAccessKey"))) invalid.add("secretAccessKey");
  const prefix = value("prefix") === "" ? DEFAULT_S3_PREFIX : value("prefix");
  if (!PREFIX.test(prefix)) invalid.add("prefix");
  const retentionText = value("retentionDays");
  const retentionDays =
    retentionText === S3_RETENTION_OFF
      ? S3_RETENTION_OFF
      : retentionText === ""
        ? DEFAULT_RETENTION_DAYS
        : /^\d{1,4}$/.test(retentionText)
          ? Number(retentionText)
          : Number.NaN;
  if (
    retentionDays !== S3_RETENTION_OFF &&
    !(retentionDays >= 1 && retentionDays <= MAX_RETENTION_DAYS)
  ) {
    invalid.add("retentionDays");
  }
  if (invalid.size > 0 || endpoint === null) {
    return {
      state: "invalid",
      variables: names.filter((n) => invalid.has(n)).map((n) => S3_OFFSITE_ENV[n]),
    };
  }
  return {
    state: "on",
    destination: new S3OffsiteDestination({
      endpoint,
      bucket,
      region: value("region"),
      prefix,
      retentionDays,
      accessKeyId: value("accessKeyId"),
      secretAccessKey: value("secretAccessKey"),
    }),
  };
}

/** RFC 3986 encoding as SigV4 wants it: everything but unreserved characters. */
function encode(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function hmac(key: Uint8Array | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

/**
 * AWS Signature Version 4 for service s3 over a path of already safe
 * characters and a query that is encoded here; the URL returned is built from
 * the same canonical strings, so what is signed is what is sent. Signed
 * headers: host, x-amz-content-sha256, x-amz-date.
 */
export function signS3Request(input: {
  method: string;
  endpoint: URL;
  path: string;
  query: Readonly<Record<string, string>>;
  payloadSha256: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
}): { url: string; headers: Record<string, string> } {
  const query = Object.entries(input.query)
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const amzDate = input.now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const host = input.endpoint.host;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    input.method,
    input.path,
    query,
    `host:${host}\nx-amz-content-sha256:${input.payloadSha256}\nx-amz-date:${amzDate}\n`,
    signedHeaders,
    input.payloadSha256,
  ].join("\n");
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");
  let key = hmac(`AWS4${input.secretAccessKey}`, day);
  for (const part of [input.region, "s3", "aws4_request"]) key = hmac(key, part);
  const signature = createHmac("sha256", key).update(stringToSign, "utf8").digest("hex");
  return {
    url: `${input.endpoint.origin}${input.path}${query === "" ? "" : `?${query}`}`,
    headers: {
      "x-amz-content-sha256": input.payloadSha256,
      "x-amz-date": amzDate,
      authorization:
        `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export type UploadBackupSetOptions = {
  /** The local set directory (holds manifest.json). */
  set: string;
  destination: S3OffsiteDestination;
  fetch?: S3Fetch;
  now?: () => Date;
  /** Waits between the attempts of one request; default 1 s and 5 s. */
  retryDelaysMs?: readonly number[];
};

export type UploadBackupSetResult = {
  /** The key prefix of the set in the bucket, `<prefix>/<set>/`. */
  location: string;
  objects: number;
  bytes: number;
  /** Every object was read back and matched the manifest. */
  verified: true;
  /** Names of the offsite sets removed by retention. */
  removed: string[];
};

type PlannedObject = { file: string; sha256: string; bytes: number };

function timeoutFor(bytes: number): number {
  return BASE_TIMEOUT_MS + Math.ceil((bytes / MIN_BYTES_PER_SECOND) * 1000);
}

const wait = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/** Discards a body that is not read so the connection is freed. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing of it is needed.
  }
}

async function readText(response: Response): Promise<string> {
  if (response.body === null) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    const part = chunk as Uint8Array;
    size += part.byteLength;
    if (size > MAX_LIST_BYTES) throw new BackupError("s3_retention_failed");
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// The named entities only: keys and tokens of this area never need a numeric
// one, and a token that keeps one is sent as it is and refused by the store.
const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function unescapeXml(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, entity: string) => XML_ENTITIES[entity] ?? "",
  );
}

function allMatches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => unescapeXml(match[1] ?? ""));
}

/** A body that broke off while it was read; the request is tried again. */
class RetryableRead extends Error {}

class Offsite {
  readonly #options: UploadBackupSetOptions;
  readonly #fetch: S3Fetch;
  readonly #now: () => Date;
  readonly #delays: readonly number[];

  constructor(options: UploadBackupSetOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#now = options.now ?? (() => new Date());
    this.#delays = options.retryDelaysMs ?? [1000, 5000];
  }

  get #destination(): S3OffsiteDestination {
    return this.#options.destination;
  }

  /**
   * One request with retries on a network error or a 5xx answer, also while
   * `consume` reads the body (it throws RetryableRead for that); any other
   * answer goes to `consume` as it is. `body` is opened anew for every attempt.
   */
  async request<T = Response>(
    method: "GET" | "PUT" | "DELETE",
    key: string,
    query: Readonly<Record<string, string>>,
    payload: { sha256: string; bytes: number; open?: () => Promise<Blob> },
    consume: (response: Response) => Promise<T> = (response) => Promise.resolve(response as T),
  ): Promise<T | null> {
    for (let attempt = 0; ; attempt += 1) {
      const signed = this.#destination.sign(method, key, query, payload.sha256, this.#now());
      let response: Response | null = null;
      try {
        const body = payload.open === undefined ? undefined : await payload.open();
        response = await this.#fetch(signed.url, {
          method,
          headers: signed.headers,
          ...(body === undefined ? {} : { body }),
          signal: AbortSignal.timeout(timeoutFor(payload.bytes)),
        });
      } catch {
        response = null;
      }
      if (response !== null && response.status < 500) {
        try {
          return await consume(response);
        } catch (error) {
          if (!(error instanceof RetryableRead)) throw error;
          await discard(response);
        }
      } else if (response !== null) {
        await discard(response);
      }
      if (attempt >= this.#delays.length) return null;
      await wait(this.#delays[attempt] ?? 0);
    }
  }

  async put(key: string, object: PlannedObject, path: string): Promise<void> {
    const response = await this.request(
      "PUT",
      key,
      {},
      {
        sha256: object.sha256,
        bytes: object.bytes,
        open: () => openAsBlob(path),
      },
    );
    if (response === null) throw new BackupError("s3_upload_failed");
    await discard(response);
    if (response.status !== 200) throw new BackupError("s3_upload_failed");
  }

  /** Reads the object back and compares its SHA-256 and size with the manifest. */
  async verify(key: string, object: PlannedObject): Promise<void> {
    const matches = await this.request(
      "GET",
      key,
      {},
      { sha256: EMPTY_SHA256, bytes: object.bytes },
      async (response) => {
        if (response.status !== 200 || response.body === null) {
          await discard(response);
          return false;
        }
        // Hash and count start anew for every attempt.
        const hash = createHash("sha256");
        let bytes = 0;
        try {
          for await (const chunk of response.body) {
            const part = chunk as Uint8Array;
            bytes += part.byteLength;
            if (bytes > object.bytes) break;
            hash.update(part);
          }
        } catch {
          // The connection broke while the body was read: read it again.
          throw new RetryableRead();
        }
        return bytes === object.bytes && hash.digest("hex") === object.sha256;
      },
    );
    if (matches !== true) throw new BackupError("s3_verify_failed");
  }

  /** ListObjectsV2 of `prefix`, every page; with `delimiter` the common prefixes. */
  async list(prefix: string, delimiter: boolean): Promise<string[]> {
    const found: string[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const query: Record<string, string> = { "list-type": "2", prefix };
      if (delimiter) query["delimiter"] = "/";
      if (token !== undefined) query["continuation-token"] = token;
      const text = await this.request(
        "GET",
        "",
        query,
        { sha256: EMPTY_SHA256, bytes: 0 },
        async (response) => {
          if (response.status !== 200) {
            await discard(response);
            return null;
          }
          try {
            return await readText(response);
          } catch (error) {
            // Too large is final; a body that broke off is read again.
            throw error instanceof BackupError ? error : new RetryableRead();
          }
        },
      );
      if (text === null) throw new BackupError("s3_retention_failed");
      if (!text.includes("<ListBucketResult")) throw new BackupError("s3_retention_failed");
      found.push(
        ...(delimiter
          ? allMatches(text, /<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)
          : allMatches(text, /<Key>([^<]*)<\/Key>/g)),
      );
      if (!/<IsTruncated>\s*true\s*<\/IsTruncated>/.test(text)) return found;
      const next = allMatches(text, /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/g)[0];
      if (next === undefined || next === "" || next === token) {
        throw new BackupError("s3_retention_failed");
      }
      token = next;
    }
    throw new BackupError("s3_retention_failed");
  }

  async remove(key: string): Promise<void> {
    const response = await this.request("DELETE", key, {}, { sha256: EMPTY_SHA256, bytes: 0 });
    if (response === null) throw new BackupError("s3_retention_failed");
    await discard(response);
    if (response.status !== 204 && response.status !== 200 && response.status !== 404) {
      throw new BackupError("s3_retention_failed");
    }
  }

  /** Removes offsite sets older than the retention, never `keep` nor another key shape. */
  async removeExpired(keep: string): Promise<string[]> {
    const retentionDays = this.#destination.retentionDays;
    // Off: the bucket's lifecycle rule expires sets; nothing is listed or deleted here.
    if (retentionDays === S3_RETENTION_OFF) return [];
    const root = `${this.#destination.prefix}/`;
    const limit = this.#now().getTime() - retentionDays * 86_400_000;
    const removed: string[] = [];
    for (const prefix of await this.list(root, true)) {
      if (!prefix.startsWith(root) || !prefix.endsWith("/")) continue;
      const name = prefix.slice(root.length, -1);
      if (name === keep) continue;
      const time = backupSetTime(name);
      if (time === null || time >= limit) continue;
      for (const key of await this.list(prefix, false)) {
        if (!key.startsWith(prefix) || !isSetFile(key.slice(prefix.length))) continue;
        await this.remove(key);
      }
      removed.push(name);
    }
    return removed.sort();
  }
}

/**
 * Uploads a finished local set to the destination, reads every object back
 * and compares it with the manifest, then applies the offsite retention.
 * A local file that no longer matches its manifest is never uploaded.
 */
export async function uploadBackupSet(
  options: UploadBackupSetOptions,
): Promise<UploadBackupSetResult> {
  const name = basename(options.set);
  if (!BACKUP_SET_PATTERN.test(name)) throw new BackupError("manifest_invalid");
  const manifest = await readManifest(options.set);
  const planned: PlannedObject[] = [];
  for (const entry of [...manifest.databases, ...(manifest.files?.parts ?? [])]) {
    const digest = await fileDigest(join(options.set, entry.file)).catch(() => null);
    if (digest === null || digest.sha256 !== entry.sha256 || digest.bytes !== entry.bytes) {
      throw new BackupError("checksum_mismatch");
    }
    planned.push({ file: entry.file, sha256: entry.sha256, bytes: entry.bytes });
  }
  const manifestBytes = await readFile(join(options.set, BACKUP_MANIFEST_FILE));
  // The manifest goes last: a set without it is not complete.
  planned.push({
    file: BACKUP_MANIFEST_FILE,
    sha256: createHash("sha256").update(manifestBytes).digest("hex"),
    bytes: manifestBytes.byteLength,
  });
  if (planned.some((object) => object.bytes > MAX_S3_OBJECT_BYTES)) {
    throw new BackupError("s3_object_too_large");
  }
  const offsite = new Offsite(options);
  const location = `${options.destination.prefix}/${name}/`;
  for (const object of planned) {
    await offsite.put(`${location}${object.file}`, object, join(options.set, object.file));
  }
  for (const object of planned) await offsite.verify(`${location}${object.file}`, object);
  const removed = await offsite.removeExpired(name);
  return {
    location,
    objects: planned.length,
    bytes: planned.reduce((sum, object) => sum + object.bytes, 0),
    verified: true,
    removed,
  };
}
