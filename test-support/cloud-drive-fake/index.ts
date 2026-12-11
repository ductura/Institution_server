/**
 * A fake of Microsoft Graph, Google Drive and both OAuth token endpoints for
 * the cloud-import tests (F4-PM2-R21-SRV, M8.11). It answers only the calls
 * the port makes and throws on any other address, so a test that would reach
 * the network fails. Every account, token, file and text is invented.
 */
import { strToU8, zipSync } from "fflate";

export const FAKE_CODE = "izmisljeni-kod-pristanka";
export const FAKE_ACCESS_TOKEN = "izmisljeni-pristupni-token-0001";
export const FAKE_SECRETS = { microsoft: "izmisljena-tajna-ms", google: "izmisljena-tajna-google" };
export const FAKE_DOWNLOAD_HOST = "izmisljeno.sharepoint.com";
/** The Graph id of the connected (invented) account and of an invented co-author. */
export const FAKE_GRAPH_ACCOUNT = "izmisljeni-racun-0001";
export const FAKE_GRAPH_COAUTHOR = "izmisljeni-suradnik-0002";

export type FakeVersion = {
  readonly id: string;
  readonly time: string;
  readonly size?: number;
  /** The bytes of the version; a Google document gives them as its DOCX export. */
  readonly bytes: Uint8Array;
  /** Drive only: a blob revision kept forever may be downloaded as a revision. */
  readonly keepForever?: boolean;
  /** Saved by a co-author of the shared file, not by the connected account. */
  readonly byCoauthor?: boolean;
};
export type FakeFile = {
  readonly versions: readonly FakeVersion[];
  /** Google only: the file's type; a Google document is exported. */
  readonly mimeType?: string;
};

export type FakeCall = { readonly url: string; readonly init: RequestInit };

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

/** A minimal DOCX with one invented paragraph. */
export function fakeDocx(text: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ),
  });
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bytesOf = (bytes: Uint8Array) =>
  new Response(bytes.slice().buffer, {
    status: 200,
    headers: { "content-length": String(bytes.byteLength) },
  });

/**
 * The fake provider. `files.microsoft` is keyed by `{driveId}:{itemId}`,
 * `files.google` by the file id. `expiresIn` is the token's lifetime in
 * seconds; `refuseToken` makes the provider refuse every token (401);
 * `grantedScope` is the scope the token answer states (the asked scope by
 * default, `null` for none).
 */
