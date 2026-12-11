// The port to the saved versions of one file in OneDrive, SharePoint
// (Microsoft Graph) and Google Drive (F4-PM2-R21-SRV, M8.11; D-198 t. 1 and
// t. 5). Delegated access to the file the student picked, never a sign-in
// (D-09): authorization code with PKCE S256, the narrowest read scope, no
// refresh token. Only the versions the connected account saved itself are
// offered or read (D-198 t. 5): the provider's own marker of the modifier is
// compared with that account in memory, and no identity is kept or returned.
// The port opens no connection of its own: every call goes
// through the `fetch` the caller injects, so tests use a fake provider and
// only the entry point passes the real one. The access token comes in and is
// never logged or returned; a provider's answer never reaches an error.
import { createHash } from "node:crypto";

import type { CloudDriveConfig, CloudProvider } from "./config.ts";

export type CloudDriveFetch = (url: string, init: RequestInit) => Promise<Response>;

export type CloudVersion = {
  readonly versionId: string;
  /** The provider's time of the version, cut to the whole UTC minute. */
  readonly savedAt: string;
  readonly byteLength: number | null;
};

export type CloudRefusal = "not_connected" | "not_found" | "invalid" | "too_large" | "unavailable";
export type CloudResult<T> = { ok: true; value: T } | { ok: false; reason: CloudRefusal };

export type CloudDrive = {
  enabled(provider: CloudProvider): boolean;
  /** The consent page; throws when the provider is off. */
  authorizationUrl(
    provider: CloudProvider,
    input: { state: string; codeVerifier: string; redirectUri: string },
  ): string;
  exchangeCode(
    provider: CloudProvider,
    input: { code: string; codeVerifier: string; redirectUri: string },
  ): Promise<{ ok: true; accessToken: string; expiresInSeconds: number } | { ok: false }>;
  listVersions(
    provider: CloudProvider,
    accessToken: string,
    fileRef: string,
  ): Promise<CloudResult<readonly CloudVersion[]>>;
  readVersion(
    provider: CloudProvider,
    accessToken: string,
    fileRef: string,
    versionId: string,
    maxBytes: number,
  ): Promise<CloudResult<{ bytes: Uint8Array; savedAt: string }>>;
  /** Best effort: the provider forgets the token where it offers that (Google). */
  revoke(provider: CloudProvider, accessToken: string): Promise<void>;
};

/**
 * Read files the user can open (OneDrive for work and SharePoint) and the
 * account's own id, to tell its own versions from a co-author's; no write, no
 * offline access. Not narrowed to the picked file: Microsoft stays off until
 * the owner decides (config.ts, APPROVED_PROVIDERS; D-198 t. 5).
 */
export const MICROSOFT_SCOPE =
  "https://graph.microsoft.com/Files.Read.All https://graph.microsoft.com/User.Read";
/** Only files the user opened with this application (the Google Picker); no other Drive file. */
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/**
 * The scopes a granted token may carry, per provider. Microsoft names a Graph
 * scope with or without its resource prefix and may add the OpenID ones it
 * always grants; nothing else is accepted.
 */
const ALLOWED_SCOPES: Readonly<Record<CloudProvider, ReadonlySet<string>>> = {
  google: new Set([GOOGLE_SCOPE]),
  microsoft: new Set([
    ...MICROSOFT_SCOPE.split(" "),
    "Files.Read.All",
    "User.Read",
    "openid",
    "profile",
    "email",
  ]),
};

/** True when the granted scope is present and every part of it is allowed. */
export function scopeWithin(provider: CloudProvider, granted: unknown): boolean {
  if (typeof granted !== "string") return false;
  const parts = granted.split(/\s+/u).filter((part) => part.length > 0);
  return parts.length > 0 && parts.every((part) => ALLOWED_SCOPES[provider].has(part));
}

export const GOOGLE_DOCUMENT_TYPE = "application/vnd.google-apps.document";
export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** The most versions offered from one list: the newest by the provider's full time. */
export const MAX_CLOUD_VERSIONS = 200;
/** Drive's largest page of revisions, and how many pages are read at most (fail-closed beyond). */
const DRIVE_REVISION_PAGE_SIZE = 1000;
const MAX_DRIVE_REVISION_PAGES = 20;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_TOKEN_LENGTH = 16 * 1024;
const TIMEOUT_MS = 15_000;
const ID_PART = /^[A-Za-z0-9!._-]{1,256}$/u;
const VERSION_ID = /^[A-Za-z0-9!._:-]{1,256}$/u;

const GRAPH = "https://graph.microsoft.com/v1.0";
const DRIVE = "https://www.googleapis.com/drive/v3";
const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const microsoftLogin = (tenant: string) =>
  `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
/** Hosts a download may be redirected to; the token never goes with the redirect. */
const MICROSOFT_DOWNLOAD_HOSTS = [".sharepoint.com", ".1drv.com", ".svc.ms", ".livefilestore.com"];
const GOOGLE_EXPORT_HOSTS = ["docs.google.com", "www.googleapis.com"];
const GOOGLE_DOWNLOAD_HOSTS = [".googleusercontent.com"];

const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier, "utf8").digest("base64url");

/** A time the provider gave, cut to its whole UTC minute; null when it is not one. */
export function wholeMinuteOf(value: unknown): string | null {
  const ms = providerTimeOf(value);
  return ms === null ? null : minuteOfMs(ms);
}

/** The full time the provider gave, in milliseconds; null when it is not one. */
function providerTimeOf(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const minuteOfMs = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

/** A version with the provider's full time, kept only until the list is ordered and cut. */
type TimedVersion = Omit<CloudVersion, "savedAt"> & { readonly savedAtMs: number };

/** The parts of a file reference for a provider, or null when it is not its form. */
export function fileRefParts(
  provider: CloudProvider,
  fileRef: string,
): { driveId: string; itemId: string } | { fileId: string } | null {
  const parts = fileRef.split(":");
  if (!parts.every((part) => ID_PART.test(part))) return null;
  if (provider === "microsoft") {
    return parts.length === 2 ? { driveId: parts[0] ?? "", itemId: parts[1] ?? "" } : null;
  }
  return parts.length === 1 ? { fileId: parts[0] ?? "" } : null;
}

const statusRefusal = (status: number): CloudRefusal =>
  status === 401
    ? "not_connected"
    : status === 403 || status === 404 || status === 400 || status === 410
      ? "not_found"
      : "unavailable";

/** At most `max` bytes of the body; null when it is longer or breaks. */
async function boundedBytes(
  response: Response,
  max: number,
): Promise<Uint8Array | null | "too_large"> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => undefined);
    return "too_large";
  }
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return "too_large";
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

async function boundedJson(response: Response): Promise<unknown> {
  const bytes = await boundedBytes(response, MAX_METADATA_BYTES);
  if (bytes === null || bytes === "too_large") return undefined;
  try {
    return (await new Response(bytes).json()) as unknown;
  } catch {
    return undefined;
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function hostAllowed(url: URL, hosts: readonly string[]): boolean {
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return false;
  }
  return hosts.some((host) =>
    host.startsWith(".")
      ? url.hostname.endsWith(host) && url.hostname.length > host.length
      : url.hostname === host,
  );
}

export function createCloudDrive(config: CloudDriveConfig, fetch: CloudDriveFetch): CloudDrive {
  const call = async (url: string, init: RequestInit): Promise<Response | null> => {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return null;
    }
  };
  const revoke = async (provider: CloudProvider, accessToken: string): Promise<void> => {
    if (provider !== "google") return;
    const response = await call(GOOGLE_REVOKE, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: accessToken }).toString(),
      redirect: "error",
    });
    await response?.body?.cancel().catch(() => undefined);
  };
  const bearer = (token: string) => ({
    authorization: `Bearer ${token}`,
    accept: "application/json",
  });

  const getJson = async (
    url: string,
    token: string,
  ): Promise<CloudResult<Record<string, unknown>>> => {
    const response = await call(url, { method: "GET", headers: bearer(token), redirect: "error" });
    if (response === null) return { ok: false, reason: "unavailable" };
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: statusRefusal(response.status) };
    }
    const body = record(await boundedJson(response));
    return body === null ? { ok: false, reason: "unavailable" } : { ok: true, value: body };
  };

  /**
   * The bytes at `url` with the token; a redirect is followed once, only to a
   * listed host and without the token (a pre-authorised download address).
   */
  const download = async (
    url: string,
    token: string,
    maxBytes: number,
    redirectHosts: readonly string[],
  ): Promise<CloudResult<Uint8Array>> => {
    let response = await call(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
    if (response !== null && response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      let target: URL;
      try {
        target = new URL(location ?? "");
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      if (!hostAllowed(target, redirectHosts)) return { ok: false, reason: "unavailable" };
      response = await call(target.href, { method: "GET", redirect: "error" });
    }
    if (response === null) return { ok: false, reason: "unavailable" };
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: statusRefusal(response.status) };
    }
    const bytes = await boundedBytes(response, maxBytes);
    if (bytes === "too_large") return { ok: false, reason: "too_large" };
    if (bytes === null) return { ok: false, reason: "unavailable" };
    return bytes.byteLength === 0 ? { ok: false, reason: "invalid" } : { ok: true, value: bytes };
  };

  /** The connected Microsoft account's id, held only for this call's comparison. */
  const microsoftAccount = async (token: string): Promise<CloudResult<string>> => {
    const answer = await getJson(`${GRAPH}/me?$select=id`, token);
    if (!answer.ok) return answer;
    const id = answer.value.id;
    return typeof id === "string" && ID_PART.test(id)
      ? { ok: true, value: id }
      : { ok: false, reason: "unavailable" };
  };

  const versionOf = (id: unknown, time: unknown, size: unknown): TimedVersion | null => {
    const savedAtMs = providerTimeOf(time);
    if (typeof id !== "string" || !VERSION_ID.test(id) || savedAtMs === null) return null;
    const n = typeof size === "string" && /^\d{1,15}$/u.test(size) ? Number(size) : size;
    return {
      versionId: id,
      savedAtMs,
      byteLength: typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null,
    };
  };

  const client = (provider: CloudProvider) => {
    const found = provider === "microsoft" ? config.microsoft : config.google;
    if (found === null) throw new Error(`cloud provider ${provider} is off`);
    return found;
  };

  return {
    enabled: (provider) => (provider === "microsoft" ? config.microsoft : config.google) !== null,

    authorizationUrl(provider, input) {
      const common = {
        client_id: client(provider).clientId,
        response_type: "code",
        redirect_uri: input.redirectUri,
        state: input.state,
        code_challenge: pkceChallenge(input.codeVerifier),
        code_challenge_method: "S256",
        prompt: "select_account",
      };
      if (provider === "microsoft") {
        const query = new URLSearchParams({ ...common, scope: MICROSOFT_SCOPE });
        query.set("response_mode", "query");
        return `${microsoftLogin(config.microsoft?.tenant ?? "")}/authorize?${query.toString()}`;
      }
      const query = new URLSearchParams({ ...common, scope: GOOGLE_SCOPE });
      // Online access only: no refresh token, nothing kept past the token's hour.
      query.set("access_type", "online");
      query.set("include_granted_scopes", "false");
      return `${GOOGLE_AUTHORIZE}?${query.toString()}`;
    },

    async exchangeCode(provider, input) {
      const { clientId, clientSecret } = client(provider);
      const url =
        provider === "microsoft"
          ? `${microsoftLogin(config.microsoft?.tenant ?? "")}/token`
          : GOOGLE_TOKEN;
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
        ...(provider === "microsoft" ? { scope: MICROSOFT_SCOPE } : {}),
      });
      const response = await call(url, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: body.toString(),
        redirect: "error",
      });
      if (response === null) return { ok: false };
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false };
      }
      const answer = record(await boundedJson(response));
      const token = answer?.access_token;
      const expires = answer?.expires_in;
      const type = answer?.token_type;
      if (
        typeof token !== "string" ||
        token.length === 0 ||
        token.length > MAX_TOKEN_LENGTH ||
        !/^[\x21-\x7e]+$/u.test(token) ||
        (typeof type === "string" && type.toLowerCase() !== "bearer") ||
        typeof expires !== "number" ||
        !Number.isFinite(expires) ||
        expires <= 0
      ) {
        return { ok: false };
      }
      // Fail closed: a grant without a scope, or with any scope beyond the
      // narrowest one asked for, is refused and the token revoked at once.
      if (!scopeWithin(provider, answer?.scope)) {
        await revoke(provider, token);
        return { ok: false };
      }
      return { ok: true, accessToken: token, expiresInSeconds: expires };
    },

    async listVersions(provider, accessToken, fileRef) {
      const parts = fileRefParts(provider, fileRef);
      if (parts === null) return { ok: false, reason: "invalid" };
      if ("driveId" in parts) {
        const me = await microsoftAccount(accessToken);
        if (!me.ok) return me;
        const url = `${GRAPH}/drives/${encodeURIComponent(parts.driveId)}/items/${encodeURIComponent(parts.itemId)}/versions`;
        const answer = await getJson(url, accessToken);
        if (!answer.ok) return answer;
        const value = Array.isArray(answer.value.value) ? answer.value.value : [];
        const versions = value
          .map((entry) => {
            const v = record(entry);
            return v === null || !savedByGraphAccount(v, me.value)
              ? null
              : versionOf(v.id, v.lastModifiedDateTime, v.size);
          })
          .filter((v): v is TimedVersion => v !== null);
        return { ok: true, value: newestFirst(versions) };
      }
      // Drive lets a blob revision be downloaded only while it is kept forever,
      // apart from the file's head (read as the file itself): only such
      // revisions are offered; `complete: false` already says the list is partial.
      const file = await getJson(
        `${DRIVE}/files/${encodeURIComponent(parts.fileId)}?fields=mimeType,headRevisionId`,
        accessToken,
      );
      if (!file.ok) return file;
      const fileType = file.value.mimeType;
      if (isOtherGoogleType(fileType)) return { ok: true, value: [] };
      // Drive lists the oldest first, a page at a time: every page is read so
      // that the newest revisions (the head among them) are never left out.
      const versions: TimedVersion[] = [];
      let pageToken: string | null = null;
      for (let page = 0; ; page += 1) {
        if (page === MAX_DRIVE_REVISION_PAGES) return { ok: false, reason: "unavailable" };
        const query = new URLSearchParams({
          pageSize: String(DRIVE_REVISION_PAGE_SIZE),
          fields: "nextPageToken,revisions(id,modifiedTime,size,keepForever,lastModifyingUser(me))",
        });
        if (pageToken !== null) query.set("pageToken", pageToken);
        const url = `${DRIVE}/files/${encodeURIComponent(parts.fileId)}/revisions?${query.toString()}`;
        const answer = await getJson(url, accessToken);
        if (!answer.ok) return answer;
        const value = Array.isArray(answer.value.revisions) ? answer.value.revisions : [];
        for (const entry of value) {
          const v = record(entry);
          if (v === null || !savedByDriveAccount(v)) continue;
          const readable =
            fileType === GOOGLE_DOCUMENT_TYPE ||
            v.keepForever === true ||
            (typeof v.id === "string" && v.id === file.value.headRevisionId);
          const version = readable ? versionOf(v.id, v.modifiedTime, v.size) : null;
          if (version !== null) versions.push(version);
        }
        const next = answer.value.nextPageToken;
        if (next === undefined || next === null || next === "") break;
        if (typeof next !== "string" || next === pageToken)
          return { ok: false, reason: "unavailable" };
        pageToken = next;
      }
      return { ok: true, value: newestFirst(versions) };
    },

    async readVersion(provider, accessToken, fileRef, versionId, maxBytes) {
      const parts = fileRefParts(provider, fileRef);
      if (parts === null || !VERSION_ID.test(versionId)) return { ok: false, reason: "invalid" };
      if ("driveId" in parts) {
        const base = `${GRAPH}/drives/${encodeURIComponent(parts.driveId)}/items/${encodeURIComponent(parts.itemId)}/versions/${encodeURIComponent(versionId)}`;
        const me = await microsoftAccount(accessToken);
        if (!me.ok) return me;
        const meta = await getJson(base, accessToken);
        if (!meta.ok) return meta;
        // A co-author's version is never read: as if it did not exist (D-198 t. 5).
        if (!savedByGraphAccount(meta.value, me.value)) return { ok: false, reason: "not_found" };
        const savedAt = wholeMinuteOf(meta.value.lastModifiedDateTime);
        if (savedAt === null) return { ok: false, reason: "unavailable" };
        const bytes = await download(
          `${base}/content`,
          accessToken,
          maxBytes,
          MICROSOFT_DOWNLOAD_HOSTS,
        );
        return bytes.ok ? { ok: true, value: { bytes: bytes.value, savedAt } } : bytes;
      }
      const base = `${DRIVE}/files/${encodeURIComponent(parts.fileId)}/revisions/${encodeURIComponent(versionId)}`;
      const meta = await getJson(
        `${base}?fields=id,modifiedTime,mimeType,exportLinks,keepForever,lastModifyingUser(me)`,
        accessToken,
      );
      if (!meta.ok) return meta;
      if (!savedByDriveAccount(meta.value)) return { ok: false, reason: "not_found" };
      const savedAt = wholeMinuteOf(meta.value.modifiedTime);
      if (savedAt === null) return { ok: false, reason: "unavailable" };
      let url: string;
      // Only the head is read through the file itself, which is not pinned to a revision.
      let headOnly = false;
      if (meta.value.mimeType === GOOGLE_DOCUMENT_TYPE) {
        const link = record(meta.value.exportLinks)?.[DOCX_TYPE];
        let target: URL;
        try {
          target = new URL(typeof link === "string" ? link : "");
        } catch {
          return { ok: false, reason: "invalid" };
        }
        if (!hostAllowed(target, GOOGLE_EXPORT_HOSTS)) return { ok: false, reason: "invalid" };
        url = target.href;
      } else if (isOtherGoogleType(meta.value.mimeType)) {
        // A sheet, a slide deck or another Google type has no DOCX version.
        return { ok: false, reason: "invalid" };
      } else if (meta.value.keepForever === true) {
        url = `${base}?alt=media`;
      } else {
        // A blob revision not kept forever: Drive gives only the head, as the file.
        const file = await getJson(
          `${DRIVE}/files/${encodeURIComponent(parts.fileId)}?fields=headRevisionId`,
          accessToken,
        );
        if (!file.ok) return file;
        if (file.value.headRevisionId !== versionId) return { ok: false, reason: "invalid" };
        url = `${DRIVE}/files/${encodeURIComponent(parts.fileId)}?alt=media`;
        headOnly = true;
      }
      const bytes = await download(url, accessToken, maxBytes, GOOGLE_DOWNLOAD_HOSTS);
      if (!bytes.ok) return bytes;
      if (headOnly) {
        // The file may have been saved again during the download: the bytes are
        // the picked revision's only while it is still the head afterwards
        // (revision ids are never reused, so the head cannot come back to it).
        const after = await getJson(
          `${DRIVE}/files/${encodeURIComponent(parts.fileId)}?fields=headRevisionId`,
          accessToken,
        );
        if (!after.ok) return after;
        if (after.value.headRevisionId !== versionId) return { ok: false, reason: "invalid" };
      }
      return { ok: true, value: { bytes: bytes.value, savedAt } };
    },

    revoke,
  };
}

/** Graph: the version was last saved by the connected account (`lastModifiedBy.user.id`). */
function savedByGraphAccount(version: Record<string, unknown>, accountId: string): boolean {
  return record(record(version.lastModifiedBy)?.user)?.id === accountId;
}

/** Drive: the revision was last saved by the connected account (`lastModifyingUser.me`). */
function savedByDriveAccount(revision: Record<string, unknown>): boolean {
  return record(revision.lastModifyingUser)?.me === true;
}

/** A Google type other than a document (a sheet, a slide deck, a form): no DOCX version. */
function isOtherGoogleType(type: unknown): boolean {
  return (
    typeof type === "string" &&
    type.startsWith("application/vnd.google-apps.") &&
    type !== GOOGLE_DOCUMENT_TYPE
  );
}

/**
 * Newest first by the provider's full time, so two versions saved in the same
 * minute keep their true order; only then cut to MAX_CLOUD_VERSIONS and to the
 * whole minute. Equal full times keep the provider's order.
 */
function newestFirst(versions: TimedVersion[]): readonly CloudVersion[] {
  return versions
    .map((version, index) => ({ version, index }))
    .sort((a, b) => b.version.savedAtMs - a.version.savedAtMs || a.index - b.index)
    .slice(0, MAX_CLOUD_VERSIONS)
    .map(({ version: { versionId, savedAtMs, byteLength } }) => ({
      versionId,
      savedAt: minuteOfMs(savedAtMs),
      byteLength,
    }));
}