export function createFakeCloudProvider(
  options: {
    files?: { microsoft?: Record<string, FakeFile>; google?: Record<string, FakeFile> };
    expiresIn?: number;
    refuseToken?: boolean;
    grantedScope?: string | null;
  } = {},
) {
  const calls: FakeCall[] = [];
  const verifiers: string[] = [];
  const revoked: string[] = [];
  const files = { microsoft: options.files?.microsoft ?? {}, google: options.files?.google ?? {} };
  const authorized = (init: RequestInit) =>
    options.refuseToken !== true &&
    new Headers(init.headers).get("authorization") === `Bearer ${FAKE_ACCESS_TOKEN}`;

  const fetch = async (address: string, init: RequestInit): Promise<Response> => {
    calls.push({ url: address, init });
    const url = new URL(address);
    const method = init.method ?? "GET";
    const form = () => new URLSearchParams(typeof init.body === "string" ? init.body : "");

    if (
      method === "POST" &&
      ((url.hostname === "login.microsoftonline.com" &&
        url.pathname.endsWith("/oauth2/v2.0/token")) ||
        (url.hostname === "oauth2.googleapis.com" && url.pathname === "/token"))
    ) {
      const body = form();
      const provider = url.hostname === "oauth2.googleapis.com" ? "google" : "microsoft";
      if (
        body.get("grant_type") !== "authorization_code" ||
        body.get("code") !== FAKE_CODE ||
        body.get("client_secret") !== FAKE_SECRETS[provider] ||
        (body.get("code_verifier") ?? "") === ""
      ) {
        return json(400, { error: "invalid_grant" });
      }
      verifiers.push(body.get("code_verifier") ?? "");
      // By default the provider grants what was asked (Microsoft sends the
      // scope with the code, Google asked for drive.file alone).
      const granted =
        options.grantedScope === undefined
          ? (body.get("scope") ?? "https://www.googleapis.com/auth/drive.file")
          : options.grantedScope;
      return json(200, {
        access_token: FAKE_ACCESS_TOKEN,
        token_type: "Bearer",
        expires_in: options.expiresIn ?? 3600,
        ...(granted === null ? {} : { scope: granted }),
      });
    }
    if (
      method === "POST" &&
      url.hostname === "oauth2.googleapis.com" &&
      url.pathname === "/revoke"
    ) {
      revoked.push(form().get("token") ?? "");
      return new Response(null, { status: 200 });
    }

    if (url.hostname === "graph.microsoft.com") {
      if (!authorized(init)) return json(401, { error: { code: "InvalidAuthenticationToken" } });
      if (url.pathname === "/v1.0/me") return json(200, { id: FAKE_GRAPH_ACCOUNT });
      const graphModifier = (v: FakeVersion) => ({
        user: { id: v.byCoauthor === true ? FAKE_GRAPH_COAUTHOR : FAKE_GRAPH_ACCOUNT },
      });
      const m =
        /^\/v1\.0\/drives\/([^/]+)\/items\/([^/]+)\/versions(?:\/([^/]+)(\/content)?)?$/u.exec(
          url.pathname,
        );
      const file = m === null ? undefined : files.microsoft[`${m[1]}:${m[2]}`];
      if (m === null || file === undefined) return json(404, { error: { code: "itemNotFound" } });
      if (m[3] === undefined) {
        return json(200, {
          value: file.versions.map((v) => ({
            id: v.id,
            lastModifiedDateTime: v.time,
            size: v.size,
            lastModifiedBy: graphModifier(v),
          })),
        });
      }
      const version = file.versions.find((v) => v.id === m[3]);
      if (version === undefined) return json(404, { error: { code: "itemNotFound" } });
      if (m[4] === undefined)
        return json(200, {
          id: version.id,
          lastModifiedDateTime: version.time,
          lastModifiedBy: graphModifier(version),
        });
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://${FAKE_DOWNLOAD_HOST}/izmisljeno/${m[1]}/${m[2]}/${version.id}`,
        },
      });
    }
    if (url.hostname === FAKE_DOWNLOAD_HOST) {
      if (new Headers(init.headers).has("authorization"))
        return json(400, { error: "token sent along" });
      const [, , drive, item, id] = url.pathname.split("/");
      const version = files.microsoft[`${drive}:${item}`]?.versions.find((v) => v.id === id);
      return version === undefined ? json(404, {}) : bytesOf(version.bytes);
    }

    if (url.hostname === "www.googleapis.com" || url.hostname === "docs.google.com") {
      if (!authorized(init)) return json(401, { error: { code: 401 } });
      if (url.hostname === "docs.google.com") {
        const file = files.google[url.searchParams.get("id") ?? ""];
        const version = file?.versions.find((v) => v.id === url.searchParams.get("revision"));
        return version === undefined ? json(404, {}) : bytesOf(version.bytes);
      }
      const GOOGLE_DOC = "application/vnd.google-apps.document";
      // Like Drive, the modifier comes only when the fields ask for it.
      const modifier = (v: FakeVersion) =>
        (url.searchParams.get("fields") ?? "").includes("lastModifyingUser(me)")
          ? { lastModifyingUser: { me: v.byCoauthor !== true } }
          : {};
      // The file itself: its type and head revision, or the head's bytes (Drive lists the oldest first).
      const own = /^\/drive\/v3\/files\/([^/]+)$/u.exec(url.pathname);
      if (own !== null) {
        const file = files.google[own[1] ?? ""];
        if (file === undefined) return json(404, { error: { code: 404 } });
        const type =
          file.mimeType ??
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        const head = file.versions.at(-1);
        if (url.searchParams.get("alt") === "media") {
          return type.startsWith("application/vnd.google-apps.") || head === undefined
            ? json(403, { error: { code: 403 } })
            : bytesOf(head.bytes);
        }
        return json(200, {
          mimeType: type,
          ...(type.startsWith("application/vnd.google-apps.") || head === undefined
            ? {}
            : { headRevisionId: head.id }),
        });
      }
      const m = /^\/drive\/v3\/files\/([^/]+)\/revisions(?:\/([^/]+))?$/u.exec(url.pathname);
      const file = m === null ? undefined : files.google[m[1] ?? ""];
      if (m === null || file === undefined) return json(404, { error: { code: 404 } });
      if (m[2] === undefined) {
        // Google lists the oldest first, a page at a time (200 unless asked, 1000 at most);
        // like Drive, `nextPageToken` comes only when the fields ask for it.
        const size = Math.min(Number(url.searchParams.get("pageSize") ?? "200") || 200, 1000);
        const start = Number(url.searchParams.get("pageToken") ?? "0");
        if (!Number.isInteger(start) || start < 0) return json(400, { error: { code: 400 } });
        const more = start + size < file.versions.length;
        return json(200, {
          ...(more && (url.searchParams.get("fields") ?? "").includes("nextPageToken")
            ? { nextPageToken: String(start + size) }
            : {}),
          revisions: file.versions.slice(start, start + size).map((v) => ({
            id: v.id,
            modifiedTime: v.time,
            ...(v.size === undefined ? {} : { size: String(v.size) }),
            ...(file.mimeType === GOOGLE_DOC ? {} : { keepForever: v.keepForever === true }),
            ...modifier(v),
          })),
        });
      }
      const version = file.versions.find((v) => v.id === m[2]);
      if (version === undefined) return json(404, { error: { code: 404 } });
      if (url.searchParams.get("alt") === "media") {
        // Drive refuses a blob revision that is not kept forever.
        return version.keepForever === true
          ? bytesOf(version.bytes)
          : json(403, { error: { code: 403, reason: "revisionNotKept" } });
      }
      const mimeType =
        file.mimeType ?? "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      return json(200, {
        id: version.id,
        modifiedTime: version.time,
        ...(mimeType === GOOGLE_DOC ? {} : { keepForever: version.keepForever === true }),
        ...modifier(version),
        mimeType,
        ...(mimeType === "application/vnd.google-apps.document"
          ? {
              exportLinks: {
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document": `https://docs.google.com/feeds/download/documents/export/Export?id=${m[1]}&revision=${version.id}&exportFormat=docx`,
              },
            }
          : {}),
      });
    }
    throw new Error(`unexpected network call in a test: ${method} ${url.origin}`);
  };

  return { fetch, calls, verifiers, revoked };
}
